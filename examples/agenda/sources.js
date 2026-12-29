// Fetches the calendars, and keeps the last that was known on this computer. An address can be a secret, so none is ever put in an error,
// in the console or in what is shown: a calendar is called by its own name, or "Calendar 2".
import { read } from "./ics.js";
import { known } from "./zones.js";

const MOST = 30 << 20, MINUTE = 60_000, LONGEST = 2 * MINUTE;
const zoneNow = () => new Intl.DateTimeFormat().resolvedOptions().timeZone;
const store = () => caches.open("agenda").catch(() => null); // the browser's own, outside the notes folder

/** Where one is kept: not under its address either. */
async function placeOf(address) {
  const sum = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(address));
  return `https://agenda.invalid/${[...new Uint8Array(sum)].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
}
const SAYS = { power: "it may not use the internet", name: "its address is wrong", late: "it did not answer in time", big: "it is too large" };

/** One calendar. `told()` is called when something about it has changed. `every()`: how many minutes it is good for. */
export function source(fetch, address, number, every, told) {
  const web = address.trim().replace(/^webcals?:\/\//i, "https://");
  const it = { calendar: null, at: 0, trouble: "", get name() { return it.calendar?.name || `Calendar ${number}`; }, again: () => next(0), look, stop };
  const ended = new AbortController();
  let timer, tries = 0, busy = false, zone;

  function next(minutes) {
    clearTimeout(timer);
    if (!ended.signal.aborted) timer = setTimeout(load, minutes * MINUTE);
  }
  /** As whoever reads sees it where the computer is now. */
  async function seen(bytes) {
    const now = zoneNow(), calendar = await read(bytes, known(now) ?? known());
    return { calendar, now };
  }
  /** The computer may have come to another time zone. Then what is kept is read anew. */
  async function look() {
    if (busy || !it.calendar || zone === zoneNow()) return;
    busy = true;
    try {
      const had = await (await store())?.match(await placeOf(address));
      const { calendar, now } = await seen(new Uint8Array(await had.arrayBuffer()));
      if (ended.signal.aborted) return;
      [it.calendar, zone] = [calendar, now];
      told();
    } catch {
      [it.calendar, zone] = [null, undefined]; // not kept, so it is fetched as new
      next(0);
    } finally {
      busy = false;
    }
  }
  async function begin() {
    if (!/^https?:\/\/[^\s/]+/i.test(web)) return void ((it.trouble = "its address does not begin with https:// or webcal://"), told());
    const kept = await store(), had = await kept?.match(await placeOf(address)).catch(() => undefined);
    if (had) {
      try {
        const { calendar, now } = await seen(new Uint8Array(await had.arrayBuffer()));
        if (ended.signal.aborted) return;
        zone = now;
        Object.assign(it, { calendar, at: +had.headers.get("x-at") });
        told();
      } catch { /* what was kept is of no use, so it is fetched as new */ }
    }
    next(it.calendar ? Math.max(0, every() - (Date.now() - it.at) / MINUTE) : 0);
  }
  async function load() {
    if (ended.signal.aborted) return;
    if (busy) return next(0.1);
    busy = true;
    try {
      await fetched();
      [it.trouble, tries] = ["", 0];
    } catch (error) {
      if (ended.signal.aborted) return;
      it.trouble = error.own ?? SAYS[error.name === "TimeoutError" ? "late" : error.code] ?? "it cannot be reached";
      tries++;
    } finally {
      busy = false;
    }
    next(it.trouble ? Math.min(every(), 2 ** tries) : every());
    told();
  }
  const no = (own) => Object.assign(new Error("agenda"), { own });
  async function fetched() {
    const kept = await store(), place = await placeOf(address), had = it.calendar && (await kept?.match(place));
    const headers = { Accept: "text/calendar, */*;q=0.5", "User-Agent": "notes-agenda/1" };
    for (const [ask, key] of [["If-None-Match", "etag"], ["If-Modified-Since", "last-modified"]]) if (had?.headers.get(key)) headers[ask] = had.headers.get(key);
    const answer = await fetch(web, { headers, timeout: 30_000, signal: AbortSignal.any([ended.signal, AbortSignal.timeout(LONGEST)]) });
    const keep = (bytes, from) => {
      const about = { "x-at": String((it.at = Date.now())) };
      for (const key of ["etag", "last-modified"]) if (from.get(key)) about[key] = from.get(key);
      return kept?.put(place, new Response(bytes, { headers: about })).catch(() => {}); // a full disk: then it is only known until Minna closes
    };
    if (answer.status === 304 && had) return keep(await had.arrayBuffer(), had.headers);
    if (!answer.ok) {
      void answer.body?.cancel().catch(() => {});
      throw no({ 401: "it wants a password", 403: "it is closed to us", 404: "there is nothing at its address any more", 410: "there is nothing at its address any more" }[answer.status] ?? `its server said no (${answer.status})`);
    }
    const parts = [];
    let size = 0;
    for await (const part of answer.body) {
      parts.push(part);
      if ((size += part.length) > MOST) throw no(SAYS.big);
    }
    const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
    const { calendar, now } = await seen(bytes).catch(() => { throw no("what its address leads to is no calendar"); });
    // Cut off in the middle: what is known already is better.
    if (calendar.cut && it.calendar && !it.calendar.cut) throw no("only a part of it came");
    if (ended.signal.aborted) return;
    [it.calendar, zone] = [calendar, now];
    await keep(bytes, calendar.cut ? new Headers() : answer.headers);
  }
  function stop() {
    ended.abort();
    clearTimeout(timer);
  }
  void begin().catch(() => next(0));
  return it;
}

/** Takes away what is kept of calendars that are not among these any more. */
export async function tidy(addresses) {
  const kept = await store(), places = await Promise.all(addresses.map(placeOf));
  for (const { url } of (await kept?.keys()) ?? []) if (!places.includes(url)) await kept.delete(url);
}
