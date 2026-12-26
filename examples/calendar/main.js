// A month with the notes on their own days. Days are text such as "2026-12-22", as in the notes.

const plus = (day, days) => new Date(Date.parse(day) + days * 864e5).toISOString().slice(0, 10);
const monday = (day) => plus(day, -((new Date(day).getUTCDay() + 6) % 7));
const say = (day, options) => new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(new Date(day));
const today = () => new Date().toLocaleDateString("sv"); // the Swedish way to write a date is the one in the notes

// The same day in another month, or its last day when it is shorter.
function months(day, by) {
  const [year, month, date] = day.split("-").map(Number);
  const last = new Date(Date.UTC(year, month + by, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + by, Math.min(date, last))).toISOString().slice(0, 10);
}

const make = (tag, name, text = "", more = {}) => Object.assign(document.createElement(tag), { className: name, textContent: text }, more);

function mount(el, props, minna) {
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
    if (small && monday(day) !== monday(today())) day = today();
    const wide = !small && w >= 640;
    box.dataset.size = w < 230 ? "day" : small ? "week" : wide ? "wide" : "month";

    const on = Map.groupBy(part ? minna.notes.of(part) : minna.notes.all, (note) => note.date);
    const first = monday(small ? day : day.slice(0, 8) + "01");
    const days = [first];
    while (days.length < 7 || (!small && (days.length % 7 || plus(days.at(-1), 1).slice(0, 7) === day.slice(0, 7)))) days.push(plus(days.at(-1), 1));
    const titles = wide ? Math.floor(((h - 90) / (days.length / 7) - 34) / 22) : 0; // how many fit in a day

    const held = box.contains(document.activeElement) && document.activeElement.dataset;
    title.replaceChildren(say(day, { month: "long" }), make("span", "", " " + day.slice(0, 4)));
    grid.replaceChildren(...days.slice(0, 7).map((it) => make("div", "calendar-name", say(it, { weekday: "short" }))), ...days.map((it) => cell(it, on.get(it) ?? [], titles)));
    list.replaceChildren(...about(on.get(day) ?? []));

    if (held?.day || arrived) grid.querySelector("[aria-pressed=true]").focus({ preventScroll: true });
    else if (held?.note) [...list.children].find((row) => row.dataset.note === held.note)?.focus({ preventScroll: true });
    arrived = false;
  }

  function cell(it, notes, titles) {
    const box = make("div", "calendar-cell");
    const count = notes.length === 1 ? "1 note" : `${notes.length || "no"} notes`;
    const press = make("button", "calendar-day", "", { tabIndex: it === day ? 0 : -1, ariaPressed: it === day, ariaLabel: `${say(it, { weekday: "long", day: "numeric", month: "long" })}, ${count}` });
    press.dataset.day = it;
    press.append(make("b", "", +it.slice(8)));
    press.onclick = () => (go(it), list.scrollIntoView({ block: "nearest" }));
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

  function row(note, name, text) {
    const it = make("button", name, text, { title: note.title, onclick: () => minna.run("open", note.id) });
    it.dataset.note = note.id;
    return it;
  }

  // The chosen day: its notes, or a way to write the first one.
  function about(notes) {
    const name = make("h3", "calendar-chosen");
    name.append(make("b", "", +day.slice(8)), make("span", "", say(day, { weekday: "long" })), make("span", "", say(day, { month: "long" })));
    if (!notes.length) return [name, make("p", "calendar-none", "Nothing on this day."), make("button", "link", "Write in the diary", { onclick: write })];
    const rows = notes.slice(0, 100).map((note) => {
      const it = row(note, "row", "");
      it.append(make("b", "", note.title), make("span", "", note.gist || note.start));
      return it;
    });
    return [name, ...rows, ...(notes.length > 100 ? [make("p", "calendar-none", `${notes.length - 100} more`)] : [])];
  }

  async function write() {
    const diary = minna.notes.all.filter((note) => note.kind === "day");
    let id = diary.find((note) => note.date === day)?.id; // it may be there, but not in the part that is shown
    if (!id) {
      // The first line names the file, and a file named by a date is what makes a note a day in the diary.
      const made = await minna.core.create(diary[0]?.folder ?? "Diary", `---\ndate: ${day}\n---\n# ${day}\n\n`);
      if (!made.ok) return minna.say("The note could not be made.");
      id = made.id;
    }
    minna.run("open", id);
    requestAnimationFrame(() => minna.run("edit")); // it writes in the note that is open, which must be there first
  }

  box.onkeydown = (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const to = { PageUp: () => months(day, -1), PageDown: () => months(day, 1), Home: today }[event.key];
    const step = event.target.dataset.day && { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    if (!to && !step) return;
    event.preventDefault();
    go(to ? to() : plus(day, step), true);
  };

  const stop = minna.watch(() => [minna.notes.all, minna.notes.parts], draw);
  return {
    update(next) { props = next; arrived ||= next.opened; draw(); },
    stop() { stop(); box.remove(); },
  };
}

export function start(minna) {
  minna.add("form", {
    id: "calendar",
    title: "Calendar",
    least: [140, 100],
    sizes: [["Today", 0, 0], ["This week", 230, 100], ["Month", 230, 280], ["Month with titles", 640, 420]],
    mount: (el, props) => mount(el, props, minna),
  });
  minna.add("command", { id: "calendar", title: "Calendar", key: "Ctrl Shift k", run: () => minna.go("form:calendar") });
}
