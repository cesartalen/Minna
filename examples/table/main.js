// Notes as rows and their properties as columns. A value is changed in the table, and written at the top of its note: see text.js.
// What is shown is a view, and views are kept in a file: see view.js.
import { isName, join, read, split, write } from "./text.js";
import { clean, cleanAll, filterOf, isFixed, lay, names, shown, TESTS, valueOf } from "./view.js";

const FILE = ".minna/data/table/views.json";
const STEP = 200; // rows that are drawn at once
const MOST = 60; // columns
const make = (tag, name, text = "", more = {}) => Object.assign(document.createElement(tag), { className: name, textContent: text }, more);
const unlinked = (text) => text.replace(/\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, to, as) => as ?? to.split("/").pop());

function mount(el, props, minna) {
  const box = el.appendChild(make("div", "table"));
  const head = box.appendChild(make("div", "table-head"));
  const how = box.appendChild(make("div", "table-how", "", { hidden: true }));
  const list = box.appendChild(make("div", "table-list"));
  const said = box.appendChild(make("p", "table-said", "", { ariaLive: "polite" }));
  const known = box.appendChild(make("datalist", "", "", { id: `table-names-${props.sheet.id}` }));
  const values = box.appendChild(make("datalist", "", "", { id: `table-values-${props.sheet.id}` }));

  const key = `table/view/${props.sheet.id}`;
  let room = STEP;
  let field; // the cell somebody writes in: { save }
  let at; // the cell that the keyboard is at: { note, column, group }
  let about = {}; // { search, ids }: the notes about some words
  let last = "";
  let pressing; // leaving a field changes something, and what is drawn anew under a press is not pressed
  let turn = Promise.resolve();

  // ------------------------------------------------------------------ the file with views

  /** `{ all, views, bad }`, where `all` is the file as it is, with whatever else is in it. */
  function parse(text) {
    try {
      const all = text?.trim() ? JSON.parse(text) : {};
      if (typeof all !== "object" || Array.isArray(all) || !Array.isArray(all.views ?? [])) throw new Error('it is not { "views": [ … ] }');
      return { all, views: cleanAll(all.views ?? []) };
    } catch (e) {
      return { all: {}, views: [], bad: e.message };
    }
  }
  const first = () => clean({ name: "All notes", columns: ["title", "folder", "date", ...names(minna.notes.all).slice(0, 3)] });
  function now() {
    const { views, bad } = parse(minna.notes.text(FILE));
    const all = views.length ? views : [first()];
    const chosen = minna.state.remembered[key];
    return { views: all, bad, i: Math.max(0, all.findIndex((v) => v.name === chosen)) };
  }
  /** One change in the file as it is now, for the view that is open. */
  function change(edit) {
    const { name } = view();
    turn = turn.then(async () => {
      for (let i = 0; i < 5; i++) {
        const [file] = await minna.core.read([FILE]);
        const { all, bad } = parse(file?.text);
        if (bad) throw new Error(`${FILE} cannot be read: ${bad}`);
        if (!all.views?.length) all.views = [first()];
        const k = cleanAll(all.views).findIndex((v) => v.name === name);
        if (k < 0) throw new Error("somebody else has taken that view away");
        const open = edit(all.views, k);
        const saved = await minna.notes.save(FILE, `${JSON.stringify(all, null, 2)}\n`, file?.head ?? 0);
        if (!saved.ok) continue;
        if (open) minna.remember(key, open);
        return;
      }
      throw new Error("somebody else changes it all the time");
    }).catch((e) => minna.say(`The view was not changed: ${e.message}`));
    return turn;
  }
  const set = (more) => change((views, k) => {
    views[k] = { ...views[k], ...more };
    for (const name of ["folder", "search", "sort", "group", "filter"]) if (!views[k][name]?.length) delete views[k][name];
  });
  const view = () => { const { views, i } = now(); return views[i]; };

  // ------------------------------------------------------------------ what is shown

  /** undefined while it is asked for. */
  function rows() {
    const { search } = view();
    const some = props.sheet.part ? minna.notes.of(props.sheet.part) : minna.notes.all;
    if (!search) return some;
    if (about.search !== search || about.of !== minna.notes.all) {
      const mine = (about = { search, of: minna.notes.all, ids: about.search === search ? about.ids : undefined });
      // Not `search`, which gives at most 50.
      minna.core.gather([search]).then(([{ core, rest }]) => {
        if (about !== mine) return;
        about.ids = new Set([...core, ...rest]);
        draw();
      }, (e) => minna.say(`Nothing could be searched for: ${e.message}`));
    }
    return about.ids && some.filter((n) => about.ids.has(n.id));
  }

  function drawHead({ views, i }) {
    const pick = make("select", "table-pick", "", { ariaLabel: "View" });
    pick.append(...views.map((v) => new Option(v.name)));
    pick.selectedIndex = i;
    pick.onchange = () => (minna.remember(key, pick.value), again());
    const open = make("button", "tool", "Change the view", { ariaExpanded: !how.hidden, onclick: () => ((how.hidden = !how.hidden), (last = ""), draw()) });
    const fresh = make("button", "tool", "New view", { onclick: async () => {
      let name;
      await change((all, k) => {
        const taken = new Set(cleanAll(all).map((v) => v.name));
        for (let n = all.length + 1; !name || taken.has(name); n++) name = `View ${n}`;
        all.push({ ...all[k], name });
        return name;
      });
      if (name) how.hidden = false;
      again();
    } });
    head.replaceChildren(pick, open, fresh);
  }
  const labelled = (name, it) => { const label = make("label", ""); label.append(make("span", "", name), it); return label; };
  const input = (value, save, more = {}) => {
    const it = make("input", "", "", { value, was: value, ...more });
    if (more.names) it.setAttribute("list", known.id);
    it.onchange = () => ((it.was = it.value), save(it.value.trim()));
    return it;
  };
  function chip(text, name, remove, more = []) {
    const it = make("span", "table-chip", text);
    it.append(...more, make("button", "", "×", { ariaLabel: `Take away ${name}`, title: "Take away", onclick: remove }));
    return it;
  }
  function drawHow({ views, i }) {
    const v = views[i];
    const columns = make("div", "table-chips", "", { role: "group", ariaLabel: "Columns" });
    columns.append(...v.columns.slice(0, MOST).map((c, k) => chip(c, c, () => set({ columns: v.columns.filter((x) => x !== c) }), k ? [make("button", "", "‹", { ariaLabel: `Move ${c} earlier`, title: "Move earlier", onclick: () => set({ columns: v.columns.toSpliced(k - 1, 2, c, v.columns[k - 1]) }) })] : [])));
    columns.append(input("", (c) => {
      if (c && !v.columns.some((x) => x.toLowerCase() === c.toLowerCase())) isName(c) ? set({ columns: [...v.columns, c] }) : minna.say("A column's name has only letters, digits, spaces, “-” and “_”.");
    }, { placeholder: "Another column", ariaLabel: "Another column", names: true }));

    const filters = make("div", "table-chips", "", { role: "group", ariaLabel: "Only notes where" });
    filters.append(...v.filter.map((f, k) => chip(filterOf(f) ? f : `${f} (not understood)`, f, () => set({ filter: v.filter.filter((_, j) => j !== k) }))));
    const [column, test, value] = [make("input", "", "", { was: "", placeholder: "Column", ariaLabel: "Column to look at" }), make("select", "", "", { ariaLabel: "Condition" }), make("input", "", "", { was: "", placeholder: "Value", ariaLabel: "Value" })];
    column.setAttribute("list", known.id);
    test.append(...TESTS.map((t) => new Option(t)));
    test.was = test.value;
    test.onchange = () => (value.hidden = test.value.endsWith("empty"));
    const more = make("form", "table-more");
    more.onsubmit = (e) => {
      e.preventDefault();
      if (!column.value.trim()) return;
      for (const it of [column, test, value]) it.was = it.value; // it is not half written any more
      set({ filter: [...v.filter, `${column.value.trim()} ${test.value}${value.hidden ? "" : ` ${value.value.trim()}`}`] });
    };
    more.append(column, test, value, make("button", "tool", "Add"));
    filters.append(more);

    const folders = [...new Set(minna.notes.all.flatMap((n) => { const path = n.folder.split("/"); return path[0] ? path.map((_, k) => path.slice(0, k + 1).join("/")) : []; }))].sort();
    const folder = make("select", "");
    folder.append(new Option("All folders", ""), ...folders.map((f) => new Option(f)));
    if (v.folder && !folders.includes(v.folder)) folder.append(new Option(v.folder));
    folder.value = v.folder;
    folder.onchange = () => set({ folder: folder.value });

    how.replaceChildren(
      labelled("Name", input(v.name, async (name) => {
        if (!name || views.some((x) => x.name === name)) return name !== v.name && minna.say(name ? "There is a view with that name already." : "A view must have a name.");
        await change((all, k) => ((all[k] = { ...all[k], name }), name));
      })),
      ...(props.sheet.part ? [] : [labelled("Folder", folder)]),
      labelled("About the words", input(v.search, (search) => set({ search }))),
      labelled("Group by", input(v.group, (group) => set({ group }), { names: true })),
      labelledGroup("Columns", columns),
      labelledGroup("Only where", filters),
      ...(views.length > 1 ? [make("button", "link table-remove", "Remove this view", { onclick: () => change((all, k) => void all.splice(k, 1)) })] : []),
    );
  }
  const fields = () => [...how.querySelectorAll("input, select, button")];
  const called = (it) => it.ariaLabel || it.closest("label")?.firstChild.textContent || it.textContent;
  /** Somebody else may change the file while one writes here. What is half written, and the caret in it, is there also when all is drawn anew. */
  function drawHowAgain(state) {
    const { name } = state.views[state.i];
    const at = fields().indexOf(document.activeElement);
    const old = how.dataset.view === name ? fields() : [];
    how.dataset.view = name;
    drawHow(state);
    const now = fields();
    for (const was of old.filter((it) => it.was !== undefined && it.value !== it.was)) {
      const it = now.find((x) => called(x) === called(was));
      if (!it) continue;
      it.value = was.value;
      if (it.localName === "select") it.onchange();
    }
    if (at < 0) return;
    const was = old[at];
    const it = was && now.find((x) => called(x) === called(was)) || now[at];
    it?.focus();
    if (was?.localName === "input" && it?.localName === "input") it.setSelectionRange(was.selectionStart, was.selectionEnd);
  }
  const labelledGroup = (name, it) => { const row = make("div", "table-wide"); row.append(make("span", "", name), it); return row; };

  function drawTable(v, groups) {
    const table = make("table", "", "", { role: "grid", ariaLabel: v.name });
    const row = table.createTHead().insertRow();
    for (const column of v.columns) {
      const th = row.appendChild(make("th", "", "", { scope: "col" }));
      const [up, down] = [v.sort.toLowerCase() === column.toLowerCase(), v.sort.toLowerCase() === `-${column.toLowerCase()}`];
      if (up || down) th.ariaSort = up ? "ascending" : "descending";
      th.append(make("button", "", `${column}${up ? " ↑" : down ? " ↓" : ""}`, { ariaLabel: column, title: up ? "Turn the order round" : down ? "No order" : "Sort by this", onclick: () => set({ sort: up ? `-${column}` : down ? "" : column }) }));
      th.firstChild.dataset.sort = column;
    }
    let left = room;
    for (const { name, notes } of groups) {
      if (left <= 0) break;
      const body = table.createTBody();
      if (name) {
        const th = make("th", "table-group", unlinked(name), { colSpan: v.columns.length, scope: "rowgroup" });
        th.append(make("span", "", ` ${notes.length}`));
        body.insertRow().append(th);
      }
      for (const note of notes.slice(0, left)) {
        const tr = body.insertRow();
        for (const column of v.columns) {
          const value = shown(valueOf(note, column));
          const td = tr.insertCell();
          td.tabIndex = -1;
          td.setAttribute("role", "gridcell");
          Object.assign(td.dataset, { column, id: note.id, group: name });
          if (column.toLowerCase() === "title") td.append(Object.assign(make("button", "table-title", value, { tabIndex: -1, title: value, onclick: () => minna.run("open", note.id) })));
          else td.append(make("div", "", unlinked(value), { title: value }));
          if (column.toLowerCase() === "title") td.firstChild.dataset.note = note.id;
          td.ariaReadOnly = isFixed(column);
        }
      }
      left -= notes.length;
    }
    return table;
  }

  function draw() {
    if (field || pressing) return;
    const state = now();
    const whole = state.views[state.i];
    const v = { ...whole, columns: whole.columns.slice(0, MOST) };
    const some = rows();
    const groups = some && lay(some, v);
    const count = groups?.reduce((n, g) => n + g.notes.length, 0) ?? 0;
    // Only when something has changed: what is drawn anew in the middle of a press is not pressed.
    let left = room;
    const seen = groups?.map((g) => { const part = g.notes.slice(0, Math.max(0, left)).map((n) => [n.id, ...v.columns.map((c) => valueOf(n, c))]); left -= g.notes.length; return [g.name, g.notes.length, part]; });
    const signs = JSON.stringify([state, how.hidden, room, props.sheet.part, seen]);
    if (signs === last) return;
    last = signs;
    const focus = document.activeElement;
    const [held, sorted] = [focus?.closest?.(".table-list td"), focus?.dataset?.sort];
    const [x, y] = [list.scrollLeft, list.scrollTop];

    drawHead(state);
    if (!how.hidden) drawHowAgain(state);
    known.replaceChildren(...[...new Set(["title", "folder", "date", "words", ...names(minna.notes.all)])].slice(0, 200).map((n) => new Option(n)));
    const parts = [];
    if (state.bad) parts.push(make("p", "table-none", `${FILE} cannot be read, so all notes are shown: ${state.bad}`));
    if (whole.columns.length > MOST) parts.push(make("p", "table-none", `The view has ${whole.columns.length.toLocaleString("en")} columns, and the first ${MOST} are shown.`));
    if (!groups) parts.push(make("p", "table-none", "Looking…"));
    else if (!count) parts.push(make("p", "table-none", "No notes are like that."));
    else parts.push(drawTable(v, groups));
    if (count > room) parts.push(make("button", "link table-show", `Show ${Math.min(count - room, STEP)} more of ${count - room}`, { onclick: () => ((room += STEP), draw()) }));
    if (groups) said.textContent = `${v.name}: ${count === 1 ? "one note" : `${count} notes`}`;
    list.replaceChildren(...parts);
    list.scrollTo(x, y);
    const cells = [...list.querySelectorAll("td")];
    const same = at && (cells.find((c) => c.dataset.id === at.id && c.dataset.column === at.column && c.dataset.group === at.group) ?? cells.find((c) => c.dataset.id === at.id && c.dataset.column === at.column));
    if (cells.length) (same ?? cells[0]).tabIndex = 0;
    if (held) (same ?? cells[0] ?? head.firstChild).focus();
    else if (sorted) list.querySelector(`[data-sort="${CSS.escape(sorted)}"]`)?.focus();
  }
  const again = () => {
    room = STEP;
    at = undefined;
    list.scrollTo(0, 0);
    draw();
  };

  // ------------------------------------------------------------------ a value

  function open(td) {
    const { id, column } = td.dataset;
    if (field || isFixed(column) || !minna.notes.get(id)) return;
    const mine = (field = {});
    const all = minna.notes.all.map((n) => valueOf(n, column)).filter((v) => v.length);
    values.replaceChildren(...[...new Set(all.flat())].slice(0, 50).map((v) => new Option(v)));
    // One can write at once. What is in the file comes a moment later, and is the same but for signs that a table does not show.
    const told = valueOf(minna.notes.get(id), column);
    let start = Array.isArray(told) ? join(told) : told;
    let [was, many] = [];
    const it = make("input", "table-field", "", { value: start, ariaLabel: `${column} of ${minna.notes.get(id).title}` });
    const ready = minna.core.read([id]).then(([from]) => {
      was = read(from?.text ?? "", column) ?? "";
      // A cell without a value gets a list when most of the others have one.
      many = Array.isArray(was) || (!was && all.filter(Array.isArray).length > all.length / 2);
      if (many) it.title = "Several, with a comma between them";
      else it.setAttribute("list", values.id);
      const real = Array.isArray(was) ? join(was) : was;
      if (real === start) return;
      const untouched = it.value === start;
      it.value = start ? it.value.replace(start, () => real) : it.value || real;
      if (untouched && field === mine) it.select();
      start = real;
    });
    ready.catch(() => {}); // it is told when something is saved
    let done = false;
    mine.save = () => {
      if (done) return turn;
      done = true;
      turn = turn.then(async () => {
        await ready;
        if (it.value === start) return;
        const value = many ? split(it.value) : it.value;
        for (let i = 0; i < 5; i++) {
          const [note] = await minna.core.read([id]);
          if (!note) throw new Error("the note is gone");
          if (JSON.stringify(read(note.text, column) ?? "") !== JSON.stringify(was)) throw new Error(`somebody else has set it to “${shown(read(note.text, column) ?? "")}”`);
          const text = write(note.text, column, value);
          if (text === note.text || (await minna.notes.save(note.id, text, note.head)).ok) return;
        }
        throw new Error("somebody else changes the note all the time");
      }).catch((e) => void minna.say(`${column} was not changed to “${it.value}”: ${e.message}`));
      return turn;
    };
    const close = async (focus) => {
      if (field !== mine) return;
      const saved = mine.save();
      field = undefined;
      last = "";
      td.replaceChildren(make("div", "", unlinked(it.value)));
      if (focus) td.focus();
      await saved;
      last = "";
      draw();
    };
    it.onkeydown = (e) => {
      if (e.isComposing || !["Enter", "Escape"].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") it.value = start;
      void close(true);
    };
    it.onblur = () => document.hasFocus() && void close(false);
    td.replaceChildren(it);
    it.focus();
    it.select();
  }
  list.addEventListener("focusin", (e) => {
    const td = e.target.closest("td");
    if (!td) return;
    list.querySelector('td[tabindex="0"]')?.setAttribute("tabindex", "-1");
    td.tabIndex = 0;
    at = { ...td.dataset };
  });
  list.addEventListener("click", (e) => {
    const td = e.target.closest("td");
    if (td && !e.target.closest("button, input")) void open(td);
  });
  list.onkeydown = (e) => {
    const td = e.target;
    if (!td.matches("td") || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (e.key === "Enter") td.querySelector("button") ? td.querySelector("button").click() : void open(td);
    else {
      const trs = [...list.querySelectorAll("tr:has(td)")];
      const tr = td.parentElement;
      const down = { ArrowDown: 1, ArrowUp: -1, PageDown: 15, PageUp: -15 }[e.key];
      const aside = { ArrowRight: td.nextElementSibling, ArrowLeft: td.previousElementSibling, Home: tr.firstElementChild, End: tr.lastElementChild };
      if (!down && !(e.key in aside)) return;
      const to = down ? trs[Math.max(0, Math.min(trs.length - 1, trs.indexOf(tr) + down))].cells[td.cellIndex] : aside[e.key];
      to?.focus();
    }
    e.preventDefault();
  };

  const release = () => { const mine = pressing; if (mine) setTimeout(() => pressing === mine && ((pressing = undefined), draw())); }; // the next press may have begun
  box.addEventListener("pointerdown", () => (pressing = {}), true);
  addEventListener("pointerup", release);
  addEventListener("pointercancel", release);

  const stop = minna.watch(() => [minna.notes.all, minna.notes.parts, minna.notes.text(FILE), minna.state.remembered[key], props.sheet.part && minna.notes.of(props.sheet.part)], draw);
  const staying = minna.leaving(() => field?.save());
  if (props.opened) requestAnimationFrame(() => requestAnimationFrame(() => list.querySelector('td[tabindex="0"]')?.focus({ preventScroll: true })));
  return {
    update(next) {
      const other = next.sheet.part !== props.sheet.part;
      props = next;
      if (other) again();
    },
    stop() {
      stop();
      staying();
      removeEventListener("pointerup", release);
      removeEventListener("pointercancel", release);
      void field?.save();
      field = { save() {} }; // nothing is drawn any more
      box.remove();
    },
  };
}

export function start(minna) {
  minna.add("form", {
    id: "table",
    title: "Table",
    least: [260, 200],
    fits: (notes) => notes.length > 0,
    mount: (el, props) => mount(el, props, minna),
  });
  minna.add("command", { id: "table", title: "Table", key: "Ctrl Shift l", run: () => minna.go("form:table") });
}
