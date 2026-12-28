//! What a plugin may do outside Minna when a person has said yes to it: the internet and programs. `commands.rs` asks
//! `plugins::may` first. Everything begun here is held under an id that the page chose, "<run of a plugin>/<number>",
//! until it is stopped by that id, by the run, by the plugin, by a page that is loaded again or by the end of Minna.
//! The page asks for each piece, so nothing is ever read faster than the plugin takes it.

use crate::{
    programs::Program,
    types::{Code, R, fail},
    watch::lock,
};
use bytes::Bytes;
use futures_util::{
    SinkExt, StreamExt,
    future::{Either, select},
    stream::{SplitSink, SplitStream},
};
use http_body::{Body, Frame, SizeHint};
use reqwest::{
    Client, Response, StatusCode, Upgraded, Url,
    dns::{Addrs, Name, Resolve, Resolving},
    header,
    redirect::Policy,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    error::Error,
    io,
    net::ToSocketAddrs,
    pin::{Pin, pin},
    sync::{Arc, Mutex, OnceLock},
    task::{Context, Poll},
    time::Duration,
};
use tokio::sync::{Mutex as Turn, Semaphore, watch};
use tokio_tungstenite::{
    WebSocketStream,
    tungstenite::{
        self, Message,
        handshake::{client::generate_key, derive_accept_key},
        protocol::Role,
    },
};

/// At once, for all plugins together and for each. A program may take three threads that wait, of the 512 there are.
const MOST: (usize, usize) = (1000, 250);
const MOST_PROGRAMS: (usize, usize) = (100, 50);
/// Windows looks through each program before it begins, which would keep the whole computer busy.
static STARTING: Semaphore = Semaphore::const_new(4);
/// A name that nobody answers for keeps its thread for many seconds, also when nobody waits any more.
static LOOKING_UP: Semaphore = Semaphore::const_new(64);
/// What is sent goes in pieces of this size, so that it can be stopped between two.
const PIECE: usize = 1 << 16;

type Line = WebSocketStream<Upgraded>;
enum Thing {
    /// Asked for, and not there yet.
    Coming,
    Answer(Box<Turn<Response>>),
    Socket(Turn<SplitSink<Line, Message>>, Turn<SplitStream<Line>>),
    Program(Program),
}

struct Held {
    plugin: String,
    /// Or one on its way.
    program: bool,
    thing: Arc<Thing>,
    /// Those who wait for something from it hear when this is dropped.
    here: watch::Sender<()>,
}

impl Drop for Held {
    fn drop(&mut self) {
        // Somebody may still hold `thing` while it is read, and the reading ends with the program.
        if let Thing::Program(program) = &*self.thing {
            program.end();
        }
    }
}

#[derive(Default)]
struct All {
    /// The number of the page that is shown. What an earlier one asked for may reach us after it has gone.
    page: u64,
    held: HashMap<String, Held>,
}
#[derive(Default)]
pub struct Powers(Mutex<All>);

#[derive(Clone, Deserialize)]
pub struct Ask {
    #[serde(default)]
    pub page: u64,
    pub plugin: String,
    pub id: String,
    pub url: String,
    #[serde(default)]
    pub method: String,
    #[serde(default)]
    pub headers: Vec<(String, String)>,
    /// The longest silence in milliseconds, before the answer and between its pieces. 0: any.
    #[serde(default)]
    pub timeout: u64,
    /// Whether to go on to where a site sends us.
    #[serde(default)]
    pub follow: bool,
}

#[derive(Debug, Serialize)]
pub struct Answer {
    pub status: u16,
    pub text: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
}

fn stopped() -> crate::types::CoreError {
    fail(Code::Missing, "it has been stopped")
}

/// The answer, unless the thing is stopped or the time is out first.
async fn until<T>(
    mut here: watch::Receiver<()>,
    timeout: u64,
    work: impl Future<Output = R<T>>,
) -> R<T> {
    let most = match timeout {
        0 => Duration::MAX,
        n => Duration::from_millis(n),
    };
    let work = tokio::time::timeout(most, work);
    match select(pin!(here.changed()), pin!(work)).await {
        Either::Left(_) => Err(stopped()),
        Either::Right((Ok(done), _)) => done,
        Either::Right((Err(_), _)) => Err(fail(
            Code::Late,
            format!("no answer in {} seconds", timeout as f64 / 1000.0),
        )),
    }
}

/// The innermost reason, since the outer ones only say that something failed.
fn outside(what: &str, e: &dyn Error) -> crate::types::CoreError {
    let mut inner = e;
    while let Some(next) = inner.source() {
        inner = next;
    }
    fail(Code::Outside, format!("{what}: {inner}"))
}

fn client(follow: bool) -> R<&'static Client> {
    static CLIENTS: [OnceLock<Client>; 2] = [const { OnceLock::new() }; 2];
    let at = &CLIENTS[usize::from(follow)];
    if let Some(made) = at.get() {
        return Ok(made);
    }
    let made = Client::builder()
        .user_agent(concat!("Minna/", env!("CARGO_PKG_VERSION")))
        .dns_resolver(Names)
        .redirect(if follow {
            Policy::default()
        } else {
            Policy::none()
        })
        .build()
        .map_err(|e| outside("the internet cannot be used", &e))?;
    Ok(at.get_or_init(|| made))
}

struct Names;
impl Resolve for Names {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let found = look_up(move || (name.as_str(), 0).to_socket_addrs()).await?;
            Ok(Box::new(found) as Addrs)
        })
    }
}
/// The lookup holds its place until it is over, whether anybody still waits or not.
async fn look_up<T: Send + 'static>(
    look: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> io::Result<T> {
    let place = LOOKING_UP.acquire().await.map_err(io::Error::other)?;
    let found = tauri::async_runtime::spawn_blocking(move || {
        let _place = place;
        look()
    });
    found.await.map_err(io::Error::other)?
}

/// What is sent, until it is stopped. Then the connection is closed too, so the other side gets no more of it.
struct Sent {
    left: Bytes,
    here: watch::Receiver<()>,
}
impl Body for Sent {
    type Data = Bytes;
    type Error = io::Error;
    fn poll_frame(
        mut self: Pin<&mut Self>,
        _: &mut Context,
    ) -> Poll<Option<io::Result<Frame<Bytes>>>> {
        if self.here.has_changed().is_err() {
            return Poll::Ready(Some(Err(io::ErrorKind::Interrupted.into())));
        }
        let next = self.left.len().min(PIECE);
        Poll::Ready((next > 0).then(|| Ok(Frame::data(self.left.split_to(next)))))
    }
    fn is_end_stream(&self) -> bool {
        self.left.is_empty()
    }
    fn size_hint(&self) -> SizeHint {
        SizeHint::with_exact(self.left.len() as u64)
    }
}

impl Ask {
    /// Where a long body has to be sent once more. The client does it itself with a short one.
    fn go_on(&mut self, answer: &Response) -> bool {
        let again = [
            StatusCode::TEMPORARY_REDIRECT,
            StatusCode::PERMANENT_REDIRECT,
        ];
        let to = answer.headers().get(header::LOCATION);
        let to = to.and_then(|to| answer.url().join(to.to_str().ok()?).ok());
        let Some(to) = to.filter(|_| self.follow && again.contains(&answer.status())) else {
            return false;
        };
        if to.origin() != answer.url().origin() {
            let secret = ["authorization", "cookie", "proxy-authorization"];
            self.headers
                .retain(|(name, _)| !secret.contains(&&*name.to_ascii_lowercase()));
        }
        self.url = to.into();
        true
    }

    fn request(&self, body: Bytes, here: &watch::Receiver<()>) -> R<reqwest::RequestBuilder> {
        let wrong = |what: String| fail(Code::Name, what);
        let url = Url::parse(&self.url).map_err(|e| wrong(format!("{}: {e}", self.url)))?;
        if !matches!(url.scheme(), "http" | "https") {
            return Err(wrong(format!("{url} is not on the internet")));
        }
        let method = match &*self.method {
            "" => "GET",
            method => method,
        };
        let method = method
            .parse()
            .map_err(|_| wrong(format!("no such method: {method}")))?;
        let mut headers = header::HeaderMap::new();
        for (name, value) in &self.headers {
            let name = header::HeaderName::from_bytes(name.as_bytes())
                .map_err(|_| wrong(format!("not a header: {name}")))?;
            let value = header::HeaderValue::from_str(value)
                .map_err(|_| wrong(format!("the header {name} has letters it cannot have")))?;
            headers.append(name, value);
        }
        let ask = client(self.follow)?.request(method, url);
        let ask = match body.len() {
            0 => ask,
            1..=PIECE => ask.body(body),
            _ => ask.body(reqwest::Body::wrap(Sent {
                left: body,
                here: here.clone(),
            })),
        };
        Ok(ask.headers(headers))
    }
}

fn told(answer: &Response) -> Answer {
    // One letter for each byte, as a browser has them.
    let text = |v: &header::HeaderValue| v.as_bytes().iter().map(|b| *b as char).collect();
    let headers = answer.headers().iter();
    Answer {
        status: answer.status().as_u16(),
        text: answer.status().canonical_reason().unwrap_or("").into(),
        url: answer.url().to_string(),
        headers: headers.map(|(n, v)| (n.to_string(), text(v))).collect(),
    }
}

impl Powers {
    /// A new page: what the one before had going is stopped, and what it still asks for is refused.
    pub fn new_page(&self) -> u64 {
        let page = {
            let mut all = lock(&self.0);
            all.page += 1;
            all.page
        };
        self.stop_all();
        page
    }

    /// Takes the id before the work begins, so that it can be stopped already then. `may` is asked when it is held: if the plugin
    /// is turned off meanwhile, either `may` sees it or `stop_plugin` finds this.
    fn hold(
        &self,
        (page, plugin, id): (u64, &str, &str),
        program: bool,
        may: impl FnOnce() -> R<()>,
    ) -> R<watch::Receiver<()>> {
        let gone = {
            let mut all = lock(&self.0);
            if page != all.page {
                return Err(stopped());
            }
            let like = |h: &&Held| !program || h.program;
            let count = all.held.values().filter(like).count();
            let own = |h: &&Held| like(h) && h.plugin == plugin;
            let own = all.held.values().filter(own).count();
            let most = if program { MOST_PROGRAMS } else { MOST };
            if count >= most.0 || own >= most.1 {
                let what = match program {
                    true => "too many programs are running",
                    false => "too much is going on at once",
                };
                return Err(fail(Code::Big, what));
            }
            if all.held.contains_key(id) {
                return Err(fail(Code::Taken, format!("{id} is used already")));
            }
            let (here, gone) = watch::channel(());
            let held = Held {
                plugin: plugin.into(),
                program,
                thing: Arc::new(Thing::Coming),
                here,
            };
            all.held.insert(id.into(), held);
            gone
        };
        self.or_stop(id, may())?;
        Ok(gone)
    }

    /// What was coming is here, unless it has been stopped.
    fn came(&self, id: &str, thing: Thing) -> R<()> {
        let mut all = lock(&self.0);
        let held = all.held.get_mut(id).ok_or_else(stopped)?;
        held.thing = Arc::new(thing);
        Ok(())
    }

    fn get(&self, id: &str) -> R<(Arc<Thing>, watch::Receiver<()>)> {
        let all = lock(&self.0);
        let held = all.held.get(id).ok_or_else(stopped)?;
        Ok((held.thing.clone(), held.here.subscribe()))
    }

    fn drop_if(&self, gone: impl Fn(&str, &Held) -> bool) {
        let mut all = lock(&self.0);
        let ids: Vec<String> = all
            .held
            .iter()
            .filter(|(id, held)| gone(id, held))
            .map(|(id, _)| id.clone())
            .collect();
        let dropped: Vec<_> = ids.iter().filter_map(|id| all.held.remove(id)).collect();
        drop(all); // so that nobody waits while they end
        drop(dropped);
    }

    /// One thing, or a whole run of a plugin.
    pub fn stop(&self, id: &str) {
        let under = format!("{id}/");
        self.drop_if(|key, _| key == id || key.starts_with(&under));
    }
    pub fn stop_plugin(&self, plugin: &str) {
        self.drop_if(|_, held| held.plugin == plugin);
    }
    pub fn stop_all(&self) {
        self.drop_if(|_, _| true);
    }

    /// Whatever went wrong, nothing is left under the id.
    fn or_stop<T>(&self, id: &str, done: R<T>) -> R<T> {
        done.inspect_err(|_| self.stop(id))
    }

    pub async fn http(
        &self,
        mut ask: Ask,
        body: Vec<u8>,
        may: impl FnOnce() -> R<()>,
    ) -> R<Answer> {
        let here = self.hold((ask.page, &ask.plugin, &ask.id), false, may)?;
        let (id, timeout, body) = (ask.id.clone(), ask.timeout, Bytes::from(body));
        let held = here.clone();
        let work = async {
            for _ in 0..10 {
                let sent = ask.request(body.clone(), &held)?.send().await;
                let answer = sent.map_err(|e| outside("no answer", &e.without_url()))?;
                if answer.status() == StatusCode::SWITCHING_PROTOCOLS {
                    let why = "it wants to go on as something else than a web page";
                    return Err(fail(Code::Outside, why));
                }
                if !ask.go_on(&answer) {
                    return Ok(answer);
                }
            }
            Err(fail(Code::Outside, "it only sends us on and on"))
        };
        let done = until(here, timeout, work).await.and_then(|answer| {
            let told = told(&answer);
            self.came(&id, Thing::Answer(Box::new(Turn::new(answer))))?;
            Ok(told)
        });
        self.or_stop(&id, done)
    }

    /// Gives which protocol the other side chose, or "".
    pub async fn socket(&self, mut ask: Ask, may: impl FnOnce() -> R<()>) -> R<String> {
        let here = self.hold((ask.page, &ask.plugin, &ask.id), false, may)?;
        let held = here.clone();
        // "ws:" and "wss:" are the same road as "http:" and "https:".
        if let Some((ws, rest)) = ask.url.trim_start().split_at_checked(2)
            && ws.eq_ignore_ascii_case("ws")
        {
            ask.url = format!("http{rest}");
        }
        let work = async {
            let key = generate_key();
            let ask = ask.request(Bytes::new(), &held)?;
            let ask = ask.header(header::CONNECTION, "Upgrade");
            let ask = ask.header(header::UPGRADE, "websocket");
            let ask = ask.header(header::SEC_WEBSOCKET_VERSION, "13");
            let ask = ask.header(header::SEC_WEBSOCKET_KEY, &key);
            let answer = ask.send().await;
            let answer = answer.map_err(|e| outside("no answer", &e.without_url()))?;
            let of = |name| answer.headers().get(name).and_then(|v| v.to_str().ok());
            let right = of(header::SEC_WEBSOCKET_ACCEPT)
                == Some(derive_accept_key(key.as_bytes()).as_str());
            if answer.status() != StatusCode::SWITCHING_PROTOCOLS || !right {
                let why = format!("it is no WebSocket, it answered {}", answer.status());
                return Err(fail(Code::Outside, why));
            }
            let chosen = of(header::SEC_WEBSOCKET_PROTOCOL).unwrap_or("").to_string();
            let line = answer.upgrade().await;
            let line = line.map_err(|e| outside("no answer", &e))?;
            let line = WebSocketStream::from_raw_socket(line, Role::Client, None).await;
            Ok((line, chosen))
        };
        let done = until(here, ask.timeout, work)
            .await
            .and_then(|(line, chosen)| {
                let (send, get) = line.split();
                self.came(&ask.id, Thing::Socket(Turn::new(send), Turn::new(get)))?;
                Ok(chosen)
            });
        self.or_stop(&ask.id, done)
    }

    /// `start` runs only when there is room for one more, and a few at a time.
    pub async fn program(
        &self,
        (page, plugin, id): (u64, &str, &str),
        may: impl FnOnce() -> R<()>,
        start: impl FnOnce() -> R<Program> + Send + 'static,
    ) -> R<u32> {
        let here = self.hold((page, plugin, id), true, may)?;
        let work = async {
            let turn = STARTING.acquire().await;
            let turn = turn.map_err(|e| fail(Code::Inside, e.to_string()))?;
            off(move || {
                let _turn = turn;
                start()
            })
            .await
        };
        // If it is stopped meanwhile, `program` is dropped, here or on its thread, and ends.
        let done = until(here, 0, work).await.and_then(|program| {
            let pid = program.pid;
            self.came(id, Thing::Program(program))?;
            Ok(pid)
        });
        self.or_stop(id, done)
    }

    /// The next piece, empty at the end. `which`: "out" or "err" of a program. From a socket the first byte says what it is:
    /// 1 text, 2 bytes, 0 the end with its number and reason as JSON. `timeout` is the longest silence, 0 for any. For a program it
    /// counts only when the program has ended, since what it started may hold on to the pipe for ever: then it is the end.
    pub async fn read(&self, id: &str, which: &str, timeout: u64) -> R<Vec<u8>> {
        let (thing, here) = self.get(id)?;
        match &*thing {
            Thing::Coming => Err(fail(Code::Busy, "it has not begun")),
            Thing::Answer(answer) => {
                let work = async {
                    let mut answer = answer.lock().await;
                    loop {
                        let piece = answer.chunk().await;
                        let piece = piece
                            .map_err(|e| outside("the answer was cut off", &e.without_url()))?;
                        match piece {
                            Some(piece) if piece.is_empty() => {}
                            piece => return Ok(piece.map_or(vec![], |p| p.to_vec())),
                        }
                    }
                };
                let done = until(here, timeout, work).await;
                if !matches!(&done, Ok(piece) if !piece.is_empty()) {
                    self.stop(id);
                }
                done
            }
            Thing::Socket(_, get) => {
                let work = async {
                    let mut get = get.lock().await;
                    loop {
                        let next = get.next().await;
                        let next = next.transpose().map_err(|e| outside("cut off", &e))?;
                        let (kind, bytes) = match next {
                            Some(Message::Text(text)) => (1, text.as_bytes().to_vec()),
                            Some(Message::Binary(bytes)) => (2, bytes.to_vec()),
                            Some(Message::Close(why)) => {
                                // So that our own goodbye is sent too.
                                let _ = get.next().await;
                                let (code, reason) = why.map_or((1005, String::new()), |w| {
                                    (w.code.into(), w.reason.to_string())
                                });
                                (0, serde_json::to_vec(&(code, reason))?)
                            }
                            None => (0, serde_json::to_vec(&(1006, ""))?),
                            Some(_) => continue, // they only ask whether we are here
                        };
                        return Ok([&[kind], &*bytes].concat());
                    }
                };
                let done = until(here, timeout, work).await;
                if !matches!(&done, Ok(piece) if piece[0] != 0) {
                    self.stop(id);
                }
                done
            }
            Thing::Program(program) => {
                let err = which == "err";
                if timeout > 0 && program.has_told(err) {
                    return Ok(vec![]);
                }
                let mut ended = program.ended.clone();
                let thing = thing.clone();
                let read = off(move || match &*thing {
                    Thing::Program(program) => program.read(err),
                    _ => Ok(vec![]),
                });
                if timeout == 0 {
                    return read.await;
                }
                let silence = async {
                    let _ = ended.wait_for(Option::is_some).await;
                    tokio::time::sleep(Duration::from_millis(timeout)).await;
                };
                match select(pin!(read), pin!(silence)).await {
                    Either::Left((piece, _)) => piece,
                    Either::Right(_) => Ok(vec![]),
                }
            }
        }
    }

    /// `how`: "text" or "bytes", or "end" when there is no more. A socket's end has its number and reason as JSON.
    pub async fn write(&self, id: &str, how: &str, bytes: Vec<u8>) -> R<()> {
        let (thing, here) = self.get(id)?;
        match &*thing {
            Thing::Socket(send, _) => {
                let message = match how {
                    "text" => Message::text(
                        String::from_utf8(bytes).map_err(|e| fail(Code::Name, e.to_string()))?,
                    ),
                    "bytes" => Message::binary(bytes),
                    _ => {
                        let (code, reason): (u16, String) = serde_json::from_slice(&bytes)?;
                        Message::Close(Some(tungstenite::protocol::CloseFrame {
                            code: code.into(),
                            reason: reason.into(),
                        }))
                    }
                };
                let work = async {
                    let sent = send.lock().await.send(message).await;
                    sent.map_err(|e| outside("it could not be sent", &e))
                };
                until(here, 0, work).await
            }
            Thing::Program(_) => {
                let end = how == "end";
                off(move || match &*thing {
                    Thing::Program(program) => program.write((!end).then_some(&bytes)),
                    _ => Ok(()),
                })
                .await
            }
            _ => Err(fail(Code::Name, "nothing can be written to it")),
        }
    }

    /// A program's own number when it has ended. None: it was stopped.
    pub async fn wait(&self, id: &str) -> R<Option<i32>> {
        let Ok((thing, here)) = self.get(id) else {
            return Ok(None);
        };
        let Thing::Program(program) = &*thing else {
            return Err(fail(Code::Name, "it is not a program"));
        };
        let mut ended = program.ended.clone();
        let work = async {
            let ended = ended.wait_for(Option::is_some).await;
            Ok(ended.ok().and_then(|e| (*e).flatten()))
        };
        match until(here, 0, work).await {
            Err(e) if e.code == Code::Missing => Ok(None),
            done => done,
        }
    }

    #[cfg(test)]
    pub fn count(&self) -> usize {
        lock(&self.0).held.len()
    }
}

/// On a thread that may wait, since reading from a program takes as long as the program likes.
pub async fn off<T: Send + 'static>(work: impl FnOnce() -> R<T> + Send + 'static) -> R<T> {
    let done = tauri::async_runtime::spawn_blocking(work).await;
    done.map_err(|e| fail(Code::Inside, e.to_string()))?
}

#[cfg(test)]
#[path = "powers_test.rs"]
mod tests;
