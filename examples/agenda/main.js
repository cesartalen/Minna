// The events of calendars on the internet, day by day, beside the notes of the same days. Nothing in a calendar is ever changed.
import { between, dayText, literal, wallOf } from "./ics.js";
import { source, tidy } from "./sources.js";
import { DAY } from "./zones.js";

const MOST = 20; // calendars
const FULL = 500; // events on one day

const make = (tag, name, text = "", more = {}) => Object.assign(document.createElement(tag), { className: name, textContent: text }, more);
const plus = (day, days) => dayText(wallOf(day) + days * DAY);
const monday = (day) => plus(day, -((new Date(day).getUTCDay() + 6) % 7));
const today = () => { const now = new Date(); return dayText(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())); };
const formats = new Map(); // to make one is slow, and there are hundreds of days to write
function say(day, options) {
  const key = JSON.stringify(options);
  if (!formats.has(key)) formats.set(key, new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }));
  return formats.get(key).format(new Date(day));
}
const short = (day) => say(day, { day: "numeric", month: "short" });
const clock = (wall) => new Date(wall).toISOString().slice(11, 16);
function months(day, by) {
  const [year, month, date] = day.split("-").map(Number);
  return dayText(Date.UTC(year, month - 1 + by, Math.min(date, new Date(Date.UTC(year, month + by, 0)).getUTCDate())));
}
/** "29 December", or "2 Jan 2027" when it is not this year. */
const long = (day) => say(day, day.slice(0, 4) === today().slice(0, 4) ? { day: "numeric", month: "long" } : { day: "numeric", month: "short", year: "numeric" });
function when({ whole, from, to, first, last }) {
  if (whole) return first === last ? long(first) : `${long(first)} to ${long(last)}`;
  if (from === to) return `${long(first)}, ${clock(from)}`;
  return first === last ? `${long(first)}, ${clock(from)}–${clock(to)}` : `${long(first)}, ${clock(from)}, to ${long(dayText(to))}, ${clock(to)}`;
}
/** The hour that is said on one of its days. "": all that day. */
const hour = ({ whole, first, last, from, to }, d) => (whole || (first < d && last > d) ? "" : first === d ? clock(from) : `to ${clock(to)}`);
/** Some calendars write their texts as HTML. Read that way nothing in it is run or fetched. */
function words(text) {
  if (!/<(br|p|a|b|i|ul|li|div|span|html)\b[^>]*>/i.test(text)) return text;
  return new DOMParser().parseFromString(text.replace(/<br\b[^>]*>|<\/(p|div|li)>/gi, "\n"), "text/html").body.textContent.replace(/\n{3,}/g, "\n\n").trim();
}

/** Draws when nobody presses anything in `box`: what is drawn anew under a press is not pressed. `stop` ends it. */
function calmly(box, draw) {
  let press, asked = false;
  const down = () => (press = {});
  // After the click. On a busy computer the next press may have begun by then, and it is that one which draws.
  const up = () => { const mine = press; if (mine) setTimeout(() => { if (press !== mine) return; press = undefined; if (asked) run(); }); };
  const run = () => { asked = !!press; if (!press) draw(); };
  box.addEventListener("pointerdown", down, true);
  for (const what of ["pointerup", "pointercancel"]) addEventListener(what, up);
  return Object.assign(run, { stop() { press = {}; for (const what of ["pointerup", "pointercancel"]) removeEventListener(what, up); } });
}

export function start(minna) {
  const { notes, state, settings, secrets } = minna;

  // ------------------------------------------------------------------ the calendars
  const all = new Map(); // address -> source
  const forms = new Set();
  const every = () => settings.get("every");
  const nameOf = (n) => `address-${n}`;
  let hidden = new Map(), old = [], known = false, moving = false, shown = "", undo; // number -> address in Windows' store, and those that still lie in the file

  /** One field for each address that is kept, and one that is empty. */
  function describe() {
    const free = Array.from({ length: MOST }, (_, i) => i + 1).find((n) => !hidden.has(n));
    const fields = [...hidden.keys(), ...(free ? [free] : [])].sort((a, b) => a - b).map((n) => {
      const name = all.get(hidden.get(n))?.calendar?.name;
      return { id: nameOf(n), title: hidden.has(n) ? `Calendar ${n}${name ? `, ${name}` : ""}` : "Address of a calendar", type: "secret", ...(n === free && { more: "It often ends with .ics. The address of a private calendar opens it for whoever has it, so Windows keeps it and it is not shown again." }) };
    });
    fields.push(
      { id: "every", title: "Look for news every", type: "number", value: 60, min: 15, max: 1440, more: "Minutes." },
      { id: "folder", title: "Notes about events", type: "folder", value: "", more: "The folder that they are put in." },
      { id: "addresses", title: "Addresses in the notes folder", type: "list", value: [], more: "Better none. These lie as plain text in .minna/data/agenda/settings.json, where others may read them. The agenda has a button that moves them to Windows." },
    );
    const now = JSON.stringify(fields);
    if (now === shown) return;
    shown = now;
    const before = undo;
    undo = minna.add("settings", { id: "agenda", fields });
    before?.();
  }
  const told = () => (describe(), lend(), forms.forEach((draw) => draw()));

  /** For other plugins: the titles and hours from one day to another, both with it. "?" after a title: something in it is not followed here.
   *  Added anew when the calendars have changed, so that whoever watches it asks again. */
  let lent;
  function lend() {
    const now = [...all.values()].map((it) => it.calendar).filter(Boolean);
    if (lent?.length === now.length && now.every((one, i) => one === lent[i])) return;
    lent = now;
    minna.add("tool", { id: "agenda", events: async (first, last = first) => {
      if (![first, last].every((day) => /^\d{4}-\d\d-\d\d$/.test(day)) || !(wallOf(last) - wallOf(first) <= 366 * DAY)) throw new Error('events takes two days, such as "2026-12-31", at most a year apart');
      const found = now.flatMap((calendar) => between(calendar, first, last)).sort((a, b) => b.whole - a.whole || a.from - b.from || a.to - b.to);
      return found.map((event) => ({ title: `${event.cancelled ? "Cancelled: " : ""}${event.title}${event.unsure.length ? " ?" : ""}`, time: hour(event, event.first < first ? first : event.first) }));
    } });
  }

  let turn = 0;
  async function look() {
    if (moving) return;
    const mine = ++turn;
    let found;
    try {
      found = await Promise.all(Array.from({ length: MOST }, async (_, i) => [i + 1, await secrets.get(nameOf(i + 1))]));
    } catch {
      return minna.say("The addresses of the calendars could not be read from Windows' store.");
    }
    if (moving || mine !== turn || minna.signal.aborted) return;
    old = settings.get("addresses");
    hidden = new Map(found.filter(([, address]) => address?.trim()));
    known = true;
    const now = new Map();
    for (const [n, address] of [...hidden, ...old.map((address, i) => [hidden.size + i + 1, address])]) if (address.trim() && now.size < MOST && !now.has(address)) now.set(address, n);
    for (const [address, it] of all) if (!now.has(address)) it.stop();
    const had = new Map(all);
    all.clear();
    for (const [address, n] of now) all.set(address, had.get(address) ?? source(minna.internet.fetch, address, n, every, told));
    void tidy([...now.keys()]).catch(() => {});
    told();
  }
  describe();
  lend();
  const stop = minna.watch(() => [Array.from({ length: MOST }, (_, i) => shown.includes(`"${nameOf(i + 1)}"`) && settings.get(nameOf(i + 1))).join(), settings.get("addresses")], () => void look());
  const fresh = () => all.forEach((it) => it.trouble && it.again());
  addEventListener("online", fresh, { signal: minna.signal });
  // The computer may be taken to another time zone, and one looks at Minna again when it has been.
  const zones = () => all.forEach((it) => void it.look());
  addEventListener("focus", zones, { signal: minna.signal });
  const often = setInterval(zones, 60_000);

  /** From the file to Windows' store, one at a time, and out of the file only when it is there. Others may write in both meanwhile. */
  async function move() {
    if (moving) return;
    moving = true;
    const moved = new Set(await Promise.all([...hidden.keys()].map((n) => secrets.get(nameOf(n)))).catch(() => []));
    for (const address of old) {
      try {
        for (let n = 1; n <= MOST && !moved.has(address); n++) {
          if ((await secrets.get(nameOf(n))) !== null) continue;
          await secrets.set(nameOf(n), address);
          if ((await secrets.get(nameOf(n))) === address) moved.add(address);
        }
      } catch { /* one that is too long, or no store: it stays in the file, and that is said below */ }
    }
    const rest = (now) => now.filter((one) => !moved.has(one));
    await settings.set("addresses", (now) => (rest(now).length ? rest(now) : undefined)).catch(() => {});
    moving = false;
    await look();
    const more = "Another computer with the same notes has to be given them again. Minna's history on this computer, and copies of the folder elsewhere, may still have them.";
    minna.say(!old.length ? `Windows keeps the addresses now. ${more}` : `${old.length > 1 ? `${old.length} addresses are` : "One address is"} still in the file: written there meanwhile, or not possible to move.${moved.size ? ` Windows keeps the others. ${more}` : ""}`);
  }

  // ------------------------------------------------------------------ the view
  function mount(el, props) {
    const box = el.appendChild(make("div", "agenda"));
    const title = make("h2", "agenda-title", "", { ariaLive: "polite" });
    const ways = make("div", "agenda-ways", "", { role: "group", ariaLabel: "How much is shown" });
    const chosen = {};
    for (const [id, text] of [["day", "Day"], ["week", "Week"], ["month", "Month"]]) ways.append((chosen[id] = make("button", "tool", text, { onclick: () => go(day, id) })));
    const turn = make("div", "agenda-turn");
    turn.append(
      make("button", "tool", "Today", { title: "Today (Home)", onclick: () => go(today()) }),
      make("button", "tool sq", "‹", { ariaLabel: "Before", title: "Before (Page Up)", onclick: () => go(step(-1)) }),
      make("button", "tool sq", "›", { ariaLabel: "After", title: "After (Page Down)", onclick: () => go(step(1)) }),
    );
    const head = make("div", "agenda-head");
    head.append(title, turn, ways);
    const lines = make("div", "agenda-lines", "", { role: "status" }), body = make("div", "agenda-body"), more = make("section", "agenda-more", "", { hidden: true, ariaLabel: "About the event" });
    box.append(head, lines, body, more);

    const kept = state.remembered["agenda/view"];
    let way = ["day", "week", "month"].includes(kept?.way) ? kept.way : "week";
    let day = /^\d{4}-\d\d-\d\d$/.test(kept?.day) ? kept.day : today();
    let arrived = props.opened, small = false, waits = 0, at = "", back = null;

    const step = (by) => (way === "month" ? months(day, by) : plus(day, by * (way === "week" ? 7 : 1)));
    function go(to, how = way) {
      if (!(wallOf(to) > wallOf("1900-01-01") && wallOf(to) < wallOf("2200-01-01"))) return;
      const focus = body.contains(document.activeElement);
      [day, way, at] = [to, how, `${to}/`];
      more.hidden = true;
      minna.remember("agenda/view", { way, ...(to !== today() && { day: to }) });
      show();
      body.scrollTop = 0;
      if (focus) aim(true);
    }
    /** Several things may change at once: they are drawn once. */
    const draw = () => (waits ||= requestAnimationFrame(() => ((waits = 0), calm())));
    const calm = calmly(box, () => show());

    function show() {
      cancelAnimationFrame(waits);
      waits = 0;
      const { part } = props.sheet, w = box.clientWidth, h = box.clientHeight;
      if (!w || !h) return;
      small = w < 230 || h < 260;
      const how = small ? "day" : way, on = small ? today() : day;
      const grid = !small && w >= 640 && way !== "day";
      box.dataset.size = small ? "small" : grid ? "grid" : "list";
      box.dataset.way = how;
      const first = how === "month" ? (grid ? monday(`${on.slice(0, 8)}01`) : `${on.slice(0, 8)}01`) : how === "week" ? monday(on) : on;
      const end = `${months(on, 1).slice(0, 8)}01`; // of the month
      const count = how === "day" ? 1 : how === "week" ? 7 : grid ? Math.ceil((wallOf(end) - wallOf(first)) / DAY / 7) * 7 : (wallOf(end) - wallOf(first)) / DAY;
      const last = plus(first, count - 1);

      title.textContent = how === "month" ? say(on, { month: "long", year: "numeric" }) : how === "week" ? `${short(first)}${first.slice(0, 4) === last.slice(0, 4) ? "" : ` ${first.slice(0, 4)}`} – ${short(last)} ${last.slice(0, 4)}` : say(on, { weekday: "long", day: "numeric", month: "long", ...(!small && { year: "numeric" }) });
      for (const [id, button] of Object.entries(chosen)) button.ariaPressed = String(id === way);

      const days = new Map(Array.from({ length: count }, (_, i) => [plus(first, i), []]));
      let i = 0;
      for (const it of all.values()) {
        const colour = i++ % 6;
        const events = it.calendar ? between(it.calendar, first, last) : [];
        [it.less, it.failed] = [events.less, events.failed];
        for (const event of events) {
          Object.assign(event, { colour, name: it.name });
          for (let d = event.first < first ? first : event.first; d <= event.last && d <= last; d = plus(d, 1)) {
            if (days.get(d).length < FULL * i) days.get(d).push(event);
            else it.less = true;
          }
        }
      }
      for (const some of days.values()) some.sort((a, b) => b.whole - a.whole || a.from - b.from || a.to - b.to);
      const written = new Map();
      for (const note of part ? notes.of(part) : notes.all) if (days.has(note.date)) written.set(note.date, [...(written.get(note.date) ?? []), note]);

      const held = body.contains(document.activeElement) ? document.activeElement.dataset.at : null, scrolled = body.scrollTop;
      const room = how === "day" ? 300 : how === "week" ? 60 : grid ? Math.max(1, Math.floor((h - 100) / (count / 7) / 23) - 2) : 14;
      const boxes = [...days].map(([d, events]) => cell(d, events, written.get(d) ?? [], room, { how, grid, other: grid && how === "month" && d.slice(0, 7) !== on.slice(0, 7) }));
      const names = grid && how === "month" ? [...days.keys()].slice(0, 7).map((d) => make("div", "agenda-name", say(d, { weekday: "short" }))) : [];
      // In a long list only days with something in them are shown, and today.
      const full = grid || how !== "month" ? boxes : boxes.filter((one) => one.dataset.any || one.dataset.day === today() || one.dataset.day === day);
      body.replaceChildren(...names, ...full);
      body.scrollTop = scrolled;
      if (held) at = held;
      aim(held !== null || (arrived && !small));
      arrived = false;
      tell();
    }

    /** One day: its name, its events and its notes. */
    function cell(d, events, some, room, { how, grid, other }) {
      const it = make("section", "agenda-day");
      it.dataset.day = d;
      if (events.length || some.length) it.dataset.any = "yes";
      if (d === today()) it.dataset.today = "yes";
      if (other) it.dataset.other = "yes";
      const count = [[events.length, "event"], [some.length, "note"]].filter(([n]) => n).map(([n, what]) => `${n} ${what}${n > 1 ? "s" : ""}`).join(", ") || "nothing";
      if (how !== "day") {
        const name = make("button", "agenda-date", "", { ariaLabel: `${say(d, { weekday: "long", day: "numeric", month: "long" })}, ${count}`, onclick: () => go(d, "day") });
        name.append(make("b", "", String(+d.slice(8))), make("span", "", grid && how === "month" ? "" : grid ? say(d, { weekday: "short" }) : say(d, { weekday: "long" })));
        name.dataset.at = `${d}/`;
        it.append(name);
      }
      const roomy = how === "day" || (how === "week" && !grid), sum = events.length + some.length, left = sum - room;
      const rows = [...events.map((event, i) => () => eventRow(d, event, i)), ...some.map((note) => () => noteRow(d, note, roomy))];
      it.append(...(left > 1 ? rows.slice(0, room) : rows).map((row) => row()));
      if (left > 1) it.append(how === "day" ? make("p", "agenda-none", `and ${left.toLocaleString("en")} more, which are too many to show`) : Object.assign(make("button", "agenda-rest", `${left.toLocaleString("en")} more`, { onclick: () => go(d, "day") })));
      if (!rows.length && how !== "month" && !grid) it.append(make("p", "agenda-none", how === "day" ? (all.size ? "Nothing on this day." : "No notes on this day.") : "Nothing"));
      const rest = it.querySelector(".agenda-rest");
      if (rest) rest.dataset.at = `${d}/rest`;
      return it;
    }
    function eventRow(d, event, i) {
      const { first, last, from } = event, time = hour(event, d);
      const row = make("button", "agenda-event", "", { title: event.title });
      row.dataset.colour = event.colour;
      row.dataset.at = `${d}/${i} ${from} ${event.title}`;
      if (event.cancelled) row.dataset.cancelled = "yes";
      if (time) row.append(make("time", "", time));
      const name = make("span", "", event.title);
      row.append(name);
      if (first !== last) row.append(make("small", "", `day ${(wallOf(d) - wallOf(first)) / DAY + 1} of ${(wallOf(last) - wallOf(first)) / DAY + 1}`));
      if (event.unsure.length) row.append(make("i", "", "?", { title: event.unsure.join(" ") }));
      row.ariaLabel = `${event.title}, ${when(event)}, ${event.name}${event.cancelled ? ", cancelled" : ""}${event.unsure.length ? `. ${event.unsure.join(" ")}` : ""}`;
      row.onclick = () => open(event, row.dataset.at);
      return row;
    }
    function noteRow(d, note, roomy) {
      const row = make("button", "agenda-note", "", { title: note.title, ariaLabel: `${note.title}, a note`, onclick: () => minna.run("open", note.id) });
      row.dataset.note = note.id;
      row.dataset.at = `${d}/note ${note.id}`;
      row.append(make("b", "", note.title));
      if (roomy && (note.gist || note.start)) row.append(make("span", "", note.gist || note.start));
      return row;
    }

    /** What is said about the calendars themselves. */
    function tell() {
      const said = [];
      if (old.length) said.push([`${old.length > 1 ? `${old.length} addresses lie` : "An address lies"} as plain text in a file in your notes folder, where others may read ${old.length > 1 ? "them" : "it"}.`, "Let Windows keep " + (old.length > 1 ? "them" : "it"), () => void move()]);
      if (!all.size && known) said.push(["Write the address of a calendar in Settings, and its events are shown here.", "Open Settings", () => minna.run("settings")]);
      for (const it of all.values()) {
        if (it.trouble) said.push([`${it.name}: ${it.trouble}. ${it.calendar ? `This is what was known ${ago(it.at)}.` : ""}`.trim(), "Try again", () => it.again()]);
        const { unsure = 0, cut } = it.calendar ?? {}, broken = (it.calendar?.broken ?? 0) + (it.failed ?? 0);
        if (it.less) said.push([`${it.name}: there is so much in these days that not all of it is shown.`]);
        if (cut) said.push([`${it.name}: it ends in the middle, so something is missing.`]);
        if (broken) said.push([`${it.name}: ${broken.toLocaleString("en")} ${broken > 1 ? "events" : "event"} could not be read, and ${broken > 1 ? "are" : "is"} not shown.`]);
        if (unsure) said.push([`${it.name}: ${unsure.toLocaleString("en")} ${unsure > 1 ? "events have" : "event has"} something that is not followed here. They are marked with a “?”.`]);
        if (!it.calendar && !it.trouble) said.push([`${it.name} is on its way.`]);
      }
      const now = JSON.stringify(said.map(([text]) => text));
      if (lines.dataset.said === now) return;
      lines.dataset.said = now;
      lines.replaceChildren(...said.map(([text, name, run]) => {
        const line = make("p", "", text);
        if (name) line.append(" ", make("button", "link", name, { onclick: run }));
        return line;
      }));
    }
    function ago(time) {
      const minutes = Math.floor((Date.now() - time) / 60_000);
      const [n, what] = minutes < 60 ? [minutes, "minute"] : minutes < 2880 ? [Math.floor(minutes / 60), "hour"] : [Math.floor(minutes / 1440), "day"];
      return n ? `${n} ${what}${n > 1 ? "s" : ""} ago` : "just now";
    }

    function open(event, from) {
      back = from;
      const close = make("button", "tool sq", "×", { ariaLabel: "Close", onclick: shut });
      const text = words(event.text);
      const parts = [close, make("h3", "", event.title), make("p", "agenda-when", `${when(event)}${event.cancelled ? ". Cancelled" : ""}`)];
      if (event.place) parts.push(make("p", "", event.place));
      parts.push(make("p", "agenda-from", event.name));
      for (const why of event.unsure) parts.push(make("p", "agenda-unsure", why));
      if (text) parts.push(make("p", "agenda-text", text));
      if (event.link) parts.push(make("a", "", event.link, { href: event.link }));
      parts.push(make("button", "btn", "Make a note of this", { onclick: (press) => press.detail < 2 && note(event, text) }));
      more.replaceChildren(...parts);
      more.hidden = false;
      close.focus({ preventScroll: true });
    }
    function shut() {
      more.hidden = true;
      at = back ?? at;
      aim(true);
    }
    /** One new note, which is one step to undo. Is there one already it is opened. */
    let making = false;
    async function note(event, text) {
      if (making) return;
      making = true;
      try {
        const title = [...event.title].slice(0, 200).join("").trimEnd(); // as long as the title of a note can be
        const had = notes.all.find((note) => note.date === event.first && note.title === title);
        if (had) return void minna.run("open", had.id);
        const about = [`${when(event)}${event.place ? `, ${literal(event.place.replace(/\s+/g, " "))}` : ""}`, literal(text), event.link && `<${event.link}>`].filter(Boolean).join("\n\n");
        const made = await notes.create(`---\ndate: ${event.first}\n---\n# ${literal(event.title)}\n\n${about}\n`, settings.get("folder"));
        if (!made.ok) return minna.say("The note could not be made.");
        more.hidden = true;
        minna.run("open", made.id);
      } catch {
        minna.say("The note could not be made.");
      } finally {
        making = false;
      }
    }

    // One stop for Tab, and the arrows go on from there.
    const stops = () => [...body.querySelectorAll("[data-at]")];
    function aim(focus) {
      const some = stops();
      const one = some.find((it) => it.dataset.at === at) ?? some.find((it) => it.dataset.at.startsWith(at.slice(0, 11))) ?? some.find((it) => it.dataset.at.startsWith(day)) ?? some[0];
      for (const it of some) it.tabIndex = it === one ? 0 : -1;
      if (one) at = one.dataset.at;
      if (focus) (one ?? chosen[way]).focus({ preventScroll: focus !== "seen" });
    }
    body.addEventListener("focusin", (event) => {
      const one = event.target.closest("[data-at]");
      if (!one || one.dataset.at === at) return;
      at = one.dataset.at;
      for (const it of stops()) it.tabIndex = it === one ? 0 : -1;
    });
    box.onkeydown = (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === "Escape" && !more.hidden) return void (event.preventDefault(), event.stopPropagation(), shut());
      if (more.contains(event.target) || small) return;
      const one = event.target.closest("[data-at]"), some = stops(), i = some.indexOf(one);
      const by = one && { ArrowUp: -1, ArrowDown: 1 }[event.key], side = one && { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      const to = { PageUp: () => step(-1), PageDown: () => step(1), Home: today }[event.key];
      if (!by && !side && !to) return;
      event.preventDefault();
      if (to) return go(to());
      const own = one.dataset.at.slice(0, 10), days = [...new Set(some.map((it) => it.dataset.at.slice(0, 10)))];
      const next = by ? some[i + by] : some.find((it) => it.dataset.at.startsWith(days[days.indexOf(own) + side] ?? "-"));
      if (next) next.focus();
      else if (side) go(way === "day" ? step(side) : plus(own, side));
    };

    // A new day begins, and what is known gets older.
    let was = today();
    const minute = setInterval(() => {
      if (was === today()) return tell();
      if (day === was) day = today();
      was = today();
      draw();
    }, 60_000);
    forms.add(draw);
    const seen = minna.watch(() => [notes.all, notes.parts], draw);
    const size = new ResizeObserver(draw);
    size.observe(box);
    return {
      update(next) { props = next; arrived ||= next.opened; draw(); },
      stop() {
        calm.stop();
        seen();
        size.disconnect();
        clearInterval(minute);
        cancelAnimationFrame(waits);
        forms.delete(draw);
        box.remove();
      },
    };
  }

  minna.add("form", { id: "agenda", title: "Agenda", least: [140, 100], sizes: [["Today", 0, 0], ["A list", 230, 260], ["Days beside each other", 640, 420]], mount });
  minna.add("command", { id: "agenda", title: "Agenda", key: "Alt c", run: () => minna.go("form:agenda") });
  return () => {
    stop();
    clearInterval(often);
    all.forEach((it) => it.stop());
  };
}
