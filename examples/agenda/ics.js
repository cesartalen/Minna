// Reads a calendar in the format iCalendar (RFC 5545), and tells what is in it between two days. What it does not follow it says at the
// event it is about, or counts, rather than show something wrong.
import { rule, times } from "./rules.js";
import { DAY, UTC, known, told, utcOf } from "./zones.js";

// The most that is done for a file, so that none can hold Minna up. Days and times that are looked at, or dates that are listed: for one event
// while reading, for all of them, and each time that something is shown.
const EACH = 100_000, FILE = 5_000_000, SHOWN = 1_000_000;
const DATES = 20_000, ALL_DATES = 200_000;
const TIMES = 10_000, ALL_TIMES = 10_000; // that one event, and all of them, may come between the two days
const LAST = Date.UTC(9999, 11, 31, 23, 59);
/** Those that are the same everywhere. Others mean several zones, and the browser would only guess: BST is Bangladesh to it. */
const SHORT = /^([CEMW]ET|EST|MST|HST|EST5EDT|CST6CDT|MST7MDT|PST8PDT)$/i;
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
/** As Markdown that says just this, and does nothing. */
export const literal = (text) => text.replace(/[\\`*_[\]<>#~|^$=]/g, "\\$&").replace(/^(\s*)([-+])/gm, "$1\\$2").replace(/^(\s*\d+)([.)])/gm, "$1\\$2").replace(/^[ \t]+/gm, "");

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
        if (!it && described.has(id)) it = describe(described.get(id));
      } catch { /* it is wrong, and counts as not described */ }
      if (!it && (id.length > 3 || /^(UTC|GMT)$/i.test(id) || SHORT.test(id))) {
        it = known(id);
        if (it && !id.includes("/") && !/^(UTC|GMT)$/i.test(id)) it.guess = true;
      }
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
    else if (own?.guess) unsure?.add(`Its time zone is only called “${params.TZID.slice(0, 60)}”, so the hour may be wrong.`);
    return { wall, date: false, zone: own || here, floats: !own };
  }
  let dates = ALL_DATES;
  /** Calls `then` with each of the times in a list, and with the end of those that have one of their own. */
  async function each(props = [], unsure, then) {
    let many = 0;
    for (const { value, params } of props) {
      for (let at = 0, end; at <= value.length; at = end + 1) {
        end = value.indexOf(",", at);
        if (end < 0) end = value.length;
        const [one, until] = value.slice(at, Math.min(end, at + 100)).split("/");
        if (!one) continue;
        if (++many > DATES || --dates < 0) return void unsure.add("So many single dates are listed for it that not all of them are followed here.");
        if (many % 100 === 0) await rest();
        then(time(one, params, unsure), until, params);
      }
    }
  }
  /** How long something is: { wide, rest }, of which the first is told by the clock on the wall and the second is so much time. */
  function length(start, end, params, unsure) {
    const [, minus, w, d, h, m, s] = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(end.trim().toUpperCase()) ?? [];
    let wide = (+(w ?? 0) * 7 + +(d ?? 0)) * DAY, rest = ((+(h ?? 0) * 60 + +(m ?? 0)) * 60 + +(s ?? 0)) * 1000;
    if ((w ?? d ?? h ?? m ?? s) === undefined) {
      const to = time(end, params, unsure);
      if (start.date || to.date || to.zone === start.zone) [wide, rest] = [to.wall - start.wall, 0];
      else [wide, rest] = [0, utcOf(to.zone, to.wall) - utcOf(start.zone, start.wall)];
    } else if (minus === "-") [wide, rest] = [0, 0];
    if (!(wide + rest < LAST)) throw new Error("too long");
    if (start.date) return { wide: Math.max(1, Math.round(wide / DAY)) * DAY, rest: 0 };
    return { wide: Math.max(0, wide), rest: Math.max(0, rest) };
  }
  /** Which one is meant, among those of an event: the day for whole days, however it is written, or else the moment. */
  function key(t, whole) {
    if (t.date) return `d${t.wall / DAY}`;
    if (!whole) return utcOf(t.zone, t.wall);
    const utc = utcOf(t.zone, t.wall);
    return `d${Math.floor((t.wall % DAY && t.zone === UTC ? utc + here.off(utc) : t.wall) / DAY)}`;
  }

  function describe(kids) {
    const offset = (text) => {
      const [, sign, h, m, s] = /^([+-])(\d\d)(\d\d)(\d\d)?$/.exec(text.trim());
      if (+h > 23 || +m > 59) throw new Error("no offset");
      return (sign === "-" ? -1 : 1) * ((+h * 60 + +m) * 60 + +(s ?? 0)) * 1000;
    };
    const work = { left: Math.min(EACH, left.left) };
    left.left -= work.left; // what is not used is given back below
    const changes = kids.filter((it) => it.props.DTSTART).flatMap(({ props }) => {
      const [before, after] = [offset(props.TZOFFSETFROM[0].value), offset(props.TZOFFSETTO[0].value)];
      const walls = [time(props.DTSTART[0].value).wall, ...(props.RDATE ?? []).flatMap(({ value }) => value.slice(0, 20_000).split(",")).filter(Boolean).slice(0, 1000).map((one) => time(one.split("/")[0]).wall)];
      for (const { value } of props.RRULE ?? []) {
        const r = rule(value, time);
        walls.push(...times(r, walls[0], Math.max(walls[0], Date.UTC(1900, 0)), Date.UTC(2100, 0), (wall) => r.until && (r.until.zone === UTC && !r.until.date ? wall - before : wall) > r.until.wall + (r.until.date ? DAY - 1 : 0), work));
        if (work.left <= 0) throw new Error("too much");
      }
      return [...new Set(walls)].map((wall) => [wall - before, before, after]);
    });
    left.left += Math.max(0, work.left);
    if (!changes.length) throw new Error("no changes");
    return told(changes);
  }

  const left = { left: FILE };
  async function event(props) {
    const unsure = new Set(), one = (name) => props[name]?.[0];
    if (!one("DTSTART")) throw new Error("no beginning");
    const start = time(one("DTSTART").value, one("DTSTART").params, unsure);
    const it = {
      uid: one("UID")?.value.trim(), version: +one("SEQUENCE")?.value || 0, stamp: one("DTSTAMP")?.value ?? "",
      title: plain(one("SUMMARY")?.value).replace(/\s+/g, " ").slice(0, 500) || "Without a title", place: plain(one("LOCATION")?.value).slice(0, 500), text: plain(one("DESCRIPTION")?.value).slice(0, 20_000),
      link: /^https?:\/\/\S+$/i.test(one("URL")?.value.trim()) ? one("URL").value.trim() : "", cancelled: one("STATUS")?.value.trim().toUpperCase() === "CANCELLED",
      ...start, rules: [], more: [], unsure,
    };
    // How long. A night that ends at six does so each time, also when the clocks are changed in it, and eight hours are always eight.
    const end = one("DTEND") ?? one("DURATION");
    Object.assign(it, end ? length(start, end.value, end.params, unsure) : { wide: start.date ? DAY : 0, rest: 0 });
    const again = one("RECURRENCE-ID");
    if (again) {
      it.instead = time(again.value, again.params, unsure);
      it.onwards = again.params.RANGE?.toUpperCase() === "THISANDFUTURE";
    } else {
      for (const { value } of props.RRULE ?? []) {
        try {
          if (it.rules.length === 20) throw new Error("too many");
          it.rules.push(rule(value, (text) => time(text)));
        } catch {
          unsure.add("It comes again by a rule that is not followed here, so only the first time is shown.");
        }
      }
      if (props.EXRULE) unsure.add("Some of its times are taken away by a rule that is not followed here.");
      await each(props.RDATE, unsure, (at, until, params) => {
        const wall = at.date || at.zone === it.zone ? at.wall : ((utc) => utc + it.zone.off(utc))(utcOf(at.zone, at.wall));
        it.more.push({ wall, ...(until && length(at, until, params, unsure)) });
      });
      it.without = new Set();
      await each(props.EXDATE, unsure, (at) => it.without.add(key(at, it.date)));
      // One that comes a number of times is counted here, once, and from then on it is known when it ends.
      for (const r of it.rules) {
        if (!r.count) continue;
        const work = { left: Math.min(EACH, left.left) }, before = work.left;
        let n = 0, last = it.wall;
        for (const wall of times(r, it.wall, it.wall, LAST, ending(it, r), work)) {
          last = wall;
          if (++n % 200 === 0) await rest();
        }
        left.left -= before - work.left;
        if (work.left > 0) r.last = last;
        else unsure.add("It comes so many times that they are not counted here, so it may be shown after its last.");
        r.count = undefined;
      }
    }
    if (props.odd) unsure.add("Some lines about it could not be read.");
    return it;
  }

  const events = [], places = new Map();
  for (let i = 0; i < found.length; i++) {
    await rest();
    try {
      const it = await event(found[i]);
      // The same one in an older version.
      const same = it.uid && `${it.instead?.wall ?? ""} ${it.uid}`, had = places.get(same);
      if (had !== undefined) {
        // Two that only share their name, as some write them, are both shown.
        const old = events[had], alike = it.wall === old.wall && it.title === old.title;
        if (it.version > old.version || (alike && it.version === old.version && it.stamp > old.stamp)) events[had] = it;
        if (alike || it.version !== old.version) continue;
      } else if (same) places.set(same, events.length);
      events.push(it);
    } catch {
      broken++;
    }
  }
  // What takes the place of one time is an event of its own, and that time of the first one goes away.
  const instead = new Map();
  for (const it of events) if (it.instead && it.uid) instead.get(it.uid)?.push(it) ?? instead.set(it.uid, [it]);
  for (const it of events) {
    await rest();
    const some = !it.instead && instead.get(it.uid);
    if (!some) continue;
    it.taken = new Set();
    for (const [i, one] of some.entries()) {
      if (i % 200 === 199) await rest();
      const which = key(one.instead, it.date);
      it.taken.add(which);
      if (one.onwards) it.changed = Math.min(it.changed ?? Infinity, typeof which === "number" ? which : which.slice(1) * DAY);
    }
    instead.delete(it.uid); // two may share it, and then it is the first that is meant
  }
  return { name: name.slice(0, 100), events, broken, cut, unsure: events.filter((it) => it.unsure.size || it.changed !== undefined).length, here };
}

/** Whether a rule has ended by a wall. */
const ending = (it, { until, last = Infinity }) => (wall) => wall > last || (!!until && (until.date ? Math.floor(wall / DAY) * DAY : until.zone === UTC && !it.date ? utcOf(it.zone, wall) : wall) > until.wall);

/** One time of an event, as whoever reads sees it: `from` and `to` are their walls, `first` and `last` its days. */
function seen(it, wall, here, { wide, rest } = it) {
  const { title, place, text, link, cancelled, date } = it, unsure = [...it.unsure];
  let [from, to] = [wall, wall + wide];
  if (!date) {
    const start = utcOf(it.zone, wall), told = wide ? utcOf(it.zone, to) : start, end = (told > start ? told : start + wide) + rest;
    if (start > it.changed) unsure.push("It was changed from a certain time on, in a way that is not followed here. This is how it was before.");
    [from, to] = [start + here.off(start), end + here.off(end)];
    if (to < from) to = from; // the clocks were put back in the middle of it
  } else if (wall > it.changed) unsure.push("It was changed from a certain time on, in a way that is not followed here. This is how it was before.");
  [from, to] = [Math.min(from, LAST), Math.min(to, LAST)];
  return { title, place, text, link, cancelled, whole: date, from, to, first: dayText(from), last: dayText(Math.max(from, to - 1)), unsure };
}

/** What there is from one day to another, both with it ("2026-12-29"), in order: whole days first. `out.less`: it was too much to follow all.
 *  `out.failed`: so many events could not be counted. */
export function between({ events, here }, first, last) {
  const out = [], [from, to] = [wallOf(first), wallOf(last) + DAY], work = { left: SHOWN };
  let all = 0;
  out.failed = 0;
  const add = (it) => {
    const long = it.wide + it.rest + 2 * DAY; // zones are at most a day apart
    if (it.wall > to + 2 * DAY && !it.more.length) return;
    if (!it.rules.length && !it.more.length && it.wall < from - long) return;
    const walls = new Map([[it.wall, undefined]]);
    let many = 0;
    for (const { wall, ...own } of it.more) if (wall <= to + 2 * DAY && wall >= from - Math.max(long, (own.wide ?? 0) + (own.rest ?? 0) + 2 * DAY)) walls.set(wall, own.wide === undefined ? undefined : own);
    for (const r of it.rules) {
      for (const wall of times(r, it.wall, from - long, to + 2 * DAY, ending(it, r), work)) {
        if (wall < from - long) continue;
        if (++many > TIMES || all + walls.size >= ALL_TIMES) {
          out.less = true;
          break;
        }
        if (!walls.has(wall)) walls.set(wall);
      }
      if (work.left <= 0) out.less = true;
    }
    if (it.rules.length || it.more.length) all += walls.size;
    for (const [wall, own] of walls) {
      if (it.without?.size || it.taken) {
        const keys = [`d${Math.floor(wall / DAY)}`, ...(it.date ? [] : [utcOf(it.zone, wall)])];
        if (keys.some((key) => it.without?.has(key) || it.taken?.has(key))) continue;
      }
      const one = seen(it, wall, here, own);
      if (one.last >= first && one.first <= last) out.push(one);
    }
  };
  for (const it of events) {
    try {
      add(it);
    } catch {
      out.failed++;
    }
  }
  return out.sort((a, b) => b.whole - a.whole || a.from - b.from || a.to - b.to || (a.title < b.title ? -1 : 1));
}
