// A month with the notes on their own days, and today's note a key away. Days are text such as "2026-12-22", as in the notes.
import { beginning, months, plus, today, weekOf, weeksOf } from "./days.js";

const say = (day, options) => new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(new Date(day));

const make = (tag, name, text = "", more = {}) => Object.assign(document.createElement(tag), { className: name, textContent: text }, more);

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

function mount(el, props, minna, diary) {
  const box = el.appendChild(make("div", "calendar"));
  const title = make("h2", "calendar-title");
  title.ariaLive = "polite";
  const head = make("div", "calendar-head");
  head.append(
    title,
    make("button", "tool", "Today", { title: "Today (Home)", onclick: () => go(today()) }),
    make("button", "tool", "‹", { ariaLabel: "The month before", title: "The month before (Page Up)", onclick: () => go(months(day, -1)) }),
    make("button", "tool", "›", { ariaLabel: "The month after", title: "The month after (Page Down)", onclick: () => go(months(day, 1)) }),
  );
  const grid = make("div", "calendar-grid");
  const list = make("div", "calendar-list");
  box.append(head, grid, list);

  let day = minna.state.remembered["calendar/day"] ?? today(); // the chosen day, and with it the month
  let small = false; // room for a week or a day only, which is always this one
  let arrived = props.opened;
  let events = { day: "", all: [] }; // of the chosen day, from the plugin Agenda if it is on

  function go(to, focus) {
    day = to;
    if (!small) minna.remember("calendar/day", to === today() ? null : to);
    draw();
    if (focus) grid.querySelector("[aria-pressed=true]").focus();
  }

  function draw() {
    const { part } = props.sheet;
    const w = box.clientWidth, h = box.clientHeight;
    small = w < 230 || h < 280;
    const weeks = diary.weeks();
    if (small && beginning(day, weeks) !== beginning(today(), weeks)) day = today();
    const wide = !small && w >= 640;
    box.dataset.size = w < 230 ? "day" : small ? "week" : wide ? "wide" : "month";

    const on = Map.groupBy(part ? minna.notes.of(part) : minna.notes.all, dayOf);
    const first = beginning(small ? day : day.slice(0, 8) + "01", weeks);
    const days = [first];
    while (days.length < 7 || (!small && (days.length % 7 || plus(days.at(-1), 1).slice(0, 7) === day.slice(0, 7)))) days.push(plus(days.at(-1), 1));
    const titles = wide ? Math.floor(((h - 90) / (days.length / 7) - 34) / 22) : 0; // how many fit in a day

    const held = box.contains(document.activeElement) && document.activeElement.dataset;
    title.replaceChildren(say(day, { month: "long" }), make("span", "", " " + day.slice(0, 4)));
    grid.replaceChildren(
      ...(small ? [] : [make("div", "calendar-name")]),
      ...days.slice(0, 7).map((it) => make("div", "calendar-name", say(it, { weekday: "short" }))),
      ...days.flatMap((it, i) => [...(small || i % 7 ? [] : [week(it)]), cell(it, on.get(it) ?? [], titles)]),
    );
    list.replaceChildren(...about(on.get(day) ?? []));

    if (held?.day || arrived) grid.querySelector("[aria-pressed=true]").focus({ preventScroll: true });
    else if (held?.note) [...list.children].find((row) => row.dataset.note === held.note)?.focus({ preventScroll: true });
    arrived = false;
  }

  function week(it) {
    const week = weekOf(it, diary.weeks());
    const had = !!diary.findWeek(week);
    const name = `${had ? "Open" : "Write about"} week ${week.week}`;
    const press = make("button", "calendar-week", `${week.week}`, { tabIndex: -1, ariaLabel: name, title: name, onclick: () => diary.openWeek(week) });
    press.classList.toggle("calendar-written", had);
    return press;
  }

  function cell(it, notes, titles) {
    const box = make("div", "calendar-cell");
    const count = notes.length === 1 ? "1 note" : `${notes.length || "no"} notes`;
    const written = notes.some((note) => note.kind === "day");
    const press = make("button", "calendar-day", "", { tabIndex: it === day ? 0 : -1, ariaPressed: it === day, ariaLabel: `${say(it, { weekday: "long", day: "numeric", month: "long" })}, ${count}${written ? ", in the diary" : ""}` });
    press.classList.toggle("calendar-written", written);
    press.dataset.day = it;
    press.append(make("b", "", +it.slice(8)));
    press.onclick = () => {
      if (it === day && written) return diary.openDay(it); // pressed again
      go(it);
      list.scrollIntoView({ block: "nearest" });
    };
    if (it === today()) press.ariaCurrent = "date";
    box.classList.toggle("calendar-other", it.slice(0, 7) !== day.slice(0, 7));
    box.append(press);
    if (titles < 1) press.append(make("i", "", "•".repeat(Math.min(3, notes.length))));
    else {
      const shown = notes.length > titles ? notes.slice(0, titles - 1) : notes;
      box.append(...shown.map((note) => row(note, "calendar-note", note.title)));
      if (shown.length < notes.length) box.append(make("span", "calendar-more", `${notes.length - shown.length} ${shown.length ? "more" : "notes"}`));
    }
    return box;
  }

  /** The events of the day, from any plugin with the tool "agenda": `events("2026-12-31", "2026-12-31")` gives `[{ title, time }]`. */
  function ask() {
    const asked = day;
    if (events.day === asked) return;
    events = { day: asked, all: [] };
    const some = minna.get("tool", "agenda")?.events?.(asked, asked);
    some?.then((all) => {
      if (events.day !== asked || !Array.isArray(all) || !all.length) return;
      events.all = all.slice(0, 50).map(({ title, time }) => ({ title: `${title ?? ""}`, time: `${time ?? ""}` }));
      calm();
    }, () => {}); // without them the notes are here all the same
  }

  function row(note, name, text) {
    const it = make("button", name, text, { title: note.title, onclick: () => minna.run("open", note.id) });
    it.dataset.note = note.id;
    return it;
  }

  // The chosen day: its notes, or a way to write the first one.
  function about(notes) {
    const name = make("h3", "calendar-chosen");
    name.append(make("b", "", +day.slice(8)), make("span", "", say(day, { weekday: "long" })), make("span", "", say(day, { month: "long" })));
    const week = weekOf(day, diary.weeks());
    const more = make("p", "calendar-more-to-do");
    if (!diary.findDay(day)) more.append(make("button", "link", "Write in the diary", { onclick: () => diary.openDay(day) }));
    more.append(make("button", "link", `Week ${week.week}`, { title: `${diary.findWeek(week) ? "Open" : "Write"} the note of the week`, onclick: () => diary.openWeek(week) }));
    ask();
    const planned = (events.day === day ? events.all : []).map(({ title, time }) => {
      const it = make("p", "calendar-event", title);
      if (time) it.prepend(make("time", "", time), " ");
      return it;
    });
    if (!notes.length) return [name, ...planned, ...(planned.length ? [] : [make("p", "calendar-none", "Nothing on this day.")]), more];
    const rows = notes.slice(0, 100).map((note) => {
      const it = row(note, "row", "");
      it.append(make("b", "", note.title), make("span", "", note.gist || note.start));
      return it;
    });
    return [name, ...planned, ...rows, more, ...(notes.length > 100 ? [make("p", "calendar-none", `${notes.length - 100} more`)] : [])];
  }

  box.onkeydown = (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const to = { PageUp: () => months(day, -1), PageDown: () => months(day, 1), Home: today }[event.key];
    const step = event.target.dataset.day && { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    if (!to && !step) return;
    event.preventDefault();
    go(to ? to() : plus(day, step), true);
  };

  const calm = calmly(box, draw);
  const stop = minna.watch(() => [minna.notes.all, minna.notes.parts, minna.settings.get("weeks"), minna.get("tool", "agenda")], () => ((events.day = ""), calm()));
  // Midnight comes, the computer has slept, or it has travelled to where it is another day.
  let was = today();
  const look = () => {
    if (today() === was) return;
    if (day === was) day = today();
    was = today();
    calm();
  };
  const clock = setInterval(look, 20_000);
  addEventListener("focus", look);
  return {
    update(next) { props = next; arrived ||= next.opened; calm(); },
    stop() { stop(); calm.stop(); clearInterval(clock); removeEventListener("focus", look); box.remove(); },
  };
}

const leaf = (note) => note.id.slice(note.id.lastIndexOf("/") + 1);
/** A file that is named by a day is that of the day, whatever date is in it. */
const dayOf = (note) => (note.kind === "day" ? leaf(note).slice(0, 10) : note.date);

/** The notes of days and weeks: opened, or made if there are none. */
function diaryOf(minna) {
  const { notes, settings } = minna;
  const under = new Map(); // what is on its way, so that two presses make one note
  const days = () => notes.all.filter((note) => note.kind === "day");
  const weeks = () => weeksOf(settings.get("weeks"), navigator.language);
  const folder = () => settings.get("folder") || days()[0]?.folder || "Diary";
  const nameOf = ({ year, week }) => `${year}-W${String(week).padStart(2, "0")}`;
  const findDay = (day) => { const some = days().filter((note) => dayOf(note) === day); return some.find((note) => leaf(note) === day) ?? some[0]; };
  /** By the name of the file, which other programs may write as 2027-w5, or else by its title. */
  const findWeek = (week) => {
    const name = new RegExp(`(?:^|/)${week.year}-w0?${week.week}$`, "i");
    return notes.all.find((note) => name.test(note.id)) ?? notes.all.find((note) => note.title === nameOf(week));
  };

  /** `title` names the file without being words in the text, and a file that is named by a date is a day in the diary. */
  async function make(title, day, template, isWeek, find) {
    let [text, trouble] = ["", ""];
    if (template) {
      const tool = minna.get("tool", "templates");
      const { week, year } = weekOf(day, weeks());
      try {
        if (!tool) throw new Error("the plugin Templates is not on");
        text = await tool.text(template, { title, day, more: { week, year } });
        if (text === null) return; // the person wants no note after all
        if (typeof text !== "string") throw new Error("what it gave is no text");
      } catch (e) {
        text = "";
        trouble = `The template was not used: ${e.message}`;
      }
      text = text.replaceAll("\r\n", "\n");
    }
    const [, front = "", body = text] = /^\ufeff?---[ \t]*\n([^]*?)(?:^|\n)---[ \t]*(?:\n|$)([^]*)$/.exec(text) ?? [];
    const others = front.trim() ? front.split("\n").filter((line) => !/^title:/i.test(line)) : [];
    if (isWeek && !others.some((line) => /^date:/i.test(line))) others.unshift(`date: ${day}`);
    // It may have come while somebody answered, or in this very moment.
    const place = `${folder()}/${title}`;
    const [there] = await minna.core.read([place]);
    if (find() || there) return other(find()?.id ?? there.id, body);
    const made = await notes.create(["---", `title: ${title}`, ...others, "---", body].join("\n"), folder());
    if (!made.ok) throw new Error("it could not be kept");
    await until(() => notes.get(made.id));
    const edit = async () => (await minna.run("edit", made.id), trouble && minna.say(trouble)); // last, or it is covered by other words
    if (leaf(made).toLowerCase() === title.toLowerCase()) return edit();
    // The name was taken, so this one got a number. Once the other is met there is no need for it.
    if (!(await until(() => find()))) return edit();
    await minna.core.undo([made.change]);
    other(find().id, body);
  }
  async function until(what) {
    for (let i = 0; i < 40 && !what(); i++) await new Promise((ok) => setTimeout(ok, 50));
    return what();
  }
  /** Opens the note that is there, and what was to be in a new one can be put last in it. */
  function other(id, body) {
    minna.run("open", id);
    if (!body.trim()) return;
    minna.say("There is a note already, so no new one was made.", { title: "Add the template to it", run: async () => {
      for (let i = 0; i < 5; i++) {
        const [now] = await minna.core.read([id]);
        if (!now) break;
        if ((await notes.save(id, `${now.text.trimEnd()}\n\n${body.trim()}\n`, now.head)).ok) return;
      }
      minna.say("It could not be added.");
    } });
  }
  function open(find, title, day, template, isWeek) {
    const had = find();
    if (had) return minna.run("open", had.id);
    const begin = (template) => {
      const mine = make(title, day, template, isWeek, find).catch((e) => minna.say(`The note could not be made: ${e.message}`)).finally(() => under.get(title)?.mine === mine && under.delete(title));
      under.set(title, { mine, at: Date.now(), template });
    };
    const now = under.get(title);
    if (!now) begin(template);
    // The one that asks does so in a dialog, over the button. Whoever can press it again waits for nothing they can see.
    else if (now.template && Date.now() - now.at > 1500) minna.say("The template has not answered yet.", { title: "Make the note without it", run: () => find() || begin("") });
  }
  return {
    weeks,
    findDay,
    findWeek,
    openDay: (day) => open(() => findDay(day), day, day, settings.get("day"), false),
    openWeek: (week) => open(() => findWeek(week), nameOf(week), week.from, settings.get("week"), true),
  };
}

export function start(minna) {
  minna.add("settings", { id: "calendar", fields: [
    { id: "day", title: "A new day begins with", type: "note", value: "", more: "A template, for the plugin Templates. Without one the note is empty." },
    { id: "week", title: "A new week begins with", type: "note", value: "", more: "{{date}} is its first day. Both may say {{week}} and {{year}}, which is that of the week." },
    { id: "folder", title: "Days and weeks are in", type: "folder", value: "", more: "Without one they go where the last day in the diary is." },
    { id: "weeks", title: "Weeks", type: "choice", value: "auto", options: [["auto", "As in the language of the computer"], ["monday", "Begin with Monday"], ["sunday", "Begin with Sunday"], ["saturday", "Begin with Saturday"]] },
  ] });
  const diary = diaryOf(minna);
  minna.add("form", {
    id: "calendar",
    title: "Calendar",
    least: [140, 100],
    fits: (notes) => notes.length > 0,
    sizes: [["Today", 0, 0], ["This week", 230, 100], ["Month", 230, 280], ["Month with titles", 640, 420]],
    mount: (el, props) => mount(el, props, minna, diary),
  });
  minna.add("command", { id: "calendar", title: "Calendar", key: "Ctrl Shift k", run: () => minna.go("form:calendar") });
  minna.add("command", { id: "calendar-today", title: "Today's note", key: "Ctrl Shift d", at: "page", run: () => diary.openDay(today()) });
  /** `open("2026-12-31")`: the note of that day, made if there is none. */
  minna.add("tool", { id: "diary", open: (day) => { if (/^\d{4}-\d\d-\d\d$/.test(day) && !isNaN(Date.parse(day))) diary.openDay(day); else throw new Error("a day is written 2026-12-31"); } });
}
