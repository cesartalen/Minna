//! A plugin that other programs on this computer can ask, over HTTP. Whoever asks must have the key, and no page in a browser is
//! answered, whatever it has: it says where it comes from, or calls this computer by another name.

use crate::{
    types::{Code, R, fail},
    watch::lock,
};
use bytes::Bytes;
use futures_util::future::{Either, select};
use http_body_util::{BodyExt, Full, LengthLimitError, Limited};
use hyper::{
    HeaderMap, Method, Request, Response, StatusCode,
    body::{Body, Incoming},
    header::{self, HeaderName, HeaderValue},
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::TokioIo;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    convert::Infallible,
    io::ErrorKind,
    net::Ipv4Addr,
    pin::pin,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering::Relaxed},
    },
    time::Duration,
};
use tokio::{
    net::{TcpListener, TcpSocket},
    sync::{Mutex as Turn, Semaphore, mpsc, oneshot, watch},
    task::{AbortHandle, JoinSet},
    time::{Instant, timeout, timeout_at},
};

use tokio_tungstenite::tungstenite::handshake::client::generate_key;

/// What comes with a question, in bytes.
const MOST: usize = 10 << 20;
/// The same for all questions together, until they are answered, in KB.
const TOGETHER: usize = 40 << 10;
/// Questions at once, each on a line of its own.
const LINES: usize = 100;
/// Lines that have not shown the key yet. When there is one more, the oldest has to go, so that nobody without it keeps others out.
/// More than a program with the key opens at once, since its lines are strangers too until they are read.
const STRANGERS: usize = 256;
/// How long it may take to show the key, to send what comes with the question, for a plugin to think, and to take the answer.
const HEAD: Duration = Duration::from_secs(5);
const SAYING: Duration = Duration::from_secs(30);
const THINKING: Duration = Duration::from_secs(120);
const TAKING: Duration = Duration::from_secs(60);

#[derive(Serialize)]
struct Asked<'a> {
    number: u64,
    method: &'a str,
    /// With what follows "?".
    path: &'a str,
    headers: Vec<(&'a str, String)>,
}
#[derive(Deserialize)]
struct Told {
    number: u64,
    status: u16,
    headers: Vec<(String, String)>,
}
type Reply = Response<Full<Bytes>>;

/// Those who wait for an answer, by their number.
#[derive(Default)]
struct Waiting(Mutex<(u64, HashMap<u64, oneshot::Sender<Reply>>)>);

struct Door {
    port: u16,
    key: String,
    waiting: Arc<Waiting>,
    lines: Semaphore,
    room: Semaphore,
    /// JSON with its length before it, and then what came with it.
    to: mpsc::Sender<Vec<u8>>,
}

pub struct Listener {
    asked: Turn<mpsc::Receiver<Vec<u8>>>,
    waiting: Arc<Waiting>,
    all: AbortHandle,
}
impl Drop for Listener {
    fn drop(&mut self) {
        self.all.abort(); // and with it every line, and the port is free
    }
}

fn framed(head: &impl Serialize, body: &[u8]) -> R<Vec<u8>> {
    let head = serde_json::to_vec(head)?;
    Ok([&(head.len() as u32).to_le_bytes(), &*head, body].concat())
}

fn open(port: u16) -> std::io::Result<TcpListener> {
    let socket = TcpSocket::new_v4()?;
    // Windows would else let another program take the same port beside us, and get what is asked, with the key.
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawSocket;
        use windows_sys::Win32::Networking::WinSock::{
            SO_EXCLUSIVEADDRUSE, SOL_SOCKET, setsockopt,
        };
        let yes = 1i32.to_ne_bytes();
        // SAFETY: the socket is open, and `yes` is as long as told.
        let failed = unsafe {
            setsockopt(
                socket.as_raw_socket() as usize,
                SOL_SOCKET,
                SO_EXCLUSIVEADDRUSE,
                yes.as_ptr(),
                yes.len() as i32,
            )
        };
        if failed != 0 {
            return Err(std::io::Error::last_os_error());
        }
    }
    // Only from this computer: nothing on the network can reach it.
    socket.bind((Ipv4Addr::LOCALHOST, port).into())?;
    socket.listen(200) // more than Windows lets wait
}

/// 32 bytes by chance, with nothing in them that has to be written in another way somewhere.
pub fn key() -> String {
    let two = [generate_key(), generate_key()].concat();
    two.replace('+', "-").replace('/', "_").replace('=', "")
}

impl Listener {
    pub fn start(port: u16, key: String) -> R<Listener> {
        if port < 1024 {
            return Err(fail(Code::Name, "a port is a number from 1024 to 65535"));
        }
        let listener = open(port).map_err(|e| match e.kind() {
            ErrorKind::AddrInUse | ErrorKind::PermissionDenied => {
                let why = format!("another program has the port {port}, or Windows keeps it");
                fail(Code::Taken, why)
            }
            _ => fail(Code::Outside, format!("nobody can be heard: {e}")),
        })?;
        let (to, asked) = mpsc::channel(LINES);
        let waiting = Arc::new(Waiting::default());
        let door = Arc::new(Door {
            port,
            key,
            waiting: waiting.clone(),
            lines: Semaphore::new(LINES),
            room: Semaphore::new(TOGETHER),
            to,
        });
        let all = tokio::spawn(answer(listener, door)).abort_handle();
        Ok(Listener {
            asked: Turn::new(asked),
            waiting,
            all,
        })
    }

    /// The next question.
    pub async fn read(&self) -> R<Vec<u8>> {
        let next = self.asked.lock().await.recv().await;
        next.ok_or_else(|| fail(Code::Missing, "it has been stopped"))
    }

    /// The answer to one. That whoever asked has gone is no error.
    pub fn write(&self, piece: &[u8]) -> R<()> {
        let wrong = || fail(Code::Name, "it is no answer");
        let (length, rest) = piece.split_first_chunk().ok_or_else(wrong)?;
        let (head, body) = rest
            .split_at_checked(u32::from_le_bytes(*length) as usize)
            .ok_or_else(wrong)?;
        let told: Told = serde_json::from_slice(head)?;
        let mut reply = Response::new(Full::new(Bytes::copy_from_slice(body)));
        *reply.status_mut() = StatusCode::from_u16(told.status)
            .ok()
            .filter(|s| !s.is_informational())
            .ok_or_else(wrong)?;
        for (name, value) in &told.headers {
            let name = HeaderName::try_from(name).map_err(|_| wrong())?;
            // How it is sent is not the plugin's to say, nor that a page may read it.
            let ours = [
                header::CONNECTION,
                header::CONTENT_LENGTH,
                header::TRANSFER_ENCODING,
                header::UPGRADE,
            ];
            if ours.contains(&name) || name.as_str().starts_with("access-control-") {
                continue;
            }
            let value = HeaderValue::from_str(value).map_err(|_| wrong())?;
            reply.headers_mut().append(name, value);
        }
        let to = lock(&self.waiting.0).1.remove(&told.number);
        if let Some(to) = to {
            let _ = to.send(reply);
        }
        Ok(())
    }
}

async fn answer(listener: TcpListener, door: Arc<Door>) {
    let mut all = JoinSet::new();
    let mut strangers: VecDeque<(AbortHandle, Arc<AtomicBool>)> = VecDeque::new();
    loop {
        while all.try_join_next().is_some() {}
        let Ok((line, _)) = listener.accept().await else {
            // It may be out of something for a while.
            tokio::time::sleep(Duration::from_millis(100)).await;
            continue;
        };
        strangers.retain(|(line, known)| !line.is_finished() && !known.load(Relaxed));
        if strangers.len() >= STRANGERS
            && let Some((oldest, _)) = strangers.pop_front()
        {
            oldest.abort();
        }
        let door = door.clone();
        let known = Arc::new(AtomicBool::new(false));
        let its = known.clone();
        let line = all.spawn(async move {
            // When it is over at the latest, whatever it waits for.
            let (within, mut until) = watch::channel(Instant::now() + HEAD);
            let serve = service_fn(|request| async {
                let may = door.may(&request);
                if may.is_ok() {
                    its.store(true, Relaxed);
                    within.send_replace(Instant::now() + SAYING * 3 + THINKING);
                }
                let reply = match may {
                    Ok(()) => door.serve(request).await,
                    Err(no) => Err(no),
                };
                if its.load(Relaxed) {
                    within.send_replace(Instant::now() + TAKING);
                }
                Ok::<_, Infallible>(reply.unwrap_or_else(|(status, why)| said(status, why)))
            });
            // One question a line.
            let line = http1::Builder::new()
                .keep_alive(false)
                .serve_connection(TokioIo::new(line), serve);
            let mut line = pin!(line);
            loop {
                let last = *until.borrow_and_update();
                let next = pin!(until.changed());
                let Ok(Either::Right(_)) = timeout_at(last, select(&mut line, next)).await else {
                    return;
                };
            }
        });
        strangers.push_back((line, known));
    }
}

fn said(status: StatusCode, why: &str) -> Reply {
    let mut reply = Response::new(Full::new(Bytes::from(format!("{why}\n"))));
    *reply.status_mut() = status;
    let kind = HeaderValue::from_static("text/plain; charset=utf-8");
    reply.headers_mut().insert(header::CONTENT_TYPE, kind);
    // So that nobody who is refused keeps a line from others.
    let close = HeaderValue::from_static("close");
    reply.headers_mut().insert(header::CONNECTION, close);
    if status == StatusCode::UNAUTHORIZED {
        let how = HeaderValue::from_static("Bearer");
        reply.headers_mut().insert(header::WWW_AUTHENTICATE, how);
    }
    reply
}

/// In the same time whatever the difference is.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0, |all, (a, b)| all | (a ^ b)) == 0
}

type No = (StatusCode, &'static str);

impl Door {
    /// Who may ask. A page that has made its own name lead here says that name in `Host`, and any other page says `Origin`, or `Sec-Fetch-…`
    /// where there is no origin to say.
    fn may(&self, request: &Request<Incoming>) -> Result<(), No> {
        let headers: &HeaderMap = request.headers();
        let port = self.port;
        let mut hosts = headers.get_all(header::HOST).iter();
        let ours = [format!("127.0.0.1:{port}"), format!("localhost:{port}")];
        let right = |host: &HeaderValue| {
            ours.iter()
                .any(|own| host.as_bytes().eq_ignore_ascii_case(own.as_bytes()))
        };
        if !hosts.next().is_some_and(right)
            || hosts.next().is_some()
            || request.uri().authority().is_some()
        {
            let why = "Ask for 127.0.0.1 or localhost, with the port.";
            return Err((StatusCode::MISDIRECTED_REQUEST, why));
        }
        let page = |name: &HeaderName| name == header::ORIGIN || name.as_str().starts_with("sec-");
        if headers.keys().any(page) {
            let why = "Pages in a browser are not answered, only programs.";
            return Err((StatusCode::FORBIDDEN, why));
        }
        let mut keys = headers.get_all(header::AUTHORIZATION).iter();
        let key = keys.next().map_or(&b""[..], HeaderValue::as_bytes);
        let own = format!("Bearer {}", self.key);
        if keys.next().is_some() || !same(key, own.as_bytes()) {
            let why =
                "The key is wrong or missing. Send it as the header “Authorization: Bearer <key>”.";
            return Err((StatusCode::UNAUTHORIZED, why));
        }
        let known = [
            Method::GET,
            Method::HEAD,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
        ];
        match known.contains(request.method()) {
            true => Ok(()),
            false => Err((
                StatusCode::METHOD_NOT_ALLOWED,
                "There is no such method here.",
            )),
        }
    }

    async fn serve(&self, request: Request<Incoming>) -> Result<Reply, No> {
        let busy = |_| (StatusCode::SERVICE_UNAVAILABLE, "Too many ask at once.");
        let gone = |_| (StatusCode::SERVICE_UNAVAILABLE, "It is being closed.");
        let turn = timeout(SAYING, self.lines.acquire()).await;
        let _turn = turn.map_err(busy)?.map_err(gone)?;
        let (head, body) = request.into_parts();
        let large = (StatusCode::PAYLOAD_TOO_LARGE, "At most 10 MB.");
        if body.size_hint().lower() > MOST as u64 {
            return Err(large);
        }
        // As much as it says that it is, or may be.
        let size = body.size_hint().upper().unwrap_or(MOST as u64);
        let size = size.min(MOST as u64).div_ceil(1024) as u32;
        let room = timeout(SAYING, self.room.acquire_many(size)).await;
        let _room = room.map_err(busy)?.map_err(gone)?;
        let body = timeout(SAYING, Limited::new(body, MOST).collect())
            .await
            .map_err(|_| (StatusCode::REQUEST_TIMEOUT, "It took too long to come."))?
            .map_err(|e| match e.is::<LengthLimitError>() {
                true => large,
                false => (StatusCode::BAD_REQUEST, "It was cut off."),
            })?
            .to_bytes();
        let (tell, told) = oneshot::channel();
        let number = {
            let mut waiting = lock(&self.waiting.0);
            waiting.0 += 1;
            let number = waiting.0;
            waiting.1.insert(number, tell);
            number
        };
        let _gone = Gone(&self.waiting, number);
        let asked = Asked {
            number,
            method: head.method.as_str(),
            path: head.uri.path_and_query().map_or("/", |p| p.as_str()),
            // The key is between whoever asks and us.
            headers: (head.headers.iter())
                .filter(|(name, _)| *name != header::AUTHORIZATION)
                .map(|(name, value)| {
                    let value = String::from_utf8_lossy(value.as_bytes());
                    (name.as_str(), value.into_owned())
                })
                .collect(),
        };
        let closed = (StatusCode::SERVICE_UNAVAILABLE, "It is being closed.");
        let piece = framed(&asked, &body).map_err(|_| closed)?;
        self.to.send(piece).await.map_err(|_| closed)?;
        let late = (StatusCode::GATEWAY_TIMEOUT, "The plugin did not answer.");
        let told = timeout(THINKING, told).await.map_err(|_| late)?;
        told.map_err(|_| closed)
    }
}

/// Whoever asked has got an answer, or has gone.
struct Gone<'a>(&'a Waiting, u64);
impl Drop for Gone<'_> {
    fn drop(&mut self) {
        lock(&self.0.0).1.remove(&self.1);
    }
}

#[cfg(test)]
#[path = "listen_test.rs"]
mod tests;
