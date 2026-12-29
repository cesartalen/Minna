// Reads a calendar in the format iCalendar (RFC 5545), and tells what is in it between two days. What it does not follow it says at the
// event it is about, or counts, rather than show something wrong.
import { rule, times } from "./rules.js";
import { DAY, UTC, known, told, utcOf } from "./zones.js";

const MOST = 3000; // times that one event may come between the two days
const LINE = /^([\w-]+)((?:;[\w-]+=(?:"[^"]*"|[^":;]*)(?:,?"[^"]*")*)*):([^]*)$/;
/** Lets the window move on when the work has taken a while. */
function rests() {
  let last = Date.now();
  return async () => {
    if (Date.now() - last < 12) return;
    await new Promise((go) => setTimeout(go));
    last = Date.now();
  };
}

export const dayText = (wall) => new Date(wall).toISOString().slice(0, 10);
export const wallOf = (day) => Date.parse(day);

/** Long lines go on after a line break and a space, which may lie in the middle of a letter. So before it is made text. */
function unfold(bytes) {
  const out = new Uint8Array(bytes.length);
  let size = 0;
  for (let i = 0; i < bytes.length; i++) {
    const end = bytes[i] === 13 && bytes[i + 1] === 10 ? i + 1 : i;
    if (bytes[end] === 10 && (bytes[end + 1] === 32 || bytes[end + 1] === 9)) i = end + 1;
    else out[size++] = bytes[i];
  }
  return new TextDecoder().decode(out.subarray(0, size));
}
const plain = (value = "") => value.replace(/\\([nN\\,;:"])/g, (_, sign) => (/n/i.test(sign) ? "\n" : sign)).trim();

/** `here`: the zone of whoever reads, for what has none. */
export async function read(bytes, here = known()) {
  const rest = rests(), lines = unfold(bytes).split(/\r\n|\n|\r/);
  const found = [], described = new Map();
  let name = "", broken = 0, begun = false, open = [];
  for (let i = 0; i < lines.length; i++) {
    if (i % 200 === 199) await rest();
    const line = lines[i];
    if (!line.trim()) continue;
    const [, word, more, value] = LINE.exec(line) ?? [];
    const what = word?.toUpperCase(), top = open.at(-1);
    if (what === "BEGIN") {
      const kind = value.trim().toUpperCase();
      if (kind === "VCALENDAR") [begun, open] = [true, []];
      // One that begins inside another: the other has lost its end.
      if (kind === "VEVENT" && open.some((it) => it.kind === "VEVENT")) (broken++, (open = open.slice(0, 1)));
      const it = { kind, props: {}, kids: [] };
      open.at(-1)?.kids.push(it);
      open.push(it);
    } else if (what === "END") {
      const kind = value.trim().toUpperCase(), at = open.findLastIndex((it) => it.kind === kind);
      if (at < 0) continue;
      const it = open[at];
      open.length = at;
      if (kind === "VEVENT") found.push(it.props);
      if (kind === "VTIMEZONE") described.set(it.props.TZID?.[0].value, it.kids);
    } else if (!top) continue;
    else if (!what) {
      if (top.kind === "VEVENT") top.props.odd = true;
    } else if (top.kind === "VCALENDAR") {
      if (what === "X-WR-CALNAME" || what === "NAME") name ||= plain(value);
    } else if (top.kind === "VEVENT" || top.kind === "VTIMEZONE" || top.kind === "STANDARD" || top.kind === "DAYLIGHT") {
      const params = {};
      for (const [, key, text] of (more ?? "").matchAll(/;([\w-]+)=((?:"[^"]*"|[^";])*)/g)) params[key.toUpperCase()] = text.replaceAll('"', "");
      (top.props[what] ??= []).push({ value, params });
    }
  }
  if (!begun) throw new Error("no calendar");
  const cut = open.length > 0; // it ended in the middle
  if (open.some((it) => it.kind === "VEVENT")) broken++;

  const zones = new Map();
  /** A zone by the name it has in the file, or null. */
  function zone(id) {
    if (!zones.has(id)) {
      // Some write "/a program/Europe/Stockholm".
      const parts = id.split("/").filter(Boolean);
      const world = [id, parts.slice(-3).join("/"), parts.slice(-2).join("/")].filter((it, i) => it.includes("/") && (!i || id.startsWith("/")));
      let it = world.map(known).find(Boolean);
      try {
        it ??= described.has(id) ? describe(described.get(id)) : known(id);
      } catch { /* it is wrong, and counts as not known */ }
      zones.set(id, it ?? null);
    }
    return zones.get(id);
  }
  /** What one date or time says: { wall, date, zone }, where `date` is true for a whole day. */
  function time(text, params = {}, unsure) {
    const [, y, m, d, h, min, s, z] = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)?(Z)?)?$/.exec(text.trim().toUpperCase()) ?? [];
    const wall = Date.UTC(+y, m - 1, +d, +(h ?? 0), +(min ?? 0), Math.min(59, +(s ?? 0)));
    if (!(+y > 99) || dayText(wall) !== `${y}-${m}-${d}` || h > 23 || min > 59) throw new Error("no time");
    if (!h) return { wall, date: true, zone: UTC };
    if (z) return { wall, date: false, zone: UTC };
    const own = params.TZID && zone(params.TZID);
    if (params.TZID && !own) unsure?.add(`Its time zone, “${params.TZID.slice(0, 60)}”, is not known here, so the hour may be wrong.`);
    return { wall, date: false, zone: own || here, floats: !own };
  }
  const list = (props = [], unsure) => props.flatMap(({ value, params }) => value.split(",").filter(Boolean).map((one) => time(one.split("/")[0], params, unsure)));

  function describe(kids) {
    const offset = (text) => {
      const [, sign, h, m, s] = /^([+-])(\d\d)(\d\d)(\d\d)?$/.exec(text.trim());
      return (sign === "-" ? -1 : 1) * ((+h * 60 + +m) * 60 + +(s ?? 0)) * 1000;
    };
    return told(kids.filter((it) => it.props.DTSTART).flatMap(({ props }) => {
      const [before, after] = [offset(props.TZOFFSETFROM[0].value), offset(props.TZOFFSETTO[0].value)];
      const walls = [time(props.DTSTART[0].value).wall, ...list(props.RDATE).map((it) => it.wall)];
      for (const { value } of props.RRULE ?? []) {
        const r = rule(value, time);
        walls.push(...times(r, walls[0], walls[0], Date.UTC(2100, 0), (wall) => r.until && (r.until.zone === UTC && !r.until.date ? wall - before : wall) > r.until.wall + (r.until.date ? DAY - 1 : 0)));
      }
      return [...new Set(walls)].map((wall) => [wall - before, before, after]);
    }));
  }

  function event(props) {
    const unsure = new Set(), one = (name) => props[name]?.[0];
    if (!one("DTSTART")) throw new Error("no beginning");
    const start = time(one("DTSTART").value, one("DTSTART").params, unsure);
    const it = {
      uid: one("UID")?.value.trim(), version: +one("SEQUENCE")?.value || 0, stamp: one("DTSTAMP")?.value ?? "",
      title: plain(one("SUMMARY")?.value).replace(/\s+/g, " ").slice(0, 500) || "Without a title", place: plain(one("LOCATION")?.value).slice(0, 500), text: plain(one("DESCRIPTION")?.value).slice(0, 20_000),
      link: /^https?:\/\/\S+$/i.test(one("URL")?.value.trim()) ? one("URL").value.trim() : "", cancelled: one("STATUS")?.value.trim().toUpperCase() === "CANCELLED",
      ...start, rules: [], more: [], unsure,
    };
    // How long: whole days, or so much time. A time that is told by its end is just as long each time, also when the clocks are changed.
    [it.days, it.rest] = [start.date ? 1 : 0, 0];
    const end = one("DTEND"), [, minus, w, d, h, m, s] = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(one("DURATION")?.value.trim().toUpperCase()) ?? [];
    if (end) {
      const to = time(end.value, end.params, unsure);
      if (start.date) it.days = Math.max(1, Math.round((to.wall - start.wall) / DAY));
      else it.rest = Math.max(0, utcOf(to.date ? start.zone : to.zone, to.wall) - utcOf(start.zone, start.wall));
    } else if ((w ?? d ?? h ?? m ?? s) !== undefined && minus !== "-") {
      it.days = +(w ?? 0) * 7 + +(d ?? 0);
      it.rest = ((+(h ?? 0) * 60 + +(m ?? 0)) * 60 + +(s ?? 0)) * 1000;
      if (start.date) [it.days, it.rest] = [Math.max(1, it.days), 0];
    }
    const key = (t) => (t.date ? `d${t.wall / DAY}` : utcOf(t.zone, t.wall));
    const again = one("RECURRENCE-ID");
    if (again) {
      it.instead = key(time(again.value, again.params, unsure));
      it.onwards = again.params.RANGE?.toUpperCase() === "THISANDFUTURE";
    } else {
      for (const { value } of props.RRULE ?? []) {
        try {
          it.rules.push(rule(value, (text) => time(text)));
        } catch {
          unsure.add("It comes again by a rule that is not followed here, so only the first time is shown.");
        }
      }
      if (props.EXRULE) unsure.add("Some of its times are taken away by a rule that is not followed here.");
      it.more = list(props.RDATE, unsure);
      it.without = new Set(list(props.EXDATE, unsure).map(key));
    }
    if (props.odd) unsure.add("Some lines about it could not be read.");
    return it;
  }

  const events = [], places = new Map();
  for (let i = 0; i < found.length; i++) {
    if (i % 50 === 49) await rest();
    try {
      const it = event(found[i]);
      // The same one in an older version.
      const same = it.uid && `${it.instead ?? ""} ${it.uid}`, had = places.get(same);
      if (had !== undefined) {
        const old = events[had], newer = it.version - old.version || (it.stamp > old.stamp ? 1 : it.stamp < old.stamp ? -1 : 0);
        if (newer > 0) events[had] = it;
        if (newer || (it.wall === old.wall && it.title === old.title)) continue;
      } else if (same) places.set(same, events.length);
      events.push(it);
    } catch {
      broken++;
    }
  }
  // What takes the place of one time is an event of its own, and that time of the first one goes away.
  const instead = new Map();
  for (const it of events) if (it.instead !== undefined && it.uid) instead.set(it.uid, [...(instead.get(it.uid) ?? []), it]);
  for (const it of events) {
    const some = it.instead === undefined && instead.get(it.uid);
    if (!some) continue;
    it.taken = new Set(some.map((one) => one.instead));
    const from = Math.min(...some.filter((one) => one.onwards).map((one) => (typeof one.instead === "number" ? one.instead : one.instead.slice(1) * DAY)));
    if (Number.isFinite(from)) it.onwards = from;
  }
  return { name: name.slice(0, 100), events, broken, cut, unsure: events.filter((it) => it.unsure.size || it.onwards !== undefined && it.instead === undefined).length, here };
}

/** One time of an event, as whoever reads sees it: `from` and `to` are their walls, `first` and `last` its days. */
function seen(it, wall, here) {
  const { title, place, text, link, cancelled, date } = it, unsure = [...it.unsure];
  let [from, to] = [wall, wall + it.days * DAY];
  if (!date) {
    const start = utcOf(it.zone, wall), end = (it.days ? utcOf(it.zone, to) : start) + it.rest;
    if (it.onwards !== undefined && it.instead === undefined && start > it.onwards) unsure.push("It was changed from a certain time on, in a way that is not followed here. This is how it was before.");
    [from, to] = [start + here.off(start), end + here.off(end)];
    if (to < from) to = from; // the clocks were put back in the middle of it
  } else if (it.onwards !== undefined && it.instead === undefined && wall > it.onwards) unsure.push("It was changed from a certain time on, in a way that is not followed here. This is how it was before.");
  return { title, place, text, link, cancelled, whole: date, from, to, first: dayText(from), last: dayText(Math.max(from, to - 1)), unsure };
}

/** What there is from one day to another, both with it ("2026-12-29"), in order: whole days first. */
export function between({ events, here }, first, last) {
  const out = [], [from, to] = [wallOf(first), wallOf(last) + DAY];
  for (const it of events) {
    const long = it.days * DAY + it.rest + 2 * DAY; // zones are at most a day apart
    const again = it.rules.length || it.more.length;
    if (it.wall > to + 2 * DAY && !it.more.length) continue;
    if (!again && it.wall < from - long) continue;
    const walls = new Set([it.wall]);
    for (const { wall, zone, date } of it.more) walls.add(date || zone === it.zone ? wall : ((utc) => utc + it.zone.off(utc))(utcOf(zone, wall)));
    for (const r of it.rules) {
      const { until } = r;
      const over = (wall) => until && (until.date ? Math.floor(wall / DAY) * DAY : until.zone === UTC && !it.date ? utcOf(it.zone, wall) : wall) > until.wall;
      let many = 0;
      for (const wall of times(r, it.wall, from - long, to + 2 * DAY, over)) {
        if (wall < from - long) continue;
        walls.add(wall);
        if (++many > MOST) break;
      }
    }
    for (const wall of walls) {
      if (wall < from - long || wall > to + 2 * DAY) continue;
      if (it.without || it.taken) {
        const keys = [`d${Math.floor(wall / DAY)}`, ...(it.date ? [] : [utcOf(it.zone, wall)])];
        if (keys.some((key) => it.without?.has(key) || it.taken?.has(key))) continue;
      }
      const one = seen(it, wall, here);
      if (one.last >= first && one.first <= last) out.push(one);
    }
  }
  return out.sort((a, b) => b.whole - a.whole || a.from - b.from || a.to - b.to || (a.title < b.title ? -1 : 1));
}
