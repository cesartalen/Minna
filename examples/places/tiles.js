// Fetches the pictures that a map is made of, as those who give them away ask for: only what is looked at, two at a time, each kept for as
// long as the server says (a week if it does not say) and then asked about rather than fetched again, and with a name on who asks.

const WEEK = 7 * 864e5, KEPT = 3000, MOST = 5 << 20, SLOW = 30_000;

/** Until when an answer may be used without asking again. 0: not to be kept. */
export function until(headers, now = Date.now()) {
  const says = (headers.get("cache-control") ?? "").toLowerCase();
  if (/no-store/.test(says)) return 0;
  if (/no-cache/.test(says)) return now;
  const age = /max-age=(\d+)/.exec(says)?.[1];
  if (age) return now + (age - (+headers.get("age") || 0)) * 1000;
  const expires = headers.get("expires");
  return expires ? Date.parse(expires) || now : now + WEEK;
}

const picture = (blob) => new Promise((done, no) => {
  const reader = new FileReader();
  reader.onload = () => done(reader.result);
  reader.onerror = () => no(reader.error);
  reader.readAsDataURL(blob);
});

/** `told` is called when the server begins or stops to answer. */
export function tiles(fetch, { name }, told) {
  const seen = new Map(); // address -> { src, until }, the last ones
  const waits = new Map(); // address -> { done, promise }
  const disk = caches.open("places-tiles").catch(() => null); // the browser's own store, on this computer
  let busy = 0, puts = 0, stopped = false, timer, pause = 0;
  const it = { trouble: "" };

  function trouble(what, seconds) {
    pause = Math.min(600, seconds || pause * 2 || 15);
    clearTimeout(timer);
    timer = setTimeout(it.again, pause * 1000);
    if (it.trouble !== what) told((it.trouble = what));
  }
  async function one(url) {
    const store = await disk, had = await store?.match(url);
    const old = had && { src: await picture(await had.blob()), until: +had.headers.get("x-until") };
    if (old?.until > Date.now()) return old;
    if (it.trouble) return old ?? { later: true };
    const headers = { "User-Agent": name, Accept: "image/*" };
    if (had?.headers.get("etag")) headers["If-None-Match"] = had.headers.get("etag");
    if (had?.headers.get("last-modified")) headers["If-Modified-Since"] = had.headers.get("last-modified");
    let answer, body;
    try {
      // Silence, and one that sends a little at a time for ever.
      answer = await fetch(url, { headers, timeout: 15_000, signal: AbortSignal.timeout(SLOW) });
      if (answer.ok && answer.status !== 204) {
        const parts = [];
        let size = 0;
        for await (const part of answer.body) {
          parts.push(part);
          if ((size += part.length) > MOST) break; // which ends the request
        }
        if (size && size <= MOST) body = new Blob(parts, { type: answer.headers.get("content-type")?.split(";")[0].trim() });
      } else void answer.body?.cancel().catch(() => {});
    } catch (error) {
      if (!stopped) trouble(error.code === "power" ? "It may not use the internet." : error.code === "name" ? "The address of the map is wrong." : error.code === "late" || error.name === "TimeoutError" ? "The map's server is too slow to answer." : "The map cannot be reached. Is there internet?");
      return old ?? { later: true };
    }
    const { status } = answer;
    const good = status === 304 ? had && (await store.match(url)) : body && /^image\//.test(body.type) && body;
    if (good) {
      pause = 0;
      const kept = until(answer.headers), blob = status === 304 ? await good.blob() : good;
      const src = status === 304 ? old.src : await picture(blob);
      if (kept && store) {
        const from = status === 304 ? had.headers : answer.headers;
        const about = { "x-until": String(kept), "content-type": blob.type };
        for (const key of ["etag", "last-modified"]) if (answer.headers.get(key) ?? from.get(key)) about[key] = answer.headers.get(key) ?? from.get(key);
        await store.put(url, new Response(blob, { headers: about })).catch(() => {}); // a full disk: it is fetched again another time
        if (++puts % 100 === 1) for (const old of (await store.keys()).slice(0, -KEPT)) await store.delete(old);
      }
      return { src, until: kept };
    }
    if (status === 404 || status === 410 || status === 204) return { src: "", until: Date.now() + 36e5 }; // there is no such picture, as at sea
    trouble(answer.ok ? "What comes from that address is no map." : `The map's server said no (${status}).`, +answer.headers.get("retry-after"));
    return old ?? { later: true };
  }
  async function work() {
    if (busy >= 2 || !waits.size || stopped) return;
    const [url, wait] = [...waits].findLast(([, wait]) => !wait.began) ?? []; // the last asked for is what is looked at now
    if (!url) return;
    busy++;
    wait.began = true;
    const got = await one(url).catch(() => ({ later: true }));
    busy--;
    waits.delete(url);
    if (!got.later) {
      seen.set(url, got);
      if (seen.size > 300) seen.delete(seen.keys().next().value);
    }
    wait.done(got.later ? null : got.src);
    void work();
  }
  return Object.assign(it, {
    /** The picture for `<img src>`, "" if there is none there, null if it cannot be had now. */
    get(url) {
      const had = seen.get(url);
      if (had && (had.until > Date.now() || it.trouble)) return seen.delete(url), seen.set(url, had), Promise.resolve(had.src);
      let wait = waits.get(url);
      if (!wait) {
        wait = {};
        wait.promise = new Promise((done) => (wait.done = done));
        waits.set(url, wait);
        void work();
        void work();
      }
      return wait.promise;
    },
    /** It is out of sight again, so it need not be fetched if that has not begun. */
    leave(url) {
      const wait = waits.get(url);
      if (wait && !wait.began) (waits.delete(url), wait.done(null));
    },
    again() {
      clearTimeout(timer);
      if (it.trouble && !stopped) told((it.trouble = ""));
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  });
}
