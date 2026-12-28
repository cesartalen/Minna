import { core, type CoreError } from "./core.ts";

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
    /** A WebSocket: "wss://..." It is open when the promise resolves. */
    socket(url: string | URL, ask?: Ask & { protocols?: string[] }): Promise<Socket>;
  };
  readonly programs: {
    /** Starts a program, never through a shell: each of `args` reaches it as it is. A program can do anything the person can. */
    start(file: string, args?: string[], how?: How): Promise<Program>;
    /** The same for one that does its work and ends. Gives all it wrote, as text. */
    run(file: string, args?: string[], how?: How & { input?: string | Uint8Array }): Promise<{ code: number | null; out: string; err: string }>;
  };
}
export interface Ask {
  headers?: HeadersInit;
  signal?: AbortSignal | null;
  /** The longest silence in milliseconds, before the answer and between its pieces: 60,000 unless you say. 0: as long as it takes.
   *  For all of it together: `signal: AbortSignal.timeout(5000)`. */
  timeout?: number;
}
export interface Socket {
  /** The one of `protocols` that was chosen, or "". */
  readonly protocol: string;
  /** `for await (const message of socket.messages)`. It ends when the socket does. Read it, or nothing is heard, not even the end. */
  readonly messages: ReadableStream<string | Uint8Array>;
  send(message: string | Uint8Array): Promise<void>;
  close(code?: number, reason?: string): void;
  /** 1006: it was cut off. */
  readonly closed: Promise<{ code: number; reason: string }>;
}
export interface How {
  /** Where it works. The notes folder unless you say, and a path that is not whole begins there. */
  folder?: string;
  /** Added to the person's own. null takes one away. */
  env?: Record<string, string | null>;
  /** Stops it. */
  signal?: AbortSignal | null;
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
}

const utf8 = new TextEncoder();
const bytesOf = (what: string | Uint8Array) => (typeof what === "string" ? utf8.encode(what) : what);
const pairs = (headers: HeadersInit = {}) => (Symbol.iterator in headers ? [...(headers as Iterable<[string, string]>)] : Object.entries(headers)).map(([k, v]): [string, string] => [k, String(v)]);

export function powers(plugin: string, signal: AbortSignal): Powers {
  // Everything of this run has an id that begins with it, so that it can all be stopped at once.
  const run = crypto.randomUUID();
  let count = 0;
  signal.addEventListener("abort", () => void (count && core.powerStop(run).catch(console.error)));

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
      return { id, got, end, over, why };
    } catch (e) {
      over();
      throw why(e);
    }
  }
  type Begun = Omit<Awaited<ReturnType<typeof begin>>, "got">;

  /** The pieces, each fetched when there is room for it. */
  const pieces = ({ id, why }: Begun, which: string, timeout: number, over: () => void, cancel: () => void) =>
    new ReadableStream<Uint8Array<ArrayBuffer>>(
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
            throw reason;
          }
        },
        cancel,
      },
      new ByteLengthQueuingStrategy({ highWaterMark: 1 << 20 }),
    );

  const internet: Powers["internet"] = {
    async fetch(url, { method = "GET", headers, body, signal: stop, timeout = 60_000, redirect } = {}) {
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
      return Object.defineProperties(answer, { status: { value: status }, url: { value: at }, cookies: { value: cookies } }) as Response & { cookies: string[] };
    },
    async socket(url, { protocols = [], headers, signal: stop, timeout = 60_000 } = {}) {
      const all = pairs(headers);
      if (protocols.length) all.push(["sec-websocket-protocol", protocols.join(", ")]);
      const begun = await begin(stop, (id) => core.socket({ plugin, id, url: String(url), headers: all, timeout }));
      const { id, over, why } = begun;
      let ended!: (how: { code: number; reason: string }) => void;
      const closed = new Promise<{ code: number; reason: string }>((ok) => (ended = ok));
      const messages = new ReadableStream<string | Uint8Array>(
        {
          async pull(to) {
            try {
              const piece = await core.powerRead(id, "", 0);
              const rest = piece.subarray(1);
              if (piece[0]) return to.enqueue(piece[0] === 1 ? new TextDecoder("utf-8", { ignoreBOM: true }).decode(rest) : rest);
              const [code, reason] = JSON.parse(new TextDecoder().decode(rest));
              over();
              ended({ code, reason });
              to.close();
            } catch (e) {
              over();
              ended({ code: 1006, reason: (e as CoreError).message });
              throw why(e);
            }
          },
          cancel: () => close(),
        },
        new CountQueuingStrategy({ highWaterMark: 16 }),
      );
      const close = (code = 1000, reason = "") => void core.powerWrite(id, "end", utf8.encode(JSON.stringify([code, reason]))).catch(begun.end);
      return { protocol: begun.got, messages, closed, close, send: (message) => core.powerWrite(id, typeof message === "string" ? "text" : "bytes", bytesOf(message)) };
    },
  };

  const start: Powers["programs"]["start"] = async (file, args = [], { folder = "", env = {}, signal: stop } = {}) => {
    const begun = await begin(stop, (id) => core.program(plugin, id, { file, args, folder, env }));
    const { id, end } = begun;
    // It has ended when all three have: what it started may still write.
    let left = 3;
    const over = () => void (--left || (begun.over(), end()));
    const pipe = (which: "out" | "err") =>
      pieces(begun, which, 0, over, async () => {
        // Still emptied, since the program would wait for ever.
        try {
          while ((await core.powerRead(id, which, 0)).length);
        } catch {}
        over();
      });
    const exit = core.powerWait(id).finally(over);
    // One after the other, in the order they were written.
    let last: Promise<void> = Promise.resolve();
    const write = (how: string, bytes: Uint8Array) => (last = last.catch(() => {}).then(() => core.powerWrite(id, how, bytes)));
    return { pid: begun.got, out: pipe("out"), err: pipe("err"), exit, stop: end, write: (text) => write("bytes", bytesOf(text)), end: () => write("end", new Uint8Array(1)) };
  };

  return {
    internet,
    programs: {
      start,
      async run(file, args, { input, ...how } = {}) {
        const program = await start(file, args, how);
        // It may well end without having read it all.
        if (input !== undefined) program.write(input).catch(() => {});
        program.end().catch(() => {});
        const text = (from: ReadableStream<Uint8Array>) => new Response(from as ReadableStream<Uint8Array<ArrayBuffer>>).text();
        const [code, out, err] = await Promise.all([program.exit, text(program.out), text(program.err)]);
        how.signal?.throwIfAborted();
        return { code, out, err };
      },
    },
  };
}
