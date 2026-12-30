import { core, type CoreError, type Listed, type Rect, type Shape, type Spot } from "./core.ts";
import { asText, UNSEEN } from "./write/html.ts";

/**
 * What reaches outside Minna. A plugin names each one it wants in plugin.json, `"powers": ["internet"]`, the person is told when they
 * turn it on, and the core looks it up before every use. Without it a call fails with a `CoreError` "power".
 * Whatever a plugin has going is stopped when the plugin is.
 */
export interface Powers {
  readonly internet: {
    /** As the browser's `fetch`, but no site can refuse it because of where it comes from, all headers may be sent (also Cookie, Origin
     *  and User-Agent), and no cookies are kept. `cookies` has what the answer sets. The body comes as it is read, so answers that go
     *  on for long work. Fails with a `CoreError` "outside" when nobody answers and "late" when it takes too long.
     *  Say `response.body.cancel()` if you do not want the rest. */
    fetch(url: string | URL, ask?: Ask & { method?: string; body?: BodyInit | null; redirect?: "follow" | "manual" }): Promise<Response & { cookies: string[] }>;
    /** A picture as an address for `<img src>`, or for `url("...")` in CSS. It has the bytes in it, so it is fetched only now, and at most 10 MB. */
    picture(url: string | URL, ask?: Ask): Promise<string>;
    /** A WebSocket: "wss://..." It is open when the promise resolves. */
    socket(url: string | URL, ask?: Ask & { protocols?: string[] }): Promise<Socket>;
  };
  readonly programs: {
    /** Starts a program, never through a shell: each of `args` reaches it as it is. A program can do anything the person can. */
    start(file: string, args?: string[], how?: How): Promise<Program>;
    /** The same for one that does its work and ends. Gives all it wrote, as text. What it has started and left behind is ended. */
    run(file: string, args?: string[], how?: How & { input?: string | Uint8Array }): Promise<{ code: number | null; out: string; err: string }>;
  };
  /** Lets other programs on this computer ask, over HTTP at `url`. Each question comes as a `Request`, and `answer` gives a `Response`. Minna refuses
   *  whoever does not send `Authorization: Bearer <key>`, and every page in a browser, before you hear of it. The key is the same each time, and
   *  only for the person to give to a program. A question has at most 10 MB, and an answer takes at most two minutes. Error "taken": the port is. */
  listen(answer: (question: Request) => Response | Promise<Response>, how: { port: number; newKey?: boolean }): Promise<{ url: string; key: string; stop(): void }>;
  /** Files outside the notes folder, by their whole path: "C:/Users/me/list.txt". They have no history and no undo. The notes themselves cannot
   *  be reached this way, only with `minna.notes`. */
  readonly disk: {
    /** At most 100 MB. */
    read(path: string): Promise<Uint8Array<ArrayBuffer>>;
    /** The same as text, in UTF-8. */
    text(path: string): Promise<string>;
    /** Puts it in the place of what was there, all of it or nothing, and makes the folders that are missing. */
    write(path: string, what: string | Uint8Array): Promise<void>;
    /** What is in a folder, in the order people sort. */
    list(path: string): Promise<Listed[]>;
    /** Calls `then` with the paths of what has changed, soon after, for a file or a folder. `deep`: also in the folders below. Gives a function that ends it. */
    watch(path: string, then: (paths: string[]) => void, how?: { deep?: boolean }): Promise<() => void>;
    /** To the system's bin, from where the person can take it back. There is no way to delete for good. */
    bin(path: string): Promise<void>;
    /** Lets the person choose. With `save` a place for a new file, called this unless they say. null: they chose nothing. */
    choose(how?: { folder?: boolean; save?: string }): Promise<string | null>;
  };
  readonly desktop: {
    /** Puts a text on the clipboard. */
    copy(text: string): Promise<void>;
    /** The text on the clipboard, "" when there is none. */
    copied(): Promise<string>;
    /** A message from the system, seen also when Minna is not. True if the person pressed it, and then Minna comes forward. False when it has gone. */
    notify(title: string, text?: string): Promise<boolean>;
    /** Calls `then` when the key is pressed in any program: "Alt Shift N", with two or more of Ctrl, Alt, Shift and Win. Gives a function that lets
     *  go of it. Error "taken" if another program has it. */
    key(key: string, then: () => void): Promise<() => void>;
    /** A small window of its own that shows a page of the plugin's, "window.html". It is hidden until `show`. The page is not in Minna: it has no
     *  `minna`, and talks with the plugin over a `BroadcastChannel`. */
    window(page: string, how?: Shape): Promise<Small>;
    /** Opens an address (https:), or a document, picture, sound or film, with its usual program. A folder, and any other file, is shown in Explorer. */
    open(what: string): Promise<void>;
  };
  readonly web: {
    /** A page from the internet as a view of its own, which lies over Minna's page. Only https and http. Not seen before `place` and `show`. */
    open(url: string, how?: {
      /** What happens, in this view and in those that its page opens. See `View`. An error in it is the plugin's own. */
      on?(what: string, more: any, view: View): void;
      /** Such as "Ctrl t", "Ctrl Shift Tab", "Escape" and "F5": the page never gets these, and `on` is told "key". With Ctrl or Alt, or Escape and F1 to F24. */
      keys?: string[];
    }): Promise<View>;
    /** Puts views where these elements are now, all at once. What is scrolled out of sight there is cut away, and so is, from then on and by
     *  itself, what something else lies over: another sheet, or anything with the attribute `data-over`. It does not follow an element that
     *  moves. `zoom` is how large all in it is, 0.25 to 5. `seen: false`: it has its size there and can be drawn, and is not seen. */
    place(spots: { view: View; el: Element; zoom?: number; seen?: boolean }[]): Promise<void>;
  };
  /** Keys and passwords, in Windows' own store for them and never in the notes folder. Each plugin has its own names. */
  readonly secrets: {
    /** null: there is none. */
    get(name: string): Promise<string | null>;
    /** At most 2,560 bytes. null takes it away. */
    set(name: string, value: string | null): Promise<void>;
  };
}
/**
 * What `on` is told: "title" (text), "icon" (an address for `<img src>`, or null), "address" ({ url, back, forward }: can it go there?),
 * "loading" ({ on, ok }), "new" ({ url, view }: its page has opened another, not seen yet), "closed" and "crashed" (it is over, or `reload()`
 * when `more` is ""), "wheel" (Ctrl and the wheel: { by, x, y }, the place from 0 to 1), "key" (its name), "focus" (has it the keyboard),
 * "tabbed" (Tab went out of it: true forwards), "found" ({ at, count }), "chosen" (are words chosen in it?), "here" ({ url, again }: a page has begun. again: by back, forward or `reload`), "place" ({ url, at }: somebody has scrolled, and `at` is
 * for `place()`: five numbers and no words, or null at the top), "written" (somebody has begun to write in it), "there" (it is at the place that `place` asked for, or as near as it can be), "download" ({ name, how }), "refused" ({ what, which }) and "covered"
 * (something of Minna's lies over the page, so no view is seen: a picture to show meanwhile, or true if there is none. false: it is over).
 */
export interface View {
  readonly id: string;
  /** When it has drawn itself. A picture that was in its place can then go. */
  show(): Promise<void>;
  /** Gives a last picture, or null if it was not seen. What is in it goes on. */
  hide(): Promise<string | null>;
  /** The same, and with little memory. For one that is not needed for a while. */
  rest(): Promise<string | null>;
  /** As an address for `<img src>`. Only while it is seen. */
  picture(): Promise<string>;
  go(url: string): Promise<void>;
  back(): Promise<void>;
  forward(): Promise<void>;
  reload(): Promise<void>;
  stop(): Promise<void>;
  /** Goes to a place that was told as "place", when the page is at the same address, also if it is wider or shorter now. It stays there while the
   *  page comes, until somebody does something in it. After "here". */
  place(at: number[]): Promise<void>;
  /** Words in the page, and again for the next. "" is the end of it. */
  find(words: string, back?: boolean): Promise<void>;
  /** With "webwords": what the page is about, or what is chosen in it, as Markdown: only words, headings, lists, tables and links to the web,
   *  at most 200,000 letters, or "" if there is none, and whether that is all of it (`whole`). And the address and title that the page had just then. Only while it is seen. They are
   *  a stranger's words. */
  read(what?: "page" | "chosen"): Promise<{ text: string; whole: boolean; url: string; title: string }>;
  /** The keyboard to the page, or back to Minna. */
  focus(): Promise<void>;
  leave(): Promise<void>;
  /** Where a link opens that somebody presses. "beside": told as `new`, and Ctrl does the other. "here": the same the other way round, also for
   *  those that the site would open in a new window. Forms, and what a site does with a script, are not touched. Until it is called the browser decides. */
  links(way: "beside" | "here"): Promise<void>;
  /** Logins, cookies and all else that sites have kept, for all of this plugin's views. */
  forget(): Promise<void>;
  /** For good. */
  close(): void;
}
export interface Small {
  /** On the screen where the mouse is, with the keyboard in it. Error "busy" while the system asks the person about a plugin. */
  show(): Promise<void>;
  /** What is in it stays as it was. It also hides when the person closes it, and unless it has `stay` when they go on with something else. */
  hide(): Promise<void>;
  /** Whichever it is not. */
  toggle(): Promise<void>;
  /** For good. */
  close(): void;
}
export interface Ask {
  headers?: HeadersInit;
  signal?: AbortSignal | null;
  /** The longest silence in milliseconds, before the answer and between its pieces: 60,000 unless you say. 0 or Infinity: as long as it takes.
   *  For all of it together: `signal: AbortSignal.timeout(5000)`. */
  timeout?: number;
}
export interface Socket {
  /** The one of `protocols` that was chosen, or "". */
  readonly protocol: string;
  /** `for await (const message of socket.messages)`. It ends when the socket does. Read it, or nothing is heard, not even the end. */
  readonly messages: ReadableStream<string | Uint8Array>;
  /** In the order they are given, also without waiting for each. */
  send(message: string | Uint8Array): Promise<void>;
  /** When all that was given to `send` has gone. 1000, or a number of your own from 3000 to 4999, and at most 123 bytes of reason. If the
   *  other side does not answer in five seconds it is cut off. */
  close(code?: number, reason?: string): void;
  /** 1006: it was cut off, or you stopped reading `messages`. */
  readonly closed: Promise<{ code: number; reason: string }>;
}
export interface How {
  /** Where it works. The notes folder unless you say, and a path that is not whole begins there. */
  folder?: string;
  /** Added to the person's own. null takes one away. */
  env?: Record<string, string | null>;
  /** Stops it. */
  signal?: AbortSignal | null;
  /** In a terminal of so many columns and rows, for a program that wants one: colours, a whole screen, a password. All it shows comes as
   *  `out`, with escape codes, and `write` is what is typed: "\r" is Enter. `file` must be an .exe. Only on Windows yet. */
  size?: [columns: number, rows: number];
}
export interface Program {
  readonly pid: number;
  /** What it writes, as it comes. Read or cancel both: a program waits when a megabyte of either is unread. */
  readonly out: ReadableStream<Uint8Array>;
  readonly err: ReadableStream<Uint8Array>;
  write(text: string | Uint8Array): Promise<void>;
  /** There is no more to write. Many programs answer only then. */
  end(): Promise<void>;
  /** The number it ended with. null: it was stopped. */
  readonly exit: Promise<number | null>;
  /** At once, and all that it has started too. */
  stop(): void;
  /** For one that was started with a `size`. */
  resize(columns: number, rows: number): Promise<void>;
}

const utf8 = new TextEncoder();
const bytesOf = (what: string | Uint8Array) => (typeof what === "string" ? utf8.encode(what) : what);
const pairs = (headers: HeadersInit = {}) => (Symbol.iterator in headers ? [...(headers as Iterable<[string, string]>)] : Object.entries(headers)).map(([k, v]): [string, string] => [k, String(v)]);
const nothing = () => {};
/** Whole milliseconds, 0 for as long as it takes. */
function silence(ms: number) {
  if (!(ms >= 0)) throw new RangeError(`timeout is milliseconds, and not ${ms}`);
  return ms > 2 ** 31 ? 0 : Math.ceil(ms);
}
/** Writes one after the other, in the order they are asked for. */
function inOrder(id: string) {
  let last: Promise<void> = Promise.resolve();
  return (how: string, bytes: Uint8Array) => (last = last.catch(nothing).then(() => core.powerWrite(id, how, bytes)));
}

/** A view lies over all that the page draws, so none is seen while Minna asks something or a menu is open. */
let covers = () => {
  covers = nothing;
  let was: boolean | undefined;
  let last = Promise.resolve();
  const look = () => {
    const on = !!document.querySelector("dialog:modal, [popover=auto]:popover-open");
    if (on) setTimeout(look, 100); // it may go without a word
    if (on !== was) last = last.then(() => core.webCover(on)).catch(console.error);
    was = on;
  };
  document.addEventListener("toggle", look, true);
  look();
};

/** Where views were put, by id, and the last that was told of it. */
const placed = new Map<string, Spot & { el: Element; told: string }>();
type Edges = [left: number, top: number, right: number, bottom: number];
const edges = (r: DOMRect | Rect): Edges => [r.x, r.y, r.x + r.width, r.y + r.height];
const rect = ([x, y, X, Y]: Edges): Rect => ({ x, y, width: Math.max(0, X - x), height: Math.max(0, Y - y) });
const size = (e: Edges) => rect(e).width * rect(e).height;
const both = ([x, y, X, Y]: Edges, [a, b, A, B]: Edges): Edges => [Math.max(x, a), Math.max(y, b), Math.min(X, A), Math.min(Y, B)];
/** What nothing of Minna's lies over. Of what is left on the four sides of something the largest is kept, since a view is one rectangle. */
function open(el: Element, at: Rect): Edges {
  let free = edges(at);
  for (let up = el.parentElement; up; up = up.parentElement) if (getComputedStyle(up).overflow !== "visible") free = both(free, edges(up.getBoundingClientRect()));
  const own = el.closest("[data-leaf]") ?? el;
  // What is inert lies behind something that fills the page.
  for (const e of document.querySelectorAll("[data-over]:not([inert] *), [data-leaf]")) {
    if (e.contains(el) || el.contains(e)) continue;
    const over = edges(e.getBoundingClientRect());
    const [x, y, X, Y] = both(free, over);
    if (x >= X || y >= Y) continue;
    // Of two sheets the one that is met first lies on top.
    if (!e.matches("[data-over]") && !e.contains(document.elementsFromPoint((x + X) / 2, (y + Y) / 2).find((it) => e.contains(it) || own.contains(it)) ?? null)) continue;
    const [left, top, right, bottom] = free;
    free = ([[left, top, over[0], bottom], [over[2], top, right, bottom], [left, top, right, over[1]], [left, over[3], right, bottom]] as Edges[]).reduce((a, b) => (size(b) > size(a) ? b : a));
  }
  return free;
}
/** Tells the core of those that are to be seen in another way than last. */
function uncover() {
  const now = [...placed].flatMap(([id, p]) => {
    const { el, told, ...spot } = p;
    if (spot.cut) return [];
    spot.cut = rect(el.isConnected ? open(el, spot) : [0, 0, 0, 0]);
    return told === (p.told = JSON.stringify(spot)) ? [] : [[id, spot] as [string, Spot]];
  });
  return now.length ? core.webPlace(now) : undefined;
}
let looks: ReturnType<typeof setInterval> | undefined;
function forget(id: string) {
  placed.delete(id);
  if (!placed.size) looks = void clearInterval(looks);
}

export function powers(plugin: string, signal: AbortSignal): Powers {
  // Everything of this run has an id that begins with it, so that it can all be stopped at once.
  const run = crypto.randomUUID();
  let count = 0;
  signal.addEventListener("abort", () => {
    for (const id of placed.keys()) if (id.startsWith(`${run}/`)) forget(id);
    if (count) core.powerStop(run).catch(console.error);
  });

  /** Begins something that `stop` can end at any time, also before it has begun. */
  async function begin<T>(stop: AbortSignal | null | undefined, work: (id: string) => Promise<T>) {
    stop?.throwIfAborted();
    const id = `${run}/${++count}`;
    const end = () => void core.powerStop(id).catch(console.error);
    stop?.addEventListener("abort", end);
    /** It is over: `stop` has nothing to end. */
    const over = () => stop?.removeEventListener("abort", end);
    /** What stopped it says why. */
    const why = (e: unknown) => (stop?.aborted ? stop.reason : signal.aborted ? signal.reason : e);
    try {
      const got = await work(id);
      // It may have been stopped just before the core knew of it.
      if (stop?.aborted || signal.aborted) throw end();
      return { id, got, end, over, why, broken: undefined as unknown };
    } catch (e) {
      over();
      throw why(e);
    }
  }
  type Begun = Omit<Awaited<ReturnType<typeof begin>>, "got">;

  /** The pieces, each fetched when there is room for it. */
  function pieces(begun: Begun, which: string, timeout: number, over: () => void, cancel: () => void) {
    const { id, why } = begun;
    return new ReadableStream<Uint8Array<ArrayBuffer>>(
      {
        async pull(to) {
          try {
            const piece = await core.powerRead(id, which, timeout);
            if (piece.length) return to.enqueue(piece);
            over();
            to.close();
          } catch (e) {
            over();
            const reason = why(e);
            // A program that `stop()` ended has just nothing more to say.
            if (which && reason === e && (e as CoreError).code === "missing") return to.close();
            throw (begun.broken = reason);
          }
        },
        cancel,
      },
      new ByteLengthQueuingStrategy({ highWaterMark: 1 << 20 }),
    );
  }

  /** What an ordinary `Response` cannot have. The browser says only "Failed to fetch" when its body breaks, so `text()` and the others are
   *  given the error itself. */
  function dressed(answer: Response, begun: Begun, own: { status: number; url: string; cookies: string[] }): Response & { cookies: string[] } {
    const all: PropertyDescriptorMap = { clone: { value: () => dressed(Response.prototype.clone.call(answer), begun, own) } };
    for (const [name, value] of Object.entries(own)) all[name] = { value };
    for (const how of ["text", "json", "blob", "arrayBuffer", "bytes", "formData"] as const) {
      const read = Response.prototype[how] as () => Promise<unknown>;
      all[how] = { value: () => read.call(answer).catch((e) => { throw begun.broken ?? e; }) };
    }
    return Object.defineProperties(answer, all) as Response & { cookies: string[] };
  }

  const internet: Powers["internet"] = {
    async fetch(url, { method = "GET", headers, body, signal: stop, timeout: most = 60_000, redirect } = {}) {
      const timeout = silence(most);
      const sent = new Response(body); // knows every kind of body, and what to call it
      const bytes = new Uint8Array(await sent.arrayBuffer());
      const all = pairs(headers);
      const type = sent.headers.get("content-type");
      if (type && !all.some(([name]) => name.toLowerCase() === "content-type")) all.push(["content-type", type]);
      const begun = await begin(stop, (id) => core.http({ plugin, id, url: String(url), method: method.toUpperCase(), headers: all, timeout, follow: redirect !== "manual" }, bytes));
      const { status, text, url: at, headers: got } = begun.got;
      const none = method.toUpperCase() === "HEAD" || [204, 205, 304].includes(status);
      if (none) (begun.over(), begun.end());
      const answer = new Response(none ? null : pieces(begun, "", timeout, begun.over, () => (begun.over(), begun.end())), { status: status > 599 ? 500 : status, statusText: text, headers: got });
      const cookies = got.filter(([name]) => name === "set-cookie").map(([, value]) => value);
      return dressed(answer, begun, { status, url: at, cookies });
    },
    async picture(url, ask) {
      const answer = await internet.fetch(url, ask);
      const type = answer.headers.get("content-type")?.split(";")[0]!.trim().toLowerCase() || "application/octet-stream";
      const not = (code: CoreError["code"], message: string) => Object.assign(new Error(message), { code });
      // Some sites do not say what it is, and then the browser sees it itself.
      const right = answer.ok && (type.startsWith("image/") || type.endsWith("/octet-stream"));
      if (!right) {
        void answer.body?.cancel();
        throw not("outside", answer.ok ? `it is no picture but ${type}` : `the site said ${answer.status}`);
      }
      const parts: Uint8Array<ArrayBuffer>[] = [];
      let size = 0;
      for await (const part of answer.body ?? []) {
        if ((size += part.length) > 10 << 20) throw not("big", "the picture is larger than 10 MB");
        parts.push(part);
      }
      const file = new FileReader();
      const read = new Promise((done) => (file.onload = done));
      file.readAsDataURL(new Blob(parts, { type }));
      await read;
      return file.result as string;
    },
    async socket(url, { protocols = [], headers, signal: stop, timeout: most = 60_000 } = {}) {
      const timeout = silence(most);
      const all = pairs(headers);
      if (protocols.length) all.push(["sec-websocket-protocol", protocols.join(", ")]);
      const begun = await begin(stop, (id) => core.socket({ plugin, id, url: String(url), headers: all, timeout }));
      const { id, over, why } = begun;
      const write = inOrder(id);
      /** Our goodbye, when `close` has been called. */
      let bye: Promise<void> | undefined;
      /** Nobody reads `messages` any more. */
      let left = false;
      let ended!: (how: { code: number; reason: string }) => void;
      const closed = new Promise<{ code: number; reason: string }>((ok) => (ended = ok));
      const messages = new ReadableStream<string | Uint8Array>(
        {
          async pull(to) {
            try {
              const piece = await core.powerRead(id, "", 0);
              if (left) return;
              const rest = piece.subarray(1);
              if (piece[0]) return to.enqueue(piece[0] === 1 ? new TextDecoder("utf-8", { ignoreBOM: true }).decode(rest) : rest);
              const [code, reason] = JSON.parse(new TextDecoder().decode(rest));
              over();
              ended({ code, reason });
              to.close();
            } catch (e) {
              const reason = why(e);
              cut((e as CoreError).message);
              // Nobody answered our goodbye.
              if (bye && reason === e && (e as CoreError).code === "missing") return to.close();
              throw reason;
            }
          },
          // Nobody hears the answer to it, so there is nothing to wait for.
          cancel: () => ((left = true), close(), void bye!.then(() => cut(), nothing)),
        },
        new CountQueuingStrategy({ highWaterMark: 16 }),
      );
      /** At once, whatever the other side does. */
      const cut = (reason = "") => (over(), begun.end(), ended({ code: 1006, reason }));
      function close(code = 1000, reason = "") {
        const why = utf8.encode(reason.toWellFormed());
        if ((code !== 1000 && !(Number.isInteger(code) && code >= 3000 && code <= 4999)) || why.length > 123) throw new RangeError("a socket is closed with 1000 or 3000 to 4999, and at most 123 bytes of reason");
        if (bye) return;
        bye = write("end", utf8.encode(JSON.stringify([code, reason.toWellFormed()])));
        bye.catch(() => cut());
        const late = setTimeout(cut, 5000);
        void closed.then(() => clearTimeout(late));
      }
      return { protocol: begun.got, messages, closed, close, send: (message) => write(typeof message === "string" ? "text" : "bytes", bytesOf(message)) };
    },
  };

  /** Something that only tells. `then` hears it until what this gives is called. Its errors are the plugin's own. */
  async function told<T>(start: (id: string) => Promise<unknown>, then: (what: T) => void) {
    const { id, end } = await begin(null, start);
    hear(id, then);
    return end;
  }
  function hear<T>(id: string, then: (what: T) => void) {
    void (async () => {
      for (;;) {
        const news = JSON.parse(new TextDecoder().decode(await core.powerRead(id, "", 0)));
        if (signal.aborted) return;
        try {
          then(news);
        } catch (e) {
          reportError(e);
        }
      }
    })().catch((e) => e.code === "missing" || console.error(e)); // it was stopped
  }

  function viewOf(id: string, on: (what: string, more: any, view: View) => void): View {
    const act = (what: string) => (arg = "") => core.webAct(id, what, `${arg}`);
    const view = { id, find: (words: string, back?: boolean) => act(back ? "find back" : "find")(words), read: async (what = "page") => {
      const { html, plain, whole, url, title } = (await core.webAct(id, "read", what)) as { html: string; plain: string; whole: boolean; url: string; title: string };
      const words = asText(html, plain);
      return { text: words.text, whole: whole && words.whole, url, title: title.replace(UNSEEN, "") };
    }, close: () => (forget(id), void core.powerStop(id).catch(console.error)) } as Record<string, unknown> as unknown as View;
    for (const what of ["show", "hide", "rest", "picture", "go", "back", "forward", "reload", "stop", "focus", "leave", "links", "place", "forget"]) Object.assign(view, { [what]: act(what) });
    hear<[string, any][]>(id, (all) => {
      for (const [what, more] of all)
        try {
          if (what === "closed") forget(id);
          on(what, what === "new" ? { url: more.url, view: viewOf(more.id, on) } : more, view);
        } catch (e) {
          reportError(e);
        }
    });
    return view;
  }

  /** `after`: how long its silence may be when it has ended, before that is the end of what it says. 0: until all that it started has ended. */
  async function launch(after: number, file: string, args: string[] = [], { folder = "", env = {}, signal: stop, size }: How = {}): Promise<Program> {
    const begun = await begin(stop, (id) => core.program(plugin, id, { file, args, folder, env, size }));
    const { id, end } = begun;
    // It has ended when all three have: what it started may still write.
    const left = new Set(["out", "err", "exit"]);
    const over = (what: string) => void (left.delete(what) && !left.size && (begun.over(), end()));
    const pipe = (which: "out" | "err") =>
      pieces(begun, which, after, () => over(which), () => {
        // Still emptied, since the program would wait for ever. Whoever cancels need not wait for that.
        const empty = async () => {
          while ((await core.powerRead(id, which, after)).length);
        };
        void empty().catch(nothing).then(() => over(which));
      });
    const exit = core.powerWait(id).finally(() => over("exit"));
    const write = inOrder(id);
    return { pid: begun.got, out: pipe("out"), err: pipe("err"), exit, stop: end, write: (text) => write("bytes", bytesOf(text)), end: () => write("end", new Uint8Array(1)), resize: (...to) => write("size", bytesOf(JSON.stringify(to))) };
  }

  /** Its length, a head as JSON, and what comes after it. */
  function framed(head: object, body: Uint8Array) {
    const text = utf8.encode(JSON.stringify(head)), all = new Uint8Array(4 + text.length + body.length);
    new DataView(all.buffer).setUint32(0, text.length, true);
    all.set(text, 4);
    all.set(body, 4 + text.length);
    return all;
  }
  async function listen(answer: (question: Request) => Response | Promise<Response>, { port, newKey = false }: { port: number; newKey?: boolean }) {
    const { id, got: key, end } = await begin(null, (id) => core.listen(plugin, id, port, newKey));
    const url = `http://127.0.0.1:${port}`;
    const one = async (piece: Uint8Array<ArrayBuffer>) => {
      const to = 4 + new DataView(piece.buffer, piece.byteOffset).getUint32(0, true);
      const { number, method, path, headers } = JSON.parse(new TextDecoder().decode(piece.subarray(4, to)));
      let said: Response;
      try {
        said = await answer(new Request(url + path, { method, headers, ...(method !== "GET" && method !== "HEAD" && { body: piece.subarray(to) }) }));
      } catch (e) {
        reportError(e);
        said = new Response("It could not be answered.\n", { status: 500 });
      }
      await core.powerWrite(id, "bytes", framed({ number, status: said.status, headers: [...said.headers] }, new Uint8Array(await said.arrayBuffer())));
    };
    void (async () => {
      for (;;) void one(await core.powerRead(id, "", 0)).catch((e) => e?.code === "missing" || reportError(e));
    })().catch((e) => e.code === "missing" || console.error(e)); // it was stopped
    return { url, key, stop: end };
  }

  return {
    internet,
    web: {
      async open(url, { on = nothing, keys = [] } = {}) {
        covers();
        return viewOf((await begin(null, (id) => core.webOpen(plugin, id, `${url}`, keys))).id, on);
      },
      async place(spots) {
        const unseen = spots.flatMap(({ view: { id }, el, zoom, seen = true }): [string, Spot][] => {
          const at = rect(edges(el.getBoundingClientRect()));
          const cut = seen ? undefined : { ...at, width: 0, height: 0 };
          placed.set(id, { ...at, zoom, cut, el, told: "" });
          return cut ? [[id, { ...at, zoom, cut }]] : [];
        });
        looks ??= setInterval(() => void uncover()?.catch(console.error), 100);
        await Promise.all([uncover(), unseen.length && core.webPlace(unseen)]);
      },
    },
    listen,
    secrets: {
      get: (name) => core.secretGet(plugin, name),
      set: (name, value) => core.secretSet(plugin, name, value),
    },
    desktop: {
      copy: (text) => core.desktopCopy(plugin, text),
      copied: () => core.desktopCopied(plugin),
      notify: (title, text = "") =>
        new Promise((done, no) => {
          const ended = told<string[]>((id) => core.desktopNotify(plugin, id, title, text), ([how]) => (done(how === "pressed"), void ended.then((end) => end())));
          ended.catch(no);
          signal.addEventListener("abort", () => done(false));
        }),
      key: (key, then) => told((id) => core.desktopKey(plugin, id, key), then),
      async window(page, how = {}) {
        const { id, end } = await begin(null, (id) => core.desktopWindow(plugin, id, page, how));
        const turn = (how: string) => () => core.powerWrite(id, how, new Uint8Array(1));
        return { show: turn("show"), hide: turn("hide"), toggle: turn("toggle"), close: end };
      },
      open: (what) => core.desktopOpen(plugin, what),
    },
    disk: {
      read: (path) => core.fileRead(plugin, path),
      text: async (path) => new TextDecoder().decode(await core.fileRead(plugin, path)),
      write: (path, what) => core.fileWrite(plugin, path, bytesOf(what)),
      list: (path) => core.fileList(plugin, path),
      watch: (path, then, { deep = false } = {}) => told((id) => core.fileWatch(plugin, id, path, deep), then),
      bin: (path) => core.fileBin(plugin, path),
      choose: ({ folder, save } = {}) => core.fileChoose(plugin, folder ? "folder" : save === undefined ? "file" : "save", save ?? ""),
    },
    programs: {
      start: (file, args, how) => launch(0, file, args, how),
      async run(file, args, { input, ...how } = {}) {
        const program = await launch(500, file, args, how);
        // It may well end without having read it all.
        if (input !== undefined) program.write(input).catch(nothing);
        program.end().catch(nothing);
        const text = (from: ReadableStream<Uint8Array>) => new Response(from as ReadableStream<Uint8Array<ArrayBuffer>>).text();
        const [code, out, err] = await Promise.all([program.exit, text(program.out), text(program.err)]);
        how.signal?.throwIfAborted();
        return { code, out, err };
      },
    },
  };
}
