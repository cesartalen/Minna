// Two things: a quiet line below the note that is open, and a form that shows how much has been written.

const PACE = 220; // words a minute, an ordinary reader

const number = (n) => n.toLocaleString("en");
const words = (n) => `${number(n)} ${n === 1 ? "word" : "words"}`;
const sum = (notes) => notes.reduce((all, note) => all + note.words, 0);
const today = () => new Date().toLocaleDateString("sv"); // "2026-12-22", as notes write it

function make(tag, name, ...inside) {
  const el = document.createElement(tag);
  if (name) el.className = "word-count-" + name;
  el.append(...inside);
  return el;
}

export function start(minna) {
  const { notes, state } = minna;

  // The line lives inside the editor's own piece, so it follows the note wherever a note is shown and covers nothing.
  const editor = minna.get("piece", "editor"); // Minna's own, fetched before ours takes its place
  minna.add("piece", {
    id: "editor",
    title: "Editor with a word count",
    mount(el, props) {
      let now = props;
      const open = () => notes.get(now.note ?? now.draft?.id); // a draft gets its id when it is first kept
      const page = make("div", "page"), line = make("p", "line");
      const box = el.appendChild(make("div", props.flow ? "flow" : "fill", page, line));
      const draw = () => {
        const note = open();
        line.textContent = note?.words ? `${words(note.words)}, ${Math.ceil(note.words / PACE)} min to read` : "";
      };
      const inner = editor.mount(page, props);
      const stop = minna.watch(() => open()?.words, draw);
      return {
        update(props) { now = props; inner.update(props); draw(); },
        stop() { stop(); inner.stop(); box.remove(); },
      };
    },
  });

  // What was written today is what there is now, less what there was when the day began. News is not one's own writing.
  const own = () => sum(notes.all.filter((note) => note.kind !== "news"));
  const morning = () => state.remembered["word-count/morning"];
  const stop = minna.watch(own, () => {
    if (notes.all.length && morning()?.day !== today()) minna.remember("word-count/morning", { day: today(), words: own() });
  });
  const goal = () => state.arrangement.plugins["word-count"]?.goal ?? 250;

  minna.add("form", {
    id: "word-count",
    title: "Words written",
    least: [240, 170],
    sizes: [["Today", 0, 0], ["Months", 240, 360], ["Parts", 240, 540]],
    mount(el, props) {
      const big = make("b", "big"), done = make("i", ""), track = make("div", "track", done), said = make("p", "said");
      const input = Object.assign(make("input", "goal"), { type: "number", min: 1, max: 99999, step: 50 });
      const label = make("label", "", "Goal for a day ", input);
      const months = make("div", "months"), parts = make("ul", "parts"), total = make("p", "said");
      const monthly = make("section", "", make("h3", "", "By month"), months), each = make("section", "", make("h3", "", "In each part"), parts, total);
      const box = el.appendChild(make("div", "form", make("section", "", big, said, track, label), monthly, each));

      let typing = false; // leave the field alone while a number is on its way
      input.oninput = () => { typing = true; };
      input.onchange = () => {
        typing = false;
        const goal = Math.round(input.valueAsNumber);
        if (goal >= 1 && goal <= 99999) minna.change(`A goal of ${words(goal)} a day`, (draft) => { draft.plugins["word-count"] = { goal }; });
        else draw();
      };

      function draw() {
        const { sheet, w, h } = props, mine = sheet.part ? notes.of(sheet.part) : notes.all;
        const written = morning()?.day === today() ? Math.max(0, own() - morning().words) : 0, left = goal() - written, all = sheet.part ? " in all parts" : "";
        big.textContent = number(written);
        said.textContent = left > 0 ? `${written === 1 ? "word" : "words"} today${all}, ${number(left)} to go` : `words today${all}. That is your goal.`;
        done.style.width = Math.min(100, (100 * written) / goal()) + "%";
        if (!typing) input.value = goal();
        box.classList.toggle("word-count-wide", w >= 640);
        monthly.hidden = h < 360;
        each.hidden = !!sheet.part || (h < 540 && w < 640) || h < 360;

        const now = new Date(), sums = {};
        for (const note of mine) if (note.date) sums[note.date.slice(0, 7)] = (sums[note.date.slice(0, 7)] ?? 0) + note.words;
        const year = Array.from({ length: 12 }, (_, i) => new Date(now.getFullYear(), now.getMonth() - 11 + i, 1))
          .map((date) => ({ date, n: sums[date.toLocaleDateString("sv").slice(0, 7)] ?? 0 }));
        const most = Math.max(1, ...year.map((month) => month.n));
        months.replaceChildren(...year.map(({ date, n }) => {
          const bar = make("i", ""), long = date.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
          bar.style.height = (n ? Math.max(3, (100 * n) / most) : 0) + "%";
          const column = make("div", "month", make("span", "bar", make("small", "", n && w >= 340 ? number(n) : ""), bar), make("small", "", long.slice(0, w < 420 ? 1 : 3)));
          column.title = `${long}: ${words(n)}`;
          column.role = "img";
          column.ariaLabel = column.title;
          return column;
        }));

        const sizes = notes.parts.map((part) => [part.title, sum(notes.of(part.id))]).sort((a, b) => b[1] - a[1]);
        parts.replaceChildren(...sizes.map(([title, n]) => {
          const bar = make("i", "");
          bar.style.width = (100 * n) / Math.max(1, sizes[0][1]) + "%";
          return make("li", "part", make("span", "", title), make("small", "", number(n)), make("div", "track", bar));
        }));
        total.textContent = `${words(sum(notes.all))} in ${number(notes.all.length)} ${notes.all.length === 1 ? "note" : "notes"}`;
      }

      const stop = minna.watch(() => [notes.all.map((note) => note.words), notes.parts.map((part) => notes.of(part.id).length), goal(), morning()], draw);
      return { update(next) { props = next; draw(); }, stop() { stop(); box.remove(); } };
    },
  });
  minna.add("command", { id: "word-count", title: "Words written", run: () => minna.go("form:word-count") });
  return stop;
}
