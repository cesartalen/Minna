// The whole window as a dark library: every part is a book on a shelf, and a book opens as two pages.
// Where one is, is always minna.state.page: "part:<id>" is an open book, "note:<id>" the same book at a note,
// "form:<id>" a loose leaf, and anything else the shelf. So Back, and coming back tomorrow, work by themselves.

const SHOWN = 100; // lines of contents at once, so that a book of 5,000 notes opens as fast as a thin one
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function make(tag, name, ...inside) {
  const el = document.createElement(tag);
  if (name) el.className = "reading-room-" + name;
  el.append(...inside);
  return el;
}

function button(name, text, run) {
  const el = make("button", name, text);
  el.onclick = run;
  return el;
}

const count = (n, one) => `${n.toLocaleString("en")} ${one}${n === 1 ? "" : "s"}`;
const day = (date, how) => date ? new Date(date + "T12:00").toLocaleDateString("en-GB", how) : "";

/** The arrow keys walk between the buttons of a list. */
function walk(el) {
  el.addEventListener("keydown", (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step || event.altKey || event.ctrlKey) return;
    const all = [...el.querySelectorAll("button")];
    all[all.indexOf(document.activeElement) + step]?.focus();
    event.preventDefault();
  });
}

export function start(minna) {
  const { notes, state } = minna;
  const noteOf = (page) => page.startsWith("note:") ? notes.get(page.slice(5)) : undefined;
  let held; // the id of the book in one's hands: a note can stand in two, and turning to it is not to change the book
  const bookOf = (page) => {
    const note = noteOf(page), book = notes.parts.find((part) => part.id === held);
    if (!note) return notes.parts.find((part) => page === "part:" + part.id);
    return book && notes.of(held).some((n) => n.id === note.id) ? book : notes.partOf(note);
  };
  const cloth = (part) => String(notes.parts.findIndex((p) => p.id === part.id) % 7);

  function shelf(el, from) {
    const books = make("div", "books");
    walk(books);
    el.append(
      make("header", "hello", make("h1", "", day(new Date().toLocaleDateString("sv"), { weekday: "long", day: "numeric", month: "long" })), make("p", "")),
      books,
    );
    const stop = minna.watch(() => notes.parts.map((part) => [part, notes.of(part.id).length]), (parts) => {
      const held = books.contains(document.activeElement) ? document.activeElement.dataset.book : from;
      el.querySelector("p").textContent = `${count(notes.all.length, "note")} in ${count(parts.length, "book")}`;
      books.replaceChildren(...parts.map(([part, n]) => {
        const book = button("book", "", () => minna.go("part:" + part.id));
        book.append(make("b", "", part.title), make("small", "", n || "–"));
        book.title = `${part.title}, ${count(n, "note")}`;
        book.setAttribute("aria-label", book.title);
        book.dataset.book = part.id;
        book.dataset.cloth = cloth(part);
        book.style.setProperty("--thick", Math.min(170, 50 + 16 * Math.sqrt(n)) + "px");
        book.style.setProperty("--tall", 0.84 + (part.title.length * 7) % 17 / 100); // no two books are quite as tall
        return book;
      }));
      if (held) books.querySelector(`[data-book="${CSS.escape(held)}"]`)?.focus();
    });
    return { stop };
  }

  function book(el, page) {
    const part = bookOf(page);
    let first = 0, editor, shown;
    const contents = make("div", "contents"), right = make("section", "leaf"), text = make("div", "text"), foot = make("footer", "foot");
    const left = make("section", "leaf", contents);
    const open = make("div", "open", left, right);
    open.dataset.cloth = cloth(part);
    walk(contents);
    el.append(open);

    const all = () => notes.of(part.id);
    const line = (note) => {
      const row = button("line", "", () => minna.go("note:" + note.id));
      row.append(make("span", "", note.title), make("i", ""), make("time", "", day(note.date, { day: "numeric", month: "short" })));
      row.dataset.note = note.id;
      if (note.id === shown) row.setAttribute("aria-current", "page");
      return row;
    };
    const more = (text, step) => button("more", text, () => { first += step; list(); contents.scrollTop = 0; contents.querySelector("[data-note]")?.focus(); });

    function list() {
      const here = contents.contains(document.activeElement) && document.activeElement.dataset.note, top = contents.scrollTop;
      const some = all().slice(first, first + SHOWN), rows = [];
      let year = "";
      for (const note of some) {
        if (note.date?.slice(0, 4) !== year) rows.push(make("h2", "", year = note.date?.slice(0, 4) ?? ""));
        rows.push(line(note));
      }
      contents.replaceChildren(
        make("h1", "", part.title),
        button("new", "Write a new page", () => minna.run("write", part.id)),
        ...(first ? [more("Newer pages", -SHOWN)] : []), ...rows,
        ...(first + SHOWN < all().length ? [more("Older pages", SHOWN)] : []),
      );
      contents.scrollTop = top;
      if (here) contents.querySelector(`[data-note="${CSS.escape(here)}"]`)?.focus();
    }

    // The page inside the cover, before a note is chosen.
    function plate() {
      const mine = all(), last = mine.at(-1), words = mine.reduce((sum, note) => sum + note.words, 0);
      right.replaceChildren(make("div", "plate",
        make("h2", "", part.title),
        make("p", "", mine.length ? `${count(mine.length, "note")}, ${count(words, "word")}` : "Nothing is written here yet"),
        ...(mine.length ? [button("new", "Begin with the newest", () => minna.go("note:" + mine[0].id)), make("p", "", "Since " + day(last.date, { month: "long", year: "numeric" }))]
          : [button("new", "Write the first page", () => minna.run("write", part.id))])));
    }

    function pager() {
      const mine = all(), at = mine.findIndex((note) => note.id === shown);
      const turn = (to, sign, name) => {
        const b = button("turn", sign, () => minna.go("note:" + mine[to].id));
        b.setAttribute("aria-label", b.title = name);
        b.disabled = !mine[to];
        return b;
      };
      foot.replaceChildren(button("back", "Contents", () => minna.go("part:" + part.id)),
        turn(at - 1, "‹", "Newer page"), make("span", "", `${at + 1} of ${mine.length}`), turn(at + 1, "›", "Older page"));
    }

    function turn(page) {
      const id = noteOf(page)?.id, was = shown;
      if (id === was && was) return;
      shown = id;
      open.classList.toggle("reading-room-reading", !!id);
      editor?.stop();
      editor = undefined;
      if (id) {
        const at = all().findIndex((note) => note.id === id);
        first = Math.max(0, at - at % SHOWN);
        text.replaceChildren();
        right.replaceChildren(text, foot);
        editor = minna.show("piece", "editor", text, {
          note: id,
          onleave: rest,                                   // Escape
          onmoved: (to) => minna.go("note:" + to),         // the note got another file name
        });
        pager();
        if (!reduced()) text.animate([{ opacity: 0, transform: "translateX(14px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: "ease-out" });
      } else plate();
      list();
      rest();
    }

    /** Puts the focus on the line of contents, or below the note when a narrow window hides the contents. */
    function rest() {
      const line = contents.querySelector("[aria-current]") ?? contents.querySelector("[data-note]") ?? contents.querySelector("button");
      line.focus();
      if (document.activeElement !== line) foot.querySelector("button")?.focus();
    }

    turn(page);
    const stop = minna.watch(all, () => { list(); shown ? pager() : plate(); });
    return { part, turn, stop() { stop(); editor?.stop(); } };
  }

  // The write page, the questions and everything else Minna or another plugin has a page for, and the panel for looks.
  function leaf(el, page) {
    const paper = el.appendChild(make("section", "loose"));
    if (page.startsWith("piece:")) paper.classList.add("reading-room-slip");
    const props = (opened) => ({ sheet: { id: page, data: state.remembered.given }, w: paper.clientWidth, h: paper.clientHeight, opened, onclose: () => minna.go(null) });
    const [kind, id] = page.split(":");
    const form = minna.show(kind, id, paper, props(true));
    const size = new ResizeObserver(() => form.update(props(false)));
    size.observe(paper);
    return { stop() { size.disconnect(); form.stop(); } };
  }

  minna.add("piece", {
    id: "shell",
    title: "Reading room",
    mount(el) {
      const stage = make("main", "stage"), nav = make("nav", "desk");
      const room = el.appendChild(make("div", "room", stage, nav));
      const questions = button("word", "Questions", () => minna.run("quiz"));
      nav.append(...[
        ["Shelf", () => minna.go("today")],
        ["Write", () => minna.run("write", bookOf(state.page)?.id)],
        ["Find", () => minna.run("find")],
        ["Undo", () => minna.run("undo")],
        ["Settings", () => minna.run("settings")],
        questions,
        ["What changed", () => minna.go("form:night")],
        ["Make it yours", () => minna.run("yours")],
        ["Help", () => minna.run("help")],
      ].map((x) => (x === questions ? x : button("word", ...x))));
      const asks = minna.watch(() => !!minna.get("command", "quiz"), (on) => void (questions.hidden = !on)); // a plugin that may be off

      let now;
      const stop = minna.watch(() => state.page + (bookOf(state.page)?.id ?? ""), () => {
        const page = state.page, part = bookOf(page);
        if (part && now?.part?.id === part.id) return now.turn(page);
        now?.stop();
        stage.replaceChildren();
        const view = stage.appendChild(make("div", "view"));
        now = part ? book(view, page) : /^(form|piece):/.test(page) ? leaf(view, page) : shelf(view, held);
        held = part?.id ?? held;
      });
      return { update() {}, stop() { asks(); stop(); now?.stop(); room.remove(); } };
    },
  });

  const turn = (step) => {
    const note = noteOf(state.page);
    if (!note) return;
    const mine = notes.of(bookOf(state.page).id), to = mine[mine.findIndex((n) => n.id === note.id) + step];
    if (to) minna.go("note:" + to.id);
  };
  minna.add("command", { id: "open", title: "Open a note", run: (id) => minna.go("note:" + id) });
  minna.add("command", { id: "edit", title: "Write in the open note", key: "e", run(id) {
    if (id) minna.go("note:" + id);
    requestAnimationFrame(() => document.querySelector(".reading-room-text [contenteditable]")?.focus());
  } });
  minna.add("command", { id: "yours", title: "Make it yours", run: () => minna.go("piece:yours") });
  // From a note to its contents, from a book to the shelf, and from a leaf to wherever one was.
  minna.add("command", { id: "back", title: "Back", key: "Escape", run() {
    if (noteOf(state.page)) minna.go("part:" + bookOf(state.page).id);
    else minna.go(bookOf(state.page) ? "today" : null);
  } });
  minna.add("command", { id: "older-page", title: "Turn to the older page", key: "Ctrl PageDown", run: () => turn(1) });
  minna.add("command", { id: "newer-page", title: "Turn to the newer page", key: "Ctrl PageUp", run: () => turn(-1) });

  minna.add("look", {
    id: "reading-room", title: "Lamp",
    values: { hue: 27, face: "book", read: "book", mode: "light", paint: false, ink: false },
    vars: { "--bg": "#f3ead6", "--ink": "#2b2118", "--sub": "#6b5a45", "--line": "#d8c9ab", "--hover": "#e9dec5", "--blue": "#8a2f2b", "--soft": "#ecdcc4", "--pen": "#efd48a" },
    dark: { "--bg": "#231d17", "--ink": "#eadfc9", "--sub": "#b3a288", "--line": "#43382b", "--hover": "#2e261e", "--blue": "#e39a86", "--soft": "#3a2b22", "--pen": "#6b5522" },
  });
}
