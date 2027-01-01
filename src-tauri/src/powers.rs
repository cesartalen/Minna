//! What a plugin may do outside Minna when a person has said yes to it: the internet and programs. `commands.rs` asks
//! `plugins::may` first. Everything begun here is held under an id that the page chose, "<run of a plugin>/<number>",
//! until it is stopped by that id, by the run, by the plugin, by a page that is loaded again or by the end of Minna.
//! The page asks for each piece, so nothing is ever read faster than the plugin takes it.

use crate::{
    desktop::Small,
    listen::Listener,
    programs::Program,
    types::{Code, R, fail},
    watch::lock,
    web::Web,
};
use bytes::Bytes;
use futures_util::{
    SinkExt, StreamExt,
    future::{Either, select},
    stream::{SplitSink, SplitStream},
};
use http_body::{Body, Frame, SizeHint};
use reqwest::{
    Client, Method, Response, StatusCode, Upgraded, Url,
    dns::{Addrs, Name, Resolve, Resolving},
    header,
    redirect::Policy,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeSet, HashMap},
    error::Error,
    io,
    net::{IpAddr, ToSocketAddrs},
    pin::{Pin, pin},
    sync::{Arc, Mutex, OnceLock},
    task::{Context, Poll},
    time::Duration,
};
use tokio::{
    runtime::Runtime,
    sync::{Mutex as Turn, Notify, Semaphore, watch},
};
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

/// The headers that go along when a site sends us on to another one.
const PLAIN: [&str; 8] = [
    "accept",
    "accept-language",
    "cache-control",
    "content-encoding",
    "content-language",
    "content-type",
    "range",
    "user-agent",
];

type Line = WebSocketStream<Upgraded>;
pub enum Thing {
    /// Asked for, and not there yet.
    Coming,
    Answer(Box<Turn<(Response, Option<Alone>)>>),
    Socket(Turn<SplitSink<Line, Message>>, Turn<SplitStream<Line>>),
    Program(Program),
    /// Something that only tells, and what does the telling.
    Teller(Arc<News>, #[expect(dead_code)] Box<dyn Send + Sync>),
    Window(Box<Small>),
    Web(Web),
    Listener(Box<Listener>),
}

/// What there is to tell that has not been read. The same thing twice is told once.
#[derive(Default)]
pub struct News(Mutex<BTreeSet<String>>, Notify, Duration);
impl News {
    /// Waits a little after the first, when one thing is told as many.
    pub fn settled() -> News {
        News(Mutex::default(), Notify::new(), Duration::from_millis(50))
    }
    pub fn tell(&self, what: String) {
        lock(&self.0).insert(what);
        self.1.notify_one();
    }
    pub async fn read(&self) -> Vec<String> {
        loop {
            self.1.notified().await;
            tokio::time::sleep(self.2).await;
            let all = std::mem::take(&mut *lock(&self.0));
            if !all.is_empty() {
                return all.into_iter().collect();
            }
        }
    }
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

/// This computer, or the network it is in.
fn is_inside(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(ip) => {
            ip.is_private()
                || ip.is_link_local()
                || ip.is_broadcast()
                || matches!(ip.octets(), [0 | 127, ..] | [100, 64..=127, ..])
        }
        // NAT64: the last part is an address of the old kind, or the whole is for one's own network.
        IpAddr::V6(ip) if ip.segments()[..6] == [0x64, 0xff9b, 0, 0, 0, 0] => {
            let [.., a, b, c, d] = ip.octets();
            is_inside(IpAddr::from([a, b, c, d]))
        }
        IpAddr::V6(ip) => {
            ip.segments()[..3] == [0x64, 0xff9b, 1]
                || ip.is_loopback()
                || ip.is_unspecified()
                || ip.is_unique_local()
                || ip.is_unicast_link_local()
        }
    }
}
/// The same of an address with a number in place of a name, which nobody looks up.
fn is_inside_by_number(url: &str) -> bool {
    let url = Url::parse(url).ok();
    let host = url.as_ref().and_then(Url::host_str).unwrap_or("");
    host.trim_matches(['[', ']']).parse().is_ok_and(is_inside)
}
const INSIDE: &str = "a site on the internet sends us on to this computer or its own network";

/// The one that all share, with its open connections. `outside`: it goes to nothing that `is_inside`.
fn client(outside: bool) -> R<&'static Client> {
    static CLIENTS: [OnceLock<Client>; 2] = [const { OnceLock::new() }; 2];
    let client = &CLIENTS[usize::from(outside)];
    if let Some(made) = client.get() {
        return Ok(made);
    }
    let made = new_client(outside)?;
    Ok(client.get_or_init(|| made))
}
fn new_client(outside_only: bool) -> R<Client> {
    Client::builder()
        .user_agent(concat!("Minna/", env!("CARGO_PKG_VERSION")))
        .dns_resolver(Names { outside_only })
        .redirect(Policy::none()) // see `Ask::go_on`
        .build()
        .map_err(|e| outside("the internet cannot be used", &e))
}

/// Where something long is sent from. `hyper` keeps a connection until the other side has taken what is on its way, which one that
/// never reads does not do. So this has a thread and a connection of its own, which are gone in the moment this is dropped.
pub struct Alone(Client, Option<Runtime>);
impl Alone {
    fn new(outside: bool) -> R<Alone> {
        let mut threads = tokio::runtime::Builder::new_multi_thread();
        let threads = threads.worker_threads(1).enable_all().build();
        let threads = threads.map_err(|e| fail(Code::Inside, e.to_string()))?;
        Ok(Alone(new_client(outside)?, Some(threads)))
    }
}
impl Drop for Alone {
    fn drop(&mut self) {
        if let Some(threads) = self.1.take() {
            threads.shutdown_background();
        }
    }
}

struct Names {
    outside_only: bool,
}
impl Resolve for Names {
    fn resolve(&self, name: Name) -> Resolving {
        let outside_only = self.outside_only;
        Box::pin(async move {
            let found = look_up(move || (name.as_str(), 0).to_socket_addrs()).await?;
            let mut found = found
                .filter(move |at| !outside_only || !is_inside(at.ip()))
                .peekable();
            if outside_only && found.peek().is_none() {
                return Err(INSIDE.into());
            }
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

/// What is sent, a piece at a time, since the system would take all of it at once.
struct Sent(Bytes);
impl Body for Sent {
    type Data = Bytes;
    type Error = io::Error;
    fn poll_frame(
        mut self: Pin<&mut Self>,
        _: &mut Context,
    ) -> Poll<Option<io::Result<Frame<Bytes>>>> {
        let next = self.0.len().min(PIECE);
        Poll::Ready((next > 0).then(|| Ok(Frame::data(self.0.split_to(next)))))
    }
    fn is_end_stream(&self) -> bool {
        self.0.is_empty()
    }
    fn size_hint(&self) -> SizeHint {
        SizeHint::with_exact(self.0.len() as u64)
    }
}

impl Ask {
    /// To where a site sends us, as a browser does it. False: this is the answer.
    fn go_on(&mut self, answer: &Response, body: &mut Bytes) -> bool {
        let status = answer.status().as_u16();
        let to = answer.headers().get(header::LOCATION);
        let to = to.and_then(|to| to.to_str().ok());
        let to = to.and_then(|to| Url::parse(&self.url).ok()?.join(to).ok());
        let Some(to) = to.filter(|_| self.follow && matches!(status, 301..=303 | 307 | 308)) else {
            return false;
        };
        let is = |name: &str| self.method.eq_ignore_ascii_case(name);
        if (status == 303 && !is("HEAD")) || (status < 303 && is("POST")) {
            self.method = "GET".into();
            body.clear();
            let about = |name: &str| name.to_ascii_lowercase().starts_with("content-");
            self.headers.retain(|(name, _)| !about(name));
        }
        // A key can have any name, so another site gets only what is known to be none.
        if to.origin() != answer.url().origin() {
            self.headers
                .retain(|(name, _)| PLAIN.contains(&&*name.to_ascii_lowercase()));
        }
        self.url = to.into();
        true
    }

    fn request(&self, client: &Client, body: Bytes) -> R<reqwest::RequestBuilder> {
        let wrong = |what: String| fail(Code::Name, what);
        let url = Url::parse(&self.url).map_err(|e| wrong(format!("{}: {e}", self.url)))?;
        if !matches!(url.scheme(), "http" | "https") {
            return Err(wrong(format!("{url} is not on the internet")));
        }
        let method = match &*self.method {
            "" => "GET",
            method => method,
        };
        let method: Method = method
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
        // Some sites wait for ever when they are not told that there is nothing.
        if body.is_empty() && matches!(method, Method::POST | Method::PUT | Method::PATCH) {
            headers.insert(header::CONTENT_LENGTH, 0.into());
        }
        let ask = client.request(method, url);
        let ask = match body.len() {
            0 => ask,
            1..=PIECE => ask.body(body),
            _ => ask.body(reqwest::Body::wrap(Sent(body))),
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

    pub fn thing(&self, id: &str) -> R<Arc<Thing>> {
        Ok(self.get(id)?.0)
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
        let (id, timeout, mut body) = (ask.id.clone(), ask.timeout, Bytes::from(body));
        let work = async {
            let mut alone = None;
            // Has a site on the internet answered? Then it is not to send us on to a router or anything else that listens only here.
            let mut outside_only = false;
            for _ in 0..10 {
                if body.len() <= PIECE {
                    alone = None;
                } else if alone.is_none() {
                    alone = Some(Alone::new(outside_only)?);
                }
                let sent = match &alone {
                    Some(Alone(client, Some(threads))) => {
                        let sent = threads.spawn(ask.request(client, body.clone())?.send());
                        sent.await.map_err(|e| fail(Code::Inside, e.to_string()))?
                    }
                    _ => {
                        let client = client(outside_only)?;
                        ask.request(client, body.clone())?.send().await
                    }
                };
                let answer = sent.map_err(|e| outside("no answer", &e.without_url()))?;
                if answer.status() == StatusCode::SWITCHING_PROTOCOLS {
                    let why = "it wants to go on as something else than a web page";
                    return Err(fail(Code::Outside, why));
                }
                if !ask.go_on(&answer, &mut body) {
                    return Ok((answer, alone));
                }
                let from = answer.remote_addr();
                if !outside_only && from.is_some_and(|at| !is_inside(at.ip())) {
                    (outside_only, alone) = (true, None);
                }
                if outside_only && is_inside_by_number(&ask.url) {
                    return Err(fail(Code::Outside, INSIDE));
                }
            }
            Err(fail(Code::Outside, "it only sends us on and on"))
        };
        let done = until(here, timeout, work)
            .await
            .and_then(|(answer, alone)| {
                let told = told(&answer);
                self.came(&id, Thing::Answer(Box::new(Turn::new((answer, alone)))))?;
                Ok(told)
            });
        self.or_stop(&id, done)
    }

    /// Gives which protocol the other side chose, or "".
    pub async fn socket(&self, mut ask: Ask, may: impl FnOnce() -> R<()>) -> R<String> {
        let here = self.hold((ask.page, &ask.plugin, &ask.id), false, may)?;
        // "ws:" and "wss:" are the same road as "http:" and "https:".
        if let Some((ws, rest)) = ask.url.trim_start().split_at_checked(2)
            && ws.eq_ignore_ascii_case("ws")
        {
            ask.url = format!("http{rest}");
        }
        let work = async {
            let key = generate_key();
            let ask = ask.request(client(false)?, Bytes::new())?;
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

    /// Anything that is there as soon as it is made. `make` runs where it may wait.
    pub async fn begin(
        &self,
        (page, plugin, id): (u64, &str, &str),
        may: impl FnOnce() -> R<()>,
        make: impl FnOnce() -> R<Thing> + Send + 'static,
    ) -> R<()> {
        let here = self.hold((page, plugin, id), false, may)?;
        let made = until(here, 0, off(make)).await;
        self.or_stop(id, made.and_then(|it| self.came(id, it)))
    }

    /// Something that `first` has made by itself, for the same plugin and page.
    #[cfg_attr(not(windows), expect(dead_code))]
    pub fn beside(&self, first: &str, id: &str, thing: Thing) -> R<()> {
        let (page, plugin) = {
            let all = lock(&self.0);
            let held = all.held.get(first).ok_or_else(stopped)?;
            (all.page, held.plugin.clone())
        };
        self.hold((page, &plugin, id), false, || Ok(()))?;
        self.came(id, thing)
    }

    /// The next piece, empty at the end. `which`: "out" or "err" of a program. From a socket the first byte says what it is:
    /// 1 text, 2 bytes, 0 the end with its number and reason as JSON. What only tells gives a list of texts as JSON. `timeout` is the
    /// longest silence, 0 for any. For a program it counts only when the program has ended, since what it started may hold on to the pipe for ever: then it is the end.
    pub async fn read(&self, id: &str, which: &str, timeout: u64) -> R<Vec<u8>> {
        let (thing, here) = self.get(id)?;
        match &*thing {
            Thing::Coming => Err(fail(Code::Busy, "it has not begun")),
            Thing::Window(_) => Err(fail(Code::Name, "a window has nothing to read")),
            Thing::Answer(answer) => {
                let work = async {
                    let mut answer = answer.lock().await;
                    loop {
                        let piece = answer.0.chunk().await;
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
            Thing::Listener(listener) => until(here, timeout, listener.read()).await,
            Thing::Teller(news, _) => {
                let work = async { Ok(serde_json::to_vec(&news.read().await)?) };
                until(here, timeout, work).await
            }
            Thing::Web(web) => {
                let work = async { Ok(serde_json::to_vec(&web.told.read().await)?) };
                until(here, timeout, work).await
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

    /// `how`: "text" or "bytes", or "end" when there is no more. "size" of a program in a terminal: [columns, rows]. A socket's end has its number and reason as JSON. A window is told
    /// "show", "hide" or "toggle".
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
            Thing::Program(program) if how == "size" => {
                program.resize(serde_json::from_slice(&bytes)?)
            }
            Thing::Program(_) => {
                let end = how == "end";
                off(move || match &*thing {
                    Thing::Program(program) => program.write((!end).then_some(&bytes)),
                    _ => Ok(()),
                })
                .await
            }
            Thing::Window(small) => small.turn(how),
            Thing::Listener(listener) => listener.write(&bytes),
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
