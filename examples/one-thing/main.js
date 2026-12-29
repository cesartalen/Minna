// Another window: one note, or one form of any plugin, and a line below it. Everything else is a press on "g" away.
// Where one is, is always minna.state.page: "note:<id>", "file:<path>", "form:<id>" and "piece:yours" are what they say, "part:<id>"
// is the newest note of that part, and anything else the newest of all.

const make = (tag, name, text = "", more = {}) => Object.assign(document.createElement(tag), { className: name && `one-thing-${name}`, textContent: text }, more);
const button = (text, onclick, key) => {
  const it = make("button", "do", text, { onclick, onmousedown: (e) => e.preventDefault() });
  if (key) it.append(make("kbd", "", key));
  return it;
};
const plain = (text) => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
// Those of Minna's that need a part, a note or a file. A plugin's have a page of their own.
const NOT_ALONE = new Set(["list", "newspaper", "phrasebook", "year", "note", "file", "write", "here"]);

export function start(minna) {
  const { notes, files, state } = minna;
  const kind = () => state.page.split(":")[0], ref = () => state.page.slice(kind().length + 1);
  // The notes that one goes through: of a part, those that were chosen, or all.
  const kept = () => state.remembered["one-thing/pile"] ?? {};
  function pile() {
    const { part, title, chosen } = kind() === "part" ? { part: ref() } : kept();
    const its = notes.parts.find((p) => p.id === part);
    if (its) return { part, title: its.title, notes: notes.of(part) };
    if (chosen) return { title, notes: chosen.flatMap((id) => notes.get(id) ?? []) };
    if (notes.here.length === notes.parts.length) return { title: "Everything", notes: notes.all };
    const here = new Set(notes.here.flatMap((p) => notes.of(p.id)));
    return { title: "Everything here", notes: notes.all.filter((n) => here.has(n)) };
  }
  const alone = () => /^(note|file|form|piece)$/.test(kind());
  const note = () => (kind() === "note" ? notes.get(ref()) : alone() ? undefined : pile().notes[0]);
  /** A pile, from its newest note. */
  function take(next, page) {
    minna.remember("one-thing/pile", next);
    minna.go(page);
  }
  function step(by) {
    const now = note(), all = pile().notes, at = all.indexOf(now);
    if (!now) return;
    const next = all[at + by];
    if (!next) return minna.say(at < 0 ? "This note is not among those you go through" : by > 0 ? "That was the last one" : "This is the first one");
    if (kind() === "part") minna.remember("one-thing/pile", { part: ref() });
    minna.go(`note:${next.id}`);
  }

  // ------------------------------------------------------------------ where to go

  let choosing; // closes it
  function places() {
    const go = (title, page, more) => ({ title, more, run: () => minna.go(page) });
    const { pick, arrangement } = state;
    const all = [
      ...(pick?.notes.length ? [{ title: `Read “${pick.label}”`, more: `${pick.notes.length}, chosen now`, run: () => take({ title: pick.label, chosen: pick.notes.slice(0, 1000) }, `note:${pick.notes[0]}`) }] : []),
      { title: "Everything", more: "newest first", run: () => take(null, "today") },
      ...notes.here.map((p) => ({ title: p.title, more: `${notes.of(p.id).length} notes`, run: () => take({ part: p.id }, `part:${p.id}`) })),
      ...minna.list("form").filter((f) => f.title && !NOT_ALONE.has(f.id)).map((f) => go(f.title, `form:${f.id}`, "page")),
      ...(arrangement.spaces ?? []).filter((s) => s.id !== arrangement.space).map((s) => ({ title: s.name, more: "space", run: () => minna.run("space", s.id) })),
    ];
    const own = ["find", "write", "undo", "redo", "yours", "agent", "settings", "help"].flatMap((id) => minna.get("command", id) ?? []);
    const theirs = minna.list("command").filter((c) => [c.at].flat().some((at) => at === "bar" || at === "page"));
    for (const c of new Set([...own, ...theirs])) all.push({ title: c.title, more: (c.key ?? "").replace(/\b[a-z]$/, (k) => k.toUpperCase()), run: () => c.run() });
    all.push({ title: "Back to Minna's own window", more: "turn this off", run: () => minna.run("settings", "one-thing") });
    return all;
  }
  function choose(room) {
    if (choosing) return choosing();
    const from = document.activeElement, all = places();
    const box = room.appendChild(make("div", "choose"));
    const field = box.appendChild(make("input", "", "", { type: "text", placeholder: "Where to?", role: "combobox", ariaLabel: "Where to?", ariaExpanded: "true", autocomplete: "off", spellcheck: false }));
    const list = box.appendChild(make("div", "list", "", { role: "listbox", id: "one-thing-list", ariaLabel: "Places" }));
    field.setAttribute("aria-controls", list.id);
    let some = [], at = 0;
    const close = (choosing = (back = true) => {
      choosing = undefined;
      box.remove();
      if (back && from.isConnected) from.focus({ preventScroll: true });
    });
    const go = (it) => (close(), it?.run());
    const mark = () => {
      [...list.children].forEach((row, i) => (row.ariaSelected = String(i === at)));
      list.children[at]?.scrollIntoView({ block: "nearest" });
      field.setAttribute("aria-activedescendant", list.children[at]?.id ?? "");
    };
    const draw = () => {
      const words = plain(field.value).split(/\s+/).filter(Boolean), begins = (it) => plain(it.title).startsWith(words[0] ?? "");
      some = all.filter((it) => words.every((w) => ` ${plain(it.title)}`.includes(` ${w}`))).sort((a, b) => begins(b) - begins(a));
      if (words.length) some.push({ title: `Find “${field.value.trim()}”`, more: "in the notes", run: () => find(field.value.trim()) });
      at = 0;
      list.replaceChildren(...some.map((it, i) => {
        const row = make("div", "row", it.title, { role: "option", id: `one-thing-${i}`, onclick: () => go(it) });
        row.append(make("small", "", it.more ?? ""));
        return row;
      }));
      mark();
    };
    field.oninput = draw;
    box.onmousedown = (e) => e.target !== field && e.preventDefault(); // the keyboard stays in the field
    box.onkeydown = (e) => {
      const by = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key];
      if (e.isComposing || (!by && !/^(Enter|Escape|Tab)$/.test(e.key))) return;
      e.preventDefault();
      if (by) (at = Math.max(0, Math.min(some.length - 1, at + by))), mark();
      else if (e.key === "Enter") go(some[at]);
      else close();
    };
    field.onblur = () => queueMicrotask(() => choosing === close && document.hasFocus() && close(false));
    draw();
    field.focus();
  }
  /** Minna's own search, with the words that were written. */
  function find(words) {
    minna.run("find");
    requestAnimationFrame(() => {
      const field = document.querySelector("#find");
      if (!field) return;
      field.value = words;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  // ------------------------------------------------------------------ the window

  minna.add("piece", { id: "shell", title: "One thing at a time", mount(el) {
    const room = el.appendChild(make("div", "room"));
    const stage = room.appendChild(make("main", "stage", "", { tabIndex: -1 }));
    const foot = room.appendChild(make("nav", "foot", "", { ariaLabel: "Where you are" }));
    const where = make("span", "where"), bar = make("span", "bar"), forth = make("span", "forth"), chosen = button("", () => places()[0].run());
    const older = button("›", () => step(1)), newer = button("‹", () => step(-1));
    [newer.ariaLabel, older.ariaLabel] = [newer.title, older.title] = ["Newer note (K)", "Older note (J)"];
    forth.append(newer, older);
    foot.append(button("Go to", () => choose(room), "G"), where, forth, chosen, bar, button("New", () => minna.run("write"), "N"));

    // Out of a field by Escape, and then all keys lead somewhere again.
    stage.addEventListener("keydown", (e) => e.key === "Escape" && !e.defaultPrevented && !e.isComposing && e.target.matches("input, textarea, select") && setTimeout(() => stage.focus({ preventScroll: true })));

    let now, shown = "", moved = false;
    function show([what, id, there]) {
      const key = `${what}:${id}`;
      if (key === shown && there && now) return now.update(props(true));
      const again = moved;
      [shown, moved] = [key, false];
      if (again) return now?.update(props(false)); // the same view, whose note has another name
      now?.stop();
      now = undefined;
      stage.replaceChildren();
      if (!there) {
        stage.append(make("p", "none", what === "note" ? "Nothing is written here yet." : "This is not here any more. What it belongs to may be turned off."), button("Go somewhere else", () => choose(room), "G"));
        return stage.focus({ preventScroll: true });
      }
      const view = stage.appendChild(make("div", "view"));
      now = minna.show(what === "piece" ? "piece" : "form", what === "piece" || what === "form" ? id : what, view, props(true));
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body || shown !== key) return;
        (view.querySelector("[tabindex='0'], button, input") ?? stage).focus({ preventScroll: true });
      });
    }
    function props(opened) {
      const [, what, id] = /^(\w+):([^]*)$/.exec(shown), { given } = state.remembered;
      const sheet = what === "note" || what === "file" ? { id: "one-thing", form: what, note: id, data: what === "file" ? given : undefined } : { id: shown, form: id, data: given };
      return { sheet, w: stage.clientWidth, h: stage.clientHeight, opened, onclose: () => minna.go(null), onmoved: (to) => { moved = true; minna.go(`note:${to}`); } };
    }
    const size = new ResizeObserver(() => now?.update(props(false)));
    size.observe(stage);
    const extras = new Map();
    const stops = [
      minna.watch(() => {
        if (kind() === "form") return ["form", ref(), !!minna.get("form", ref()), state.remembered.given];
        if (kind() === "piece") return ["piece", ref(), !!minna.get("piece", ref())];
        if (kind() === "file") return ["file", ref(), !!files.get(ref()), state.remembered.given];
        // A note that was removed says so itself, and how to get it back.
        return ["note", note()?.id ?? (kind() === "note" ? ref() : ""), kind() === "note" || !!note()];
      }, show),
      minna.watch(() => [note(), pile(), state.pick], ([note, { title, notes }, pick]) => {
        const at = notes.indexOf(note);
        where.textContent = note ? `${title}${at < 0 ? "" : `, ${at + 1} of ${notes.length}`}` : "";
        forth.hidden = !note;
        newer.disabled = at < 1;
        older.disabled = at < 0 || at === notes.length - 1;
        chosen.hidden = !pick?.notes.length;
        if (pick) chosen.textContent = `Read “${pick.label.slice(0, 30)}” (${pick.notes.length})`;
      }),
      minna.watch(() => minna.list("extra").filter((x) => x.at === "bar").map((x) => x.id), (ids) => {
        for (const [id, x] of extras) if (!ids.includes(id)) x.stop(), x.el.remove(), extras.delete(id);
        for (const id of ids) {
          if (extras.has(id)) continue;
          const el = bar.appendChild(make("span", "extra")), { stop } = minna.show("extra", id, el, {});
          extras.set(id, { el, stop });
        }
      }),
      minna.add("command", { id: "go", title: "Go to a part, a page or a command", key: "g or Ctrl k", run: () => choose(room) }),
    ];
    return { stop() {
      stops.forEach((stop) => stop());
      choosing?.(false);
      size.disconnect();
      now?.stop();
      extras.forEach((x) => x.stop());
      room.remove();
    } };
  } });

  const write = minna.get("command", "write"), edit = minna.get("command", "edit");
  minna.add("command", { id: "open", title: "Open a note", run: (id) => {
    const it = notes.get(id), file = !it && files.get(`${id}`), at = /#([^#/]+)$/.exec(id)?.[1];
    if (it) minna.go(`note:${it.id}`);
    else if (file) minna.go(`file:${file.id}`, at ? { place: at } : null);
  } });
  minna.add("command", { ...edit, run: (id) => (id ?? note()?.id) && edit.run(id ?? note().id) });
  minna.add("command", { ...write, run: (about) => write.run(about || (alone() && kind() !== "note" ? "" : pile().part)) });
  minna.add("command", { id: "yours", title: "Make it yours", run: () => minna.go(state.page === "piece:yours" ? null : "piece:yours") });
  minna.add("command", { id: "back", title: "Back", key: "Escape", run() {
    if (document.querySelector("[popover=auto]:popover-open")) return; // the browser closes it
    if (state.pick) minna.choose(null);
    else minna.go(null);
  } });
  minna.add("command", { id: "older", title: "The older note", key: "j or ArrowRight", run: () => step(1) });
  minna.add("command", { id: "newer", title: "The newer note", key: "k or ArrowLeft", run: () => step(-1) });
}
