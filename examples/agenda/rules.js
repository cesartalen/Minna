// The rules by which something comes again (RRULE), counted in walls. See zones.js.
import { DAY } from "./zones.js";

const NAMES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const KNOWN = ["FREQ", "INTERVAL", "COUNT", "UNTIL", "WKST", "BYMONTH", "BYMONTHDAY", "BYYEARDAY", "BYWEEKNO", "BYDAY", "BYSETPOS", "BYHOUR", "BYMINUTE", "BYSECOND"];
const LIMITS = { BYMONTH: [1, 12], BYMONTHDAY: [-31, 31], BYYEARDAY: [-366, 366], BYWEEKNO: [-53, 53], BYSETPOS: [-366, 366], BYHOUR: [0, 23], BYMINUTE: [0, 59], BYSECOND: [0, 59] };

const dayOf = (wall) => Math.floor(wall / DAY);
const weekday = (day) => (((day + 4) % 7) + 7) % 7; // the first of January 1970 was a Thursday
const of = (year, month, date = 1) => Date.UTC(year, month, date) / DAY;

/** The rule as data. Throws for what is not followed here, so that nothing is shown that may be wrong. `time` reads what UNTIL has. */
export function rule(text, time) {
  const all = {};
  for (const part of text.toUpperCase().split(";").filter(Boolean)) {
    const [name, value = ""] = part.split("=").map((s) => s.trim());
    if (!KNOWN.includes(name) && !name.startsWith("X-")) throw new Error(name);
    all[name] = value;
  }
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(all.FREQ)) throw new Error(all.FREQ);
  const number = (name) => {
    if (all[name] === undefined) return;
    if (!/^\d{1,9}$/.test(all[name]) || !+all[name]) throw new Error(name);
    return +all[name];
  };
  const it = { freq: all.FREQ, step: number("INTERVAL") ?? 1, count: number("COUNT"), until: all.UNTIL ? time(all.UNTIL) : undefined, first: all.WKST ? NAMES.indexOf(all.WKST) : 1 };
  if (it.first < 0) throw new Error("WKST");
  for (const [name, [least, most]] of Object.entries(LIMITS)) {
    if (all[name] === undefined) continue;
    it[name] = all[name].split(",").map(Number);
    it[name] = [...new Set(it[name])].sort((a, b) => a - b);
    if (!it[name].every((n) => Number.isInteger(n) && n >= least && n <= most && (n || !least))) throw new Error(name);
  }
  it.BYDAY = all.BYDAY?.split(",").map((one) => {
    const [, nth, name] = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(one.trim()) ?? [];
    if (!name || (nth && (!+nth || !/MONTHLY|YEARLY/.test(it.freq) || it.BYWEEKNO))) throw new Error("BYDAY");
    return [NAMES.indexOf(name), +nth || 0];
  });
  if ((it.BYWEEKNO && it.freq !== "YEARLY") || (it.BYYEARDAY && it.freq !== "YEARLY") || (it.BYMONTHDAY && it.freq === "WEEKLY")) throw new Error("BY");
  if (["BYHOUR", "BYMINUTE", "BYSECOND"].reduce((n, name) => n * (it[name]?.length ?? 1), 1) > 200) throw new Error("too often");
  return it;
}

/** The first day of week 1 of that year: the first week with at least four days in it. */
function weekOne(year, first) {
  const day = of(year, 0), into = (weekday(day) - first + 7) % 7;
  return day - into + (into > 3 ? 7 : 0);
}

/** Whether a day is one of the rule's. `year`, `month` and `date` are those of the day. */
function fits(r, day) {
  const at = new Date(day * DAY), [year, month, date] = [at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()];
  const either = (list, n, all) => list.includes(n) || list.includes(n - all - 1);
  if (r.BYMONTH && !r.BYMONTH.includes(month + 1)) return false;
  if (r.BYMONTHDAY && !either(r.BYMONTHDAY, date, of(year, month + 1) - of(year, month))) return false;
  if (r.BYYEARDAY && !either(r.BYYEARDAY, day - of(year, 0) + 1, of(year + 1, 0) - of(year, 0))) return false;
  if (r.BYWEEKNO) {
    const own = [year + 1, year, year - 1].find((y) => weekOne(y, r.first) <= day), one = weekOne(own, r.first);
    if (!either(r.BYWEEKNO, Math.floor((day - one) / 7) + 1, (weekOne(own + 1, r.first) - one) / 7)) return false;
  }
  if (!r.BYDAY) return true;
  // "The second Tuesday" is of the month, or of the year when no month is said.
  const whole = r.freq === "YEARLY" && !r.BYMONTH;
  const [from, to] = whole ? [of(year, 0), of(year + 1, 0)] : [of(year, month), of(year, month + 1)];
  return r.BYDAY.some(([name, nth]) => name === weekday(day) && (!nth || nth === Math.floor((day - from) / 7) + 1 || nth === -Math.floor((to - 1 - day) / 7) - 1));
}

/**
 * The walls at which it comes, in order, from about `from` until `to`. `start` is always the first, also when the rule does not say it.
 * `over(wall)`: whether it has ended by then. It always ends: it goes through each year, month, week or day only once, and none after `to`.
 * `work.left` is how many days and times it may look at, and when that is used up it ends too.
 */
export function* times(r, start, from, to, over = () => false, work = { left: Infinity }) {
  const begin = dayOf(start), at = new Date(start), clock = start - begin * DAY;
  const [year, month] = [at.getUTCFullYear(), at.getUTCMonth()];
  const own = { ...r };
  // What the rule leaves out is as in the first one.
  if (!r.BYDAY && !r.BYMONTHDAY && !r.BYYEARDAY) {
    if (r.freq === "WEEKLY" || r.BYWEEKNO) own.BYDAY = [[weekday(begin), 0]];
    else if (r.freq !== "DAILY") own.BYMONTHDAY = [at.getUTCDate()];
    if (r.freq === "YEARLY" && !r.BYMONTH && !r.BYWEEKNO) own.BYMONTH = [month + 1];
  }
  const clocks = (r.BYHOUR ?? [at.getUTCHours()]).flatMap((h) => (r.BYMINUTE ?? [at.getUTCMinutes()]).flatMap((m) => (r.BYSECOND ?? [at.getUTCSeconds()]).map((s) => ((h * 60 + m) * 60 + s) * 1000)));
  const set = r.BYHOUR || r.BYMINUTE || r.BYSECOND ? [...new Set(clocks)].sort((a, b) => a - b) : [clock];
  const week = begin - ((weekday(begin) - r.first + 7) % 7);
  /** The first day of the n:th year, month, week or day, and of the one after. */
  const span = {
    YEARLY: (n) => [of(year + n, 0), of(year + n + 1, 0)],
    MONTHLY: (n) => [of(year, month + n), of(year, month + n + 1)],
    WEEKLY: (n) => [week + n * 7, week + n * 7 + 7],
    DAILY: (n) => [begin + n, begin + n + 1],
  }[r.freq];
  const long = { YEARLY: 366, MONTHLY: 31, WEEKLY: 7, DAILY: 1 }[r.freq];
  // One that has a number of times is counted from its beginning. Others are taken up just before what is asked for.
  let n = r.count ? 0 : Math.max(0, Math.floor((dayOf(from) - begin) / long / r.step) - 1) * r.step;
  let left = r.count ?? Infinity;
  if (!over(start)) {
    left--;
    yield start;
  }
  for (; left > 0 && work.left > 0; n += r.step) {
    const [first, end] = span(n);
    if (!(first * DAY <= to)) return;
    const days = [];
    work.left -= r.freq === "YEARLY" && own.BYMONTH ? 31 * own.BYMONTH.length : end - first;
    if (r.freq === "YEARLY" && own.BYMONTH) {
      for (const m of own.BYMONTH) for (let day = of(year + n, m - 1); day < of(year + n, m); day++) if (fits(own, day)) days.push(day);
    } else for (let day = first; day < end; day++) if (fits(own, day)) days.push(day);
    let all = days.flatMap((day) => set.map((clock) => day * DAY + clock));
    if (r.BYSETPOS) all = all.filter((_, i) => r.BYSETPOS.includes(i + 1) || r.BYSETPOS.includes(i - all.length));
    for (const wall of all) {
      if (wall <= start) continue;
      if (wall > to || over(wall) || left-- <= 0 || --work.left < 0) return;
      yield wall;
    }
  }
}
