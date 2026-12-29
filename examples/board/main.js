// Any note as a board. The note is all there is: what is done here is written in its text, see text.js.
import { add, addColumn, find, move, read, tick, where, write } from "./text.js";

const MOST = 100; // cards of a column that are drawn at first
const make = (tag, name, text = "", more = {}) => Object.assign(document.createElement(tag), { className: name, textContent: text }, more);
/** As one reads it, without the signs of Markdown. */
const plain = (text) => text
  .replace(/\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, to, as) => as ?? to.split("/").pop())
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
  .replace(/(\*\*|__|~~|==|`)(.+?)\1/g, "$2")
  .replace(/(^|[^\w*])\*([^*\s][^*]*)\*(?!\w)/g, "$1$2");

function mount(el, props, minna) {
  const box = el.appendChild(make("div", "board"));
  const said = make("p", "board-said", "", { ariaLive: "polite" });
  const fields = new Set(); // what somebody writes in, and those that are on their way to the note: { save }
  let held = false; // a card is being pulled
  let pressing; // leaving a field changes something, and what is drawn anew under a press is not pressed: { asked, focus }
  let on; // the card that the keyboard is at, by its key
  let more = new Set(); // columns that are shown whole
  let turn = Promise.resolve();
  const newer = new Map(); // the keys of cards as they are drawn, when a change has given them other ones
  const latest = (key) => newer.get(key) ?? key;
  let newKey; // [from, to]: another key that a change will have given, once it is saved
  let waiting = 0; // changes that are on their way
  let written; // the note as it was last written here, until it is drawn
  let back = false; // the keyboard goes back to the card when all is drawn
  const asked = () => props.sheet.note ?? props.sheet.data?.note ?? "";
  let shownNote = asked(); // the note that is shown, as the props may be the same object with something else in it
  const note = () => minna.notes.get(asked());

  /** One change in the text as it is now. Others may be first, and then it is made again in theirs. Answers whether it is saved. */
  const change = (edit) => {
    const id = note()?.id ?? asked();
    waiting++;
    turn = turn.then(async () => {
      for (let i = 0; i < 5; i++) {
        newKey = undefined;
        const [now] = await minna.core.read([id]);
        if (!now) throw new Error("it is gone");
        const text = edit(now.text);
        if (text === now.text) return true;
        if (!(await minna.notes.save(id, text, now.head)).ok) continue;
        const renamed = newKey ? new Map([newKey]) : pairs(now.text, text);
        const had = new Set(newer.values());
        for (const [old, key] of newer) if (renamed.has(key)) newer.set(old, renamed.get(key));
        for (const [from, to] of renamed) if (!had.has(from) && !newer.has(from)) newer.set(from, to);
        written = text;
        return true;
      }
      throw new Error("somebody else changes it all the time");
    }).catch((e) => void minna.say(`The note was not changed: ${e.message}`)).finally(() => waiting--);
    return turn;
  };
  /** Cards that have another key, though they are where they were: the one that was written in, and its equals. */
  const pairs = (a, b) => {
    const [was, now] = [a, b].map((text) => read(text).columns.flatMap((c) => c.cards));
    return new Map(was.length === now.length ? was.map((c, i) => [c.key, now[i].key]).filter(([x, y]) => x !== y) : []);
  };
  const there = (text, key) => {
    if (!find(read(text), key)) throw new Error("somebody else has changed that card");
  };

  // ------------------------------------------------------------------ moving

  /** `next` is the key of the card it comes before. */
  async function put(drawn, to, next, focus = true) {
    const { title } = read(minna.notes.text(note().id)).columns[to];
    const ok = await change((text) => {
      const key = latest(drawn);
      there(text, key);
      const { columns } = read(text);
      const now = where(columns, to, title);
      if (now < 0) throw new Error("that column is gone");
      return moved(text, key, now, next === undefined ? next : latest(next));
    });
    draw(ok && focus);
  }
  /** One step aside or down from where the card is now, so that two quick presses are two steps. */
  async function nudge(drawn, aside, down) {
    const ok = await change((text) => {
      const key = latest(drawn);
      there(text, key);
      const { columns } = read(text);
      const at = columns.findIndex((c) => c.cards.some((x) => x.key === key));
      const { cards } = columns[at];
      const k = cards.findIndex((x) => x.key === key);
      if (aside) return columns[at + aside] ? moved(text, key, at + aside, columns[at + aside].cards[k]?.key) : text;
      return cards[k + down] ? moved(text, key, at, cards[down < 0 ? k - 1 : k + 2]?.key) : text;
    });
    draw(ok);
  }
  function moved(text, key, now, next) {
    const { title } = read(text).columns[now];
    const after = move(text, key, now, next);
    // The same card has another key when it has another place among its equals, or is further in.
    const cards = read(after).columns[now].cards;
    const i = next === undefined ? cards.length - 1 : cards.findIndex((c) => c.key === next) - 1;
    on = (cards[i] ?? cards.at(-1)).key;
    newKey = [key, on];
    said.textContent = `Moved to ${title || "the top"}, ${(i < 0 ? cards.length - 1 : i) + 1} of ${cards.length}`;
    return after;
  }

  function pull(e, card, key) {
    if (e.button || !e.isPrimary || fields.size || e.target.closest("button, textarea")) return;
    e.preventDefault(); // or Minna would pull it, or the browser choose text
    const [x, y] = [e.clientX, e.clientY];
    const touch = e.pointerType === "touch";
    const over = new AbortController();
    const { signal } = over;
    const line = make("div", "board-place");
    let [ghost, last, target, frame] = [undefined, e, undefined, 0];
    const begin = () => {
      if (!card.isConnected) return end();
      held = true;
      ghost = card.cloneNode(true);
      ghost.classList.add("board-ghost");
      ghost.style.width = `${card.offsetWidth}px`;
      card.classList.add("board-held");
      box.append(ghost);
      run();
    };
    const timer = touch && setTimeout(begin, 350);
    const run = () => {
      const all = box.getBoundingClientRect();
      const size = all.width / box.offsetWidth; // the text may be larger, and the sheet may lie on a wall that is made smaller
      ghost.style.translate = `${(last.clientX - all.left) / size - 20}px ${(last.clientY - all.top) / size - 20}px`;
      // Near an edge there is more to see.
      const near = (at, from, to) => (at < from + 40 ? -1 : at > to - 40 ? 1 : 0) * 9;
      const row = box.querySelector(".board-columns");
      const { left, right } = row.getBoundingClientRect();
      row.scrollLeft += near(last.clientX, left, right);
      const columns = [...row.querySelectorAll(".board-column")];
      const far = (c) => { const r = c.getBoundingClientRect(); return Math.max(r.left - last.clientX, last.clientX - r.right, 0); };
      const column = columns.reduce((a, b) => (far(b) < far(a) ? b : a));
      const list = column.querySelector(".board-cards");
      const { top, bottom } = list.getBoundingClientRect();
      list.scrollTop += near(last.clientY, top, bottom);
      const cards = [...list.querySelectorAll(".board-card:not(.board-held)")];
      const next = cards.find((c) => { const r = c.getBoundingClientRect(); return last.clientY < r.top + r.height / 2; });
      // Not all of a long column is drawn, and what is put last there comes before the first that is not.
      target = { to: Number(column.dataset.at), next: next?.dataset.key ?? list.dataset.next };
      const li = next?.parentElement ?? null;
      if (line.parentElement !== list || line.nextElementSibling !== li) list.insertBefore(line, li);
      frame = requestAnimationFrame(run);
    };
    const end = (ok = false) => {
      over.abort();
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      if (!ghost) return;
      held = false;
      ghost.remove();
      line.remove();
      card.classList.remove("board-held");
      if (ok && target) void put(key, target.to, target.next);
      else draw();
    };
    addEventListener("pointermove", (now) => {
      if (now.pointerId !== e.pointerId) return;
      last = now;
      if (ghost || Math.hypot(now.clientX - x, now.clientY - y) < 6) return;
      if (touch) end(); // it is scrolled
      else begin();
    }, { signal });
    addEventListener("pointerup", (now) => now.pointerId === e.pointerId && end(true), { signal });
    addEventListener("pointercancel", () => end(), { signal });
    addEventListener("blur", () => end(), { signal });
    addEventListener("touchmove", (now) => ghost && now.preventDefault(), { signal, passive: false });
    addEventListener("contextmenu", (now) => touch && now.preventDefault(), { signal });
    addEventListener("keydown", (now) => {
      if (now.key !== "Escape" || !ghost) return;
      now.preventDefault();
      now.stopImmediatePropagation();
      end();
    }, { signal, capture: true });
    gone = end;
  }
  let gone = () => {};

  // ------------------------------------------------------------------ writing

  /** A field in the place of a card, or below the last one when it is new. */
  function open(place, column, at, card) {
    const text = make("textarea", "board-field", "", { value: card?.text ?? "", rows: 1, ariaLabel: card ? "The words of the card" : `A new card in ${column.title || "the list"}` });
    const form = make("div", "board-write");
    form.append(text);
    let saving;
    /** Answers whether the words are safe. Asked again meanwhile it is the same answer, and no words are changed until then. */
    const save = () => (saving ??= keep().then((ok) => (ok || (saving = undefined), (text.readOnly = !!ok), ok)));
    const keep = async () => {
      const words = text.value;
      text.readOnly = true;
      const { title } = column;
      if (!note()) {
        // The note is gone, and the words are not.
        if (words.trim() && words !== card?.text) {
          await minna.notes.create(`# Words for a board\n\n${words}\n`);
          minna.say("The note was removed meanwhile, so what you wrote is in a note of its own.");
        }
        return true;
      }
      if (words === (card?.text ?? "") || (!card && !words.trim())) return true;
      return change((now) => {
        const { columns } = read(now);
        const to = Math.max(0, where(columns, at, title));
        if (card && find({ columns }, latest(card.key))) return write(now, latest(card.key), words);
        if (!words.trim()) return minna.say("Somebody else changed that card, so it stays."), now;
        // Somebody else has changed it, or taken it away. Theirs stays, and these words are a card of their own.
        if (card) minna.say("Somebody else changed that card too, so what you wrote is a card of its own.");
        return add(now, to, words);
      });
    };
    const close = async (then) => {
      const at = [...box.querySelectorAll(".board-column")].findIndex((c) => c.contains(form));
      const k = [...(form.closest(".board-cards")?.querySelectorAll(".board-card, .board-write") ?? [])].indexOf(form);
      if (!(await save())) return void text.focus(); // the words stay where they are
      if (!fields.delete(mine)) return;
      const { columns } = read(written ?? minna.notes.text(note()?.id ?? "") ?? "");
      back = then === "card";
      if (fields.size || pressing) {
        // Somebody writes in another, or is about to, and that stays as it is. All is drawn anew after it, and until then this is a card.
        const its = columns[at]?.cards ?? [];
        const i = card ? its.findIndex((c) => c.key === latest(card.key)) : text.value.trim() ? its.length - 1 : -1;
        if (its[i]) form.parentElement.replaceWith(one(its[i], columns, at, i));
        else form.parentElement.remove();
      }
      if (fields.size) return;
      on = columns[at]?.cards[Math.min(k, columns[at].cards.length - 1)]?.key;
      draw(back);
    };
    if (card) {
      // For whoever cannot pull it.
      const to = make("select", "board-to", "", { ariaLabel: "In the column" });
      read(minna.notes.text(note().id)).columns.forEach((c, i) => to.append(new Option(c.title || "At the top", i, false, i === at)));
      to.onchange = async () => {
        const want = Number(to.value);
        await close();
        if (on) await put(on, want);
      };
      form.append(to);
    }
    text.onkeydown = (e) => {
      if (e.isComposing) return;
      if (e.key === "Escape") text.value = card?.text ?? "";
      else if (e.key !== "Enter" || e.shiftKey) return;
      e.preventDefault();
      e.stopPropagation();
      // The next one is there at once, so that nobody has to wait before they write on.
      if (!card && e.key === "Enter" && text.value.trim()) form.closest(".board-column").querySelector(".board-add:last-child").click();
      else void close("card");
    };
    form.addEventListener("focusout", (e) => !form.contains(e.relatedTarget) && form.isConnected && document.hasFocus() && void close());
    const mine = { save };
    fields.add(mine);
    place.replaceWith(form);
    text.focus();
    text.setSelectionRange(text.value.length, text.value.length);
  }

  // ------------------------------------------------------------------ drawing

  const keys = (e, columns, at, k) => {
    const { cards } = columns[at];
    const card = cards[k];
    if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const step = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
    if (e.altKey && step) {
      const [aside, down] = step;
      void nudge(card.key, aside, down);
    } else if (e.altKey) return;
    else if (step) {
      let to = at + step[0];
      while (step[0] && columns[to] && !columns[to].cards.length) to += step[0];
      const next = step[0] ? columns[to]?.cards : cards;
      const one = next?.[step[0] ? Math.min(k, next.length - 1) : k + step[1]];
      box.querySelector(`[data-key="${CSS.escape(one?.key ?? "")}"]`)?.focus();
    } else if (e.key === "Enter") open(e.currentTarget, columns[at], at, card);
    else if (e.key === " ") void done(card);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  async function done({ key: drawn }) {
    let done;
    const ok = await change((text) => {
      const key = latest(drawn);
      there(text, key);
      const { column, card } = find(read(text), key);
      done = card.done;
      const after = tick(text, key);
      on = read(after).columns.find((c) => c.at === column.at).cards[column.cards.indexOf(card)].key;
      return after;
    });
    if (ok) said.textContent = done ? "Not done" : "Done";
    draw(true);
  }
  function one(card, columns, at, k) {
    const li = make("li", "");
    const it = make("div", "board-card", "", { tabIndex: card.key === on ? 0 : -1, role: "group", ariaRoleDescription: "card", ariaKeyShortcuts: "Enter Space Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown" });
    const [first, ...rest] = plain(card.text).split("\n");
    it.ariaLabel = `${first}${card.done ? ", done" : ""}`;
    it.dataset.key = card.key;
    it.dataset.done = !!card.done;
    const tickbox = make("button", "board-box", "", { tabIndex: -1, role: "checkbox", ariaChecked: !!card.done, ariaLabel: `Done: ${first}` });
    tickbox.onclick = () => done(card);
    const words = make("div", "board-words", first);
    if (rest.some((l) => l.trim())) words.append(make("p", "", rest.filter((l) => l.trim()).slice(0, 4).join("\n")));
    it.append(tickbox, words);
    it.onkeydown = (e) => keys(e, columns, at, k);
    it.onfocus = () => {
      box.querySelector('.board-card[tabindex="0"]')?.setAttribute("tabindex", "-1");
      it.tabIndex = 0;
      on = card.key;
    };
    let from;
    it.onpointerdown = (e) => ((from = [e.clientX, e.clientY]), pull(e, it, card.key));
    it.onclick = (e) => {
      if (e.target.closest("button") || !from || Math.hypot(e.clientX - from[0], e.clientY - from[1]) >= 6) return;
      open(it, columns[at], at, card); // at once, or the first letters are lost on a busy computer
    };
    li.append(it);
    return li;
  }
  function drawColumn(column, at, columns) {
    const name = column.title || "At the top";
    const part = make("section", "board-column", "", { ariaLabel: `${name}, ${column.cards.length} ${column.cards.length === 1 ? "card" : "cards"}` });
    part.dataset.at = at;
    const head = make("h3", "", plain(name));
    head.append(make("span", "", `${column.cards.length}`));
    const list = make("ul", "board-cards");
    const some = more.has(column.title) ? column.cards : column.cards.slice(0, MOST);
    list.append(...some.map((card, k) => one(card, columns, at, k)));
    if (some.length < column.cards.length) list.dataset.next = column.cards[some.length].key;
    const plus = make("button", "board-add", "Add a card", { ariaLabel: `Add a card in ${name}` });
    plus.onclick = () => {
      const li = list.appendChild(make("li", ""));
      open(li.appendChild(make("div", "")), column, at);
      li.scrollIntoView({ block: "nearest" });
    };
    part.append(head, list);
    if (some.length < column.cards.length) part.append(make("button", "board-add", `Show ${column.cards.length - some.length} more`, { onclick: () => (more.add(column.title), draw()) }));
    part.append(plus);
    return part;
  }
  function draw(focus = false) {
    if (fields.size || held) return;
    if (pressing) return void Object.assign(pressing, { asked: true, focus: pressing.focus || focus });
    const now = note();
    if (!now) return void choose();
    const text = minna.notes.text(now.id);
    if (text === undefined) return;
    if (!waiting) newer.clear();
    written = undefined;
    back = false;
    const { columns } = read(text);
    const all = columns.flatMap((c) => c.cards);
    if (!all.some((c) => c.key === on)) on = all[0]?.key;
    focus ||= box.contains(document.activeElement) && document.activeElement.matches(".board-card");
    const row = box.querySelector(".board-columns");
    const were = [row?.scrollLeft ?? 0, ...[...box.querySelectorAll(".board-cards")].map((l) => l.scrollTop)];
    const next = make("div", "board-columns");
    next.append(...columns.map(drawColumn), fresh(columns.length));
    const head = make("div", "board-head");
    // On a page with other things the sheet has the note's name above it already.
    if (!props.sheet.note) {
      const name = head.appendChild(make("h2", "", now.title, { title: "Pull it to a page to have it there" }));
      name.dataset.drag = JSON.stringify({ form: "board", note: now.id });
    }
    head.append(make("button", "tool", "Open the note", { onclick: () => minna.run("open", now.id) }));
    if (!props.sheet.note) head.append(make("button", "tool", "Other boards", { onclick: () => minna.go("form:board") }));
    box.replaceChildren(head, next, said);
    next.scrollLeft = were[0];
    next.querySelectorAll(".board-cards").forEach((l, i) => (l.scrollTop = were[i + 1] ?? 0));
    if (focus) box.querySelector('.board-card[tabindex="0"]')?.focus();
  }
  /** A field for the name of a new column. */
  function fresh(count) {
    const name = make("input", "board-new", "", { placeholder: count ? "New column" : "The first column", ariaLabel: "The name of a new column" });
    const save = async () => {
      const title = name.value.trim();
      if (!title) return true;
      name.value = "";
      if (await change((text) => addColumn(text, title))) return true;
      name.value = title;
    };
    const mine = { save };
    name.onfocus = () => fields.add(mine);
    name.onblur = async () => {
      if (!document.hasFocus()) return;
      await save();
      fields.delete(mine);
      draw();
    };
    name.onkeydown = (e) => {
      if (e.isComposing || !["Enter", "Escape"].includes(e.key)) return;
      e.stopPropagation();
      if (e.key === "Escape") name.value = "";
      name.blur();
    };
    return name;
  }
  /** No note yet: those that say in their front matter that they are boards. */
  function choose() {
    const boards = minna.notes.all.filter((n) => "board" in n.meta).slice(0, 200);
    const list = make("div", "board-choose");
    const show = (id) => {
      if (minna.state.page === props.sheet.id) return minna.go("form:board", { note: id });
      minna.change("Choosing a board", (draft) => {
        const seek = (node) => (node?.t === "leaf" ? node.tabs : (node?.kids ?? []).flatMap(seek));
        for (const s of draft.pages.flatMap((p) => seek(p.root))) if (s.id === props.sheet.id) s.note = id;
      });
    };
    list.append(
      make("p", "", boards.length ? "Any note can be a board: open it and press “Show as board” below it." : "Any note can be a board, with its headings as columns: open it and press “Show as board” below it. Those that have “board: yes” at their top are listed here."),
      ...boards.map((n) => {
        const row = make("button", "row", "", { onclick: () => show(n.id) });
        row.dataset.note = n.id;
        row.append(make("b", "", n.title), make("time", "", n.date), make("span", "", n.folder));
        return row;
      }),
      make("button", "btn", "New board", { onclick: async () => { const id = await begin(minna); if (id) show(id); } }),
    );
    box.replaceChildren(list, said);
  }

  const release = () => {
    const mine = pressing;
    // On a busy computer the next press may have begun before this comes, and then it is that one which draws.
    if (mine) setTimeout(() => {
      if (pressing !== mine) return;
      pressing = undefined;
      if (mine.asked) draw(mine.focus);
    });
  };
  box.addEventListener("pointerdown", () => (pressing = { ...pressing }), true);
  addEventListener("pointerup", release);
  addEventListener("pointercancel", release);

  const follow = () => minna.watch(() => { const n = note(); return [n, n ? minna.notes.text(n.id) : minna.notes.all]; }, () => draw());
  let stop = follow();
  const staying = minna.leaving(() => Promise.all([...fields].map((f) => f.save())));
  if (props.opened) requestAnimationFrame(() => requestAnimationFrame(() => box.contains(document.activeElement) || box.querySelector('.board-card[tabindex="0"], .row, .btn')?.focus({ preventScroll: true })));
  return {
    update(next) {
      const now = next.sheet.note ?? next.sheet.data?.note ?? "";
      const other = now !== shownNote;
      if (other) for (const f of fields) void f.save();
      if (other) fields.clear();
      props = next;
      shownNote = now;
      if (!other) return;
      stop(); // it follows the note that it began with
      stop = follow();
    },
    stop() {
      stop();
      staying();
      gone();
      removeEventListener("pointerup", release);
      removeEventListener("pointercancel", release);
      for (const f of fields) void f.save();
      fields.add({ save() {} }); // nothing is drawn any more
      box.remove();
    },
  };
}

async function begin(minna) {
  const made = await minna.notes.create("---\nboard: yes\n---\n# A new board\n\n## To do\n\n## Doing\n\n## Done\n");
  if (made.ok) return made.id;
  minna.say("The note could not be made.");
}

export function start(minna) {
  minna.add("form", {
    id: "board",
    title: "Board",
    least: [240, 220],
    sizes: [["One column at a time", 0, 0], ["Columns side by side", 520, 260]],
    mount: (el, props) => mount(el, props, minna),
  });
  minna.add("command", { id: "board-show", title: "Show as board", at: "note", run: (note) => minna.go("form:board", { note }) });
  minna.add("command", { id: "board-new", title: "New board", at: "page", run: async () => { const note = await begin(minna); if (note) minna.go("form:board", { note }); } });
}
