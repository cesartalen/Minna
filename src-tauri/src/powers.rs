//! What a plugin may do outside Minna when a person has said yes to it: the internet and programs. `commands.rs` asks
//! `plugins::may` first. Everything begun here is held under an id that the page chose, "<run of a plugin>/<number>",
//! until it is stopped by that id, by the run, by the plugin, by a page that is loaded again or by the end of Minna.
//! The page asks for each piece, so nothing is ever read faster than the plugin takes it.

use crate::{
    programs::Program,
    types::{Code, R, fail},
    watch::lock,
};
use futures_util::{
    SinkExt, StreamExt,
    future::{Either, select},
    stream::{SplitSink, SplitStream},
};
use reqwest::{Client, Response, StatusCode, Upgraded, Url, header, redirect::Policy};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    error::Error,
    pin::pin,
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tokio::sync::{Mutex as Turn, watch};
use tokio_tungstenite::{
    WebSocketStream,
    tungstenite::{
        self, Message,
        handshake::{client::generate_key, derive_accept_key},
        protocol::Role,
    },
};

/// At once, for all plugins together. A program may take three threads that wait.
const MOST: usize = 1000;
const MOST_PROGRAMS: usize = 100;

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
pub struct Powers(Mutex<HashMap<String, Held>>);

#[derive(Deserialize)]
pub struct Ask {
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
        .redirect(if follow {
            Policy::default()
        } else {
            Policy::none()
        })
        .build()
        .map_err(|e| outside("the internet cannot be used", &e))?;
    Ok(at.get_or_init(|| made))
}

impl Ask {
    fn request(&self, body: Vec<u8>) -> R<reqwest::RequestBuilder> {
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
        let ask = match body.is_empty() {
            true => ask,
            false => ask.body(body),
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
    /// Takes the id before the work begins, so that it can be stopped already then.
    fn hold(&self, plugin: &str, id: &str, thing: Thing) -> R<watch::Receiver<()>> {
        let mut all = lock(&self.0);
        if all.len() >= MOST {
            return Err(fail(Code::Big, "too much is going on at once"));
        }
        if all.contains_key(id) {
            return Err(fail(Code::Taken, format!("{id} is used already")));
        }
        let (here, gone) = watch::channel(());
        let held = Held {
            plugin: plugin.into(),
            thing: Arc::new(thing),
            here,
        };
        all.insert(id.into(), held);
        Ok(gone)
    }

    /// What was coming is here, unless it has been stopped.
    fn came(&self, id: &str, thing: Thing) -> R<()> {
        let mut all = lock(&self.0);
        let held = all.get_mut(id).ok_or_else(stopped)?;
        held.thing = Arc::new(thing);
        Ok(())
    }

    fn get(&self, id: &str) -> R<(Arc<Thing>, watch::Receiver<()>)> {
        let all = lock(&self.0);
        let held = all.get(id).ok_or_else(stopped)?;
        Ok((held.thing.clone(), held.here.subscribe()))
    }

    fn drop_if(&self, gone: impl Fn(&str, &Held) -> bool) {
        let mut all = lock(&self.0);
        let ids: Vec<String> = all
            .iter()
            .filter(|(id, held)| gone(id, held))
            .map(|(id, _)| id.clone())
            .collect();
        let dropped: Vec<_> = ids.iter().filter_map(|id| all.remove(id)).collect();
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

    pub async fn http(&self, ask: Ask, body: Vec<u8>) -> R<Answer> {
        let here = self.hold(&ask.plugin, &ask.id, Thing::Coming)?;
        let work = async {
            let sent = ask.request(body)?.send().await;
            sent.map_err(|e| outside("no answer", &e.without_url()))
        };
        let done = until(here, ask.timeout, work).await.and_then(|answer| {
            let told = told(&answer);
            self.came(&ask.id, Thing::Answer(Box::new(Turn::new(answer))))?;
            Ok(told)
        });
        self.or_stop(&ask.id, done)
    }

    /// Gives which protocol the other side chose, or "".
    pub async fn socket(&self, mut ask: Ask) -> R<String> {
        let here = self.hold(&ask.plugin, &ask.id, Thing::Coming)?;
        // "ws:" and "wss:" are the same road as "http:" and "https:".
        if let Some(rest) = ask.url.strip_prefix("ws") {
            ask.url = format!("http{rest}");
        }
        let work = async {
            let key = generate_key();
            let ask = ask.request(vec![])?;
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

    /// `start` runs only when there is room for one more.
    pub fn program(&self, plugin: &str, id: &str, start: impl FnOnce() -> R<Program>) -> R<u32> {
        let programs = {
            let all = lock(&self.0);
            let is = |h: &&Held| matches!(&*h.thing, Thing::Program(_));
            all.values().filter(is).count()
        };
        if programs >= MOST_PROGRAMS {
            return Err(fail(Code::Big, "too many programs are running"));
        }
        self.hold(plugin, id, Thing::Coming)?;
        let done = start().and_then(|program| {
            let pid = program.pid;
            // If it was stopped meanwhile, `program` is dropped here and ends.
            self.came(id, Thing::Program(program))?;
            Ok(pid)
        });
        self.or_stop(id, done)
    }

    /// The next piece, empty at the end. `which`: "out" or "err" of a program. From a socket the first byte says what it is:
    /// 1 text, 2 bytes, 0 the end with its number and reason as JSON.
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
            Thing::Program(_) => {
                let err = which == "err";
                off(move || match &*thing {
                    Thing::Program(program) => program.read(err),
                    _ => Ok(vec![]),
                })
                .await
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
        lock(&self.0).len()
    }
}

/// On a thread that may wait, since reading from a program takes as long as the program likes.
async fn off<T: Send + 'static>(work: impl FnOnce() -> R<T> + Send + 'static) -> R<T> {
    let done = tauri::async_runtime::spawn_blocking(work).await;
    done.map_err(|e| fail(Code::Inside, e.to_string()))?
}

#[cfg(test)]
#[path = "powers_test.rs"]
mod tests;
