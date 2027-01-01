// The tasks in all notes, by day. How a task is written: see text.js.
import { tasksIn, tick } from "./text.js";

const make = (tag, name, text = "", more = {}) => Object.assign(document.createElement(tag), { className: name, textContent: text }, more);
const today = () => new Date().toLocaleDateString("sv"); // the Swedish way to write a day is the one in the notes
const plus = (day, n) => new Date(Date.parse(day) + n * 864e5).toISOString().slice(0, 10);
const plain = (text) => text
  .replace(/\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, to, as) => as ?? to.split("/").pop())
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
  .replace(/(\*\*|__|~~|==|`)(.+?)\1/g, "$2");
function say(day, now) {
  const near = { [now]: "Today", [plus(now, 1)]: "Tomorrow", [plus(now, -1)]: "Yesterday" }[day];
  if (near) return near;
  const soon = day > now && day <= plus(now, 6);
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...(soon ? { weekday: "long" } : { day: "numeric", month: "short", ...(day.slice(0, 4) !== now.slice(0, 4) && { year: "numeric" }) }) }).format(new Date(day));
}
const WHEN = [["late", "Late"], ["today", "Today"], ["coming", "Coming"], ["none", "Without a day"]];
const when = ({ day }, now) => (!day ? "none" : day < now ? "late" : day === now ? "today" : "coming");
const STEP = 200; // rows that are drawn at once

/** What is known of all notes: read once, and then only what has changed. */
function gather(minna) {
  const known = new Map(); // by the note's id: { head, tasks }
  const heard = new Set();
  let [ready, going, again, timer] = [false, false, false, undefined];
  const tell = () => {
    let n = 0;
    const now = today();
    for (const { tasks } of known.values()) for (const t of tasks) if (!t.done && t.day && t.day <= now) n++;
    if (minna.state.remembered["tasks/now"] !== n) minna.remember("tasks/now", n);
    for (const run of heard) run();
  };
  async function look() {
    if (going) return void (again = true);
    going = true;
    try {
      do {
        again = false;
        const ids = new Set(minna.notes.all.map((n) => n.id));
        for (const id of known.keys()) if (!ids.has(id)) known.delete(id);
        const others = minna.notes.all.filter((n) => known.get(n.id)?.head !== n.head);
        for (let i = 0; i < others.length; i += 500) {
          const some = others.slice(i, i + 500);
          const texts = await minna.core.read(some.map((n) => n.id));
          texts.forEach((now, j) => known.set(some[j].id, { head: some[j].head, tasks: now ? tasksIn(now.text).map((t) => ({ ...t, note: some[j].id })) : [] }));
          if (!ready) tell(); // the newest are there at once
        }
        ready = true;
        tell();
      } while (again);
    } catch (e) {
      if (!minna.signal.aborted) minna.say(`The tasks could not be read: ${e.message}`);
    }
    going = false;
  }
  const begin = () => {
    clearTimeout(timer);
    begin.done ??= minna.watch(() => minna.notes.all, () => void look());
  };
  timer = setTimeout(begin, 3000); // for the number in the column. Minna has better things to do when it starts
  let day = today();
  const clock = setInterval(() => day !== today() && ((day = today()), tell()), 30_000);
  return {
    begin,
    get ready() { return ready; },
    all: () => [...known.values()].flatMap((k) => k.tasks),
    listen: (run) => (heard.add(run), () => heard.delete(run)),
    /** Known at once, before the note has been read again. */
    ticked(task, done) {
      task.done = done;
      task.raw = task.raw.replace(/\[[ xX]\]/, done ? "[x]" : "[ ]");
      tell();
    },
    stop: () => (clearTimeout(timer), clearInterval(clock)),
  };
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

function mount(el, props, minna, book) {
  const box = el.appendChild(make("div", "tasks"));
  const kinds = make("div", "tasks-kinds seg", "", { role: "group", ariaLabel: "Which tasks" });
  const folder = make("select", "tasks-folder", "", { ariaLabel: "In the folder" });
  const word = make("input", "tasks-word", "", { type: "search", placeholder: "With the words", ariaLabel: "With the words" });
  const head = make("div", "tasks-head");
  const list = make("div", "tasks-list");
  const said = make("p", "tasks-said", "", { ariaLive: "polite" });
  head.append(kinds, folder, word);
  box.append(head, list, said);

  const key = `tasks/view/${props.sheet.id}`;
  let view = { show: "all", folder: "", ...minna.state.remembered[key] };
  let shown = STEP;
  let stay = new Set(); // ticked here just now: they stay until something else is asked for
  let last = "";
  let turn = Promise.resolve();

  function set(next) {
    view = { ...view, ...next };
    minna.remember(key, view);
    fresh();
  }
  function fresh() {
    stay = new Set();
    shown = STEP;
    list.scrollTop = 0;
    draw();
  }

  function press(task) {
    const was = { ...task };
    stay.add(task);
    book.ticked(task, !was.done);
    said.textContent = was.done ? "Not done" : "Done";
    // One after another, so that two in the same note are not in each other's way.
    turn = turn.then(async () => {
      for (let i = 0; i < 5; i++) {
        const [now] = await minna.core.read([was.note]);
        const text = now && tick(now.text, was);
        if (!text) throw new Error("somebody else has changed that line");
        if ((await minna.notes.save(now.id, text, now.head)).ok) return;
      }
      throw new Error("somebody else changes the note all the time");
    }).catch((e) => {
      if (task.done !== was.done) book.ticked(task, was.done);
      minna.say(`It was not ticked: ${e.message}`);
    });
  }

  function row(task, now) {
    const note = minna.notes.get(task.note);
    const text = plain(task.text);
    const it = make("li", "tasks-row");
    it.dataset.done = task.done;
    const tickbox = make("button", "tasks-box", "", { role: "checkbox", ariaChecked: task.done, tabIndex: -1, onclick: () => press(task) });
    tickbox.ariaLabel = [text, task.day && say(task.day, now), `in ${note.title}`].filter(Boolean).join(", ");
    const words = make("div", "tasks-text");
    const from = make("button", "tasks-note", note.title, { tabIndex: -1, title: note.folder ? `${note.folder}/${note.title}` : note.title, onclick: () => minna.run("open", note.id) });
    from.dataset.note = note.id;
    words.append(make("span", "tasks-words", text), from);
    it.append(tickbox, words);
    if (task.day) it.append(make("time", when(task, now) === "late" ? "tasks-late" : "", say(task.day, now), { dateTime: task.day, title: task.day }));
    return it;
  }
  function draw() {
    const now = today();
    const inPart = props.sheet.part && new Set(minna.notes.of(props.sheet.part).map((n) => n.id));
    const open = book.all().filter((t) => minna.notes.get(t.note) && (!inPart || inPart.has(t.note)) && (!t.done || stay.has(t) || [...stay].some((s) => s.note === t.note && s.raw === t.raw)));
    const folders = [...new Set(open.flatMap((t) => { const path = minna.notes.get(t.note).folder.split("/"); return path[0] ? path.map((_, i) => path.slice(0, i + 1).join("/")) : []; }))].sort();
    const wanted = word.value.toLowerCase().split(/\s+/).filter(Boolean);
    const some = open.filter((t) => {
      const note = minna.notes.get(t.note);
      const all = `${t.text} ${note.title} ${note.folder}`.toLowerCase();
      return (!view.folder || `${note.folder}/`.startsWith(`${view.folder}/`)) && wanted.every((w) => all.includes(w));
    });
    const by = Object.groupBy(some, (t) => when(t, now));
    const order = (a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.note < b.note ? -1 : a.note > b.note ? 1 : a.line - b.line);
    const groups = WHEN.filter(([id]) => view.show === "all" || view.show === id).map(([id, name]) => [id, name, (by[id] ?? []).sort(order)]);

    // Only when something has changed: what is drawn anew in the middle of a press is not pressed.
    const state = JSON.stringify([now, view, shown, book.ready, folders, WHEN.map(([id]) => by[id]?.length), groups.map(([, , all]) => all.slice(0, shown).map((t) => [t.note, minna.notes.get(t.note).title, t.line, t.raw]))]);
    if (state === last) return;
    last = state;
    const at = [...list.querySelectorAll(".tasks-box")].indexOf(document.activeElement);

    const count = (id) => (id === "all" ? some : (by[id] ?? [])).filter((t) => !t.done).length;
    [["all", "All"], ...WHEN].forEach(([id, name], i) => {
      const it = kinds.children[i] ?? kinds.appendChild(make("button", "", name, { onclick: () => set({ show: id }) }));
      it.ariaPressed = view.show === id;
      it.replaceChildren(name, make("span", "", ` ${count(id)}`));
    });
    folder.replaceChildren(new Option("All folders", ""), ...folders.map((f) => new Option(f)));
    if (view.folder && !folders.includes(view.folder)) folder.append(new Option(view.folder));
    folder.value = view.folder;

    let room = shown;
    const parts = groups.filter(([, , all]) => all.length).map(([id, name, all]) => {
      const part = make("section", "", "", { ariaLabel: name });
      const rows = make("ul", "");
      rows.append(...all.slice(0, room).map((t) => row(t, now)));
      room -= rows.children.length;
      if (view.show === "all") part.append(make("h3", "", name));
      part.append(rows);
      return rows.children.length ? part : "";
    });
    const left = groups.reduce((n, [, , all]) => n + all.length, 0) - (shown - room);
    if (left > 0) parts.push(make("button", "link tasks-more", `Show ${Math.min(left, STEP)} more of ${left}`, { onclick: () => ((shown += STEP), draw()) }));
    if (!parts.some(Boolean)) parts.push(empty(wanted.length || view.folder || view.show !== "all"));
    list.replaceChildren(...parts);
    const boxes = [...list.querySelectorAll(".tasks-box")];
    if (boxes.length) boxes[Math.max(0, Math.min(at, boxes.length - 1))].tabIndex = 0;
    if (at >= 0) (boxes[Math.min(at, boxes.length - 1)] ?? word).focus({ preventScroll: true });
  }
  function empty(some) {
    if (!book.ready) return make("p", "tasks-none", "Reading the notes…");
    if (some) return make("p", "tasks-none", "Nothing here.");
    const it = make("p", "tasks-none", "No tasks. Write one on a line of its own in any note, with a day last if it has one: ");
    it.append(make("code", "", `- [ ] Pay the rent ${today()}`));
    return it;
  }

  folder.onchange = () => set({ folder: folder.value });
  word.oninput = fresh;
  list.addEventListener("focusin", (e) => {
    if (!e.target.matches(".tasks-box")) return;
    list.querySelector('.tasks-box[tabindex="0"]')?.setAttribute("tabindex", "-1");
    e.target.tabIndex = 0;
  });
  list.onkeydown = (e) => {
    if (!e.target.matches(".tasks-box") || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    const boxes = [...list.querySelectorAll(".tasks-box")];
    const at = boxes.indexOf(e.target);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: boxes.length - 1 }[e.key];
    if (to === undefined && e.key !== "Enter") return;
    e.preventDefault();
    if (to === undefined) e.target.parentElement.querySelector(".tasks-note").click();
    else boxes[to]?.focus();
  };

  book.begin();
  const calm = calmly(box, draw);
  const stops = [calm.stop, book.listen(calm), minna.watch(() => [minna.notes.all, minna.notes.parts, props.sheet.part && minna.notes.of(props.sheet.part)], calm)];
  if (props.opened) requestAnimationFrame(() => word.focus({ preventScroll: true }));
  return {
    update(next) {
      const other = next.sheet.part !== props.sheet.part;
      props = next;
      if (other) fresh();
    },
    stop() {
      stops.forEach((stop) => stop());
      box.remove();
    },
  };
}

export function start(minna) {
  const book = gather(minna);
  minna.add("form", {
    id: "tasks",
    title: "Tasks",
    least: [240, 200],
    fits: (notes) => notes.length > 0,
    waits: () => minna.state.remembered["tasks/now"] ?? 0,
    mount: (el, props) => mount(el, props, minna, book),
  });
  minna.add("command", { id: "tasks", title: "Tasks", key: "Ctrl Shift o", run: () => minna.go("form:tasks") });
  return book.stop;
}
