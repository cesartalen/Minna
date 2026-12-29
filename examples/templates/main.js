// New notes from templates, or the text of one where the caret is. How a template is written: see text.js.
import { asks, fill, nameOf } from "./text.js";

const make = (tag, name, text = "", more = {}) => Object.assign(document.createElement(tag), { className: name, textContent: text }, more);
const today = () => new Date().toLocaleDateString("sv"); // the Swedish way to write a day is the one in the notes

export function start(minna) {
  const { notes, settings } = minna;
  minna.add("settings", { id: "templates", fields: [
    { id: "folder", title: "Templates are in", type: "folder", value: "Templates", more: "Every note in it is a template." },
    { id: "into", title: "New notes go to", type: "folder", value: "", more: "Unless the template says another folder. Without one they go where other new notes do." },
  ] });
  const all = () => {
    const folder = `${settings.get("folder").toLowerCase()}/`;
    return notes.all.filter((n) => `${n.folder.toLowerCase()}/`.startsWith(folder)).map((n) => ({ id: n.id, name: nameOf(n) })).sort((a, b) => a.name.localeCompare(b.name));
  };
  let box; // the open dialog

  function dialog(name) {
    box?.close();
    const from = document.activeElement;
    const mine = (box = document.body.appendChild(make("dialog", "templates", "", { ariaLabel: name })));
    mine.onkeydown = (e) => e.stopPropagation(); // Minna's own keys wait
    mine.onclick = (e) => void (e.target === mine && mine.close()); // false would stop the press
    mine.addEventListener("close", () => {
      mine.remove();
      if (box === mine) box = undefined;
      if (document.activeElement === document.body && from?.isConnected) from.focus({ preventScroll: true });
    });
    mine.showModal();
    return mine;
  }

  /** The template's text, or undefined when it is gone. */
  const read = async (id) => (await minna.core.read([notes.get(id)?.id ?? id]))[0]?.text;

  async function begin() {
    const hand = minna.writing; // the place, which stays the same while one chooses and answers
    const busy = !!document.activeElement?.closest("[contenteditable=true]");
    const some = all();
    const it = dialog("Templates");
    const words = make("input", "templates-find", "", { type: "search", placeholder: "Which template?", ariaLabel: "Which template?", role: "combobox", ariaExpanded: true, ariaAutoComplete: "list" });
    const list = make("div", "templates-list", "", { role: "listbox", ariaLabel: "Templates", id: "templates-list" });
    words.setAttribute("aria-controls", list.id);
    let on = 0;
    const draw = () => {
      const wanted = words.value.toLowerCase().split(/\s+/).filter(Boolean);
      const found = some.filter(({ name }) => wanted.every((w) => name.toLowerCase().includes(w)));
      on = Math.max(0, Math.min(on, found.length - 1));
      list.replaceChildren(...found.map(({ id, name }, i) => make("div", "templates-one", name, { id: `templates-${i}`, role: "option", ariaSelected: i === on, onclick: () => void take(id, name) })));
      if (!found.length) list.append(make("p", "templates-none", some.length ? "None is called that." : `There are none yet. Every note in the folder “${settings.get("folder")}” is one.`));
      if (!some.length) list.append(make("button", "btn", "Make the first one", { onclick: () => void first() }));
      words.setAttribute("aria-activedescendant", found.length ? `templates-${on}` : "");
      list.children[on]?.scrollIntoView({ block: "nearest" });
    };
    words.oninput = () => taken || ((on = 0), draw());
    words.onkeydown = (e) => {
      if (e.isComposing || taken) return;
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (step) (on += step), draw();
      else if (e.key === "Enter") list.children[on]?.click();
      else return;
      e.preventDefault();
    };
    let taken = false;
    async function take(id, name) {
      if (taken) return;
      taken = true;
      words.value = "";
      const text = await read(id);
      if (text === undefined) return (taken = false), draw(), minna.say("That template is gone.");
      // Whoever wrote on while it was read has begun to answer.
      questions(it, { name, text, hand: hand && { put: (t) => hand.put(t), title: notes.get(hand.note)?.title ?? "" }, busy, begun: words.value });
    }
    it.append(words, list);
    draw();
    words.focus();
  }

  async function first() {
    box?.close();
    const made = await notes.create("---\ntemplate: Meeting\n---\n# {{title}}\n\n{{date: long}}, with {{ask: Who is there?}}\n\n## To talk about\n\n- \n\n## Decided\n\n- \n", settings.get("folder") || "Templates");
    if (made.ok) minna.run("edit", made.id);
  }

  /** What the template asks for, in the same dialog, and then what is to become of it. */
  function questions(it, { name, text, hand, busy, begun }) {
    const fields = asks(text);
    const answers = {};
    const note = async () => {
      const { text: whole, folder } = fill(text, { answers: { ...answers, "": answers[""] || `${name} ${today()}` }, day: today() });
      const made = await notes.create(whole, ...[folder || settings.get("into")].filter(Boolean));
      if (!made.ok) throw new Error("it could not be kept");
      it.close();
      minna.run("edit", made.id);
    };
    const here = () => {
      hand.put(fill(text, { answers: { ...answers, "": hand.title }, day: today(), here: true }).text.trimEnd());
      it.close();
    };
    // Where one writes the template is put, and elsewhere it becomes a note. The other is a press away.
    const ways = [["New note", note], ...(hand ? [["Put it where the caret is", here]] : [])];
    if (busy && hand) {
      ways.reverse();
      fields.sort((a, b) => (a.kind === "title") - (b.kind === "title")); // last, since a note that there is has one
    }
    const trouble = make("p", "templates-trouble", "", { role: "alert" });
    let going = false;
    const go = async (run) => {
      if (going) return;
      going = true;
      try {
        await run();
      } catch (e) {
        trouble.textContent = `The template was not used: ${e.message}`; // the answers stay
      }
      going = false;
    };
    if (!hand && !fields.length) return void go(note);
    const form = make("form", "templates-form");
    form.append(make("h2", "", name), ...ask(fields, answers), buttons(ways.map(([title, run]) => [title, () => void go(run)])), trouble);
    form.onsubmit = (e) => (e.preventDefault(), void go(ways[0][1]));
    it.replaceChildren(form);
    const one = form.querySelector("input, select, button");
    one.focus();
    if (begun && one.matches("input")) (one.value = begun), one.oninput();
  }
  const ask = (fields, answers) => fields.map(({ kind, question = "", options }) => {
    const label = make("label", "", kind === "title" ? "Title of the new note" : question);
    const field = options ? make("select", "") : make("input", "", "", { autocomplete: "off" });
    if (options) field.append(...options.map((o) => new Option(o)));
    answers[question] = field.value;
    field.oninput = () => (answers[question] = field.value);
    label.append(field);
    return label;
  });
  function buttons(ways) {
    const row = make("div", "templates-ways");
    row.append(...ways.map(([title, run], i) => make("button", i ? "btn alt" : "btn", title, { type: i ? "button" : "submit", onclick: i ? run : null })));
    return row;
  }

  minna.add("tool", {
    id: "templates",
    /** `[{ id, name }]` */
    list: all,
    /**
     * The text of a new note: `text("Templates/Day", { title: "2026-12-31", day: "2026-12-31", more: { week: "53" } })`. `more` are fields
     * that only the one who asks knows. What the template asks for is asked for now. null: the person wants no note after all.
     */
    async text(id, { title = "", day = today(), more = {} } = {}) {
      const text = await read(String(id));
      if (text === undefined) throw new Error("that template is gone");
      const answers = { "": String(title) };
      const fields = asks(text).filter((f) => f.kind !== "title");
      const done = () => fill(text, { answers, day, more }).text;
      if (!fields.length) return done();
      return new Promise((ok) => {
        const it = dialog(nameOf(notes.get(id) ?? { id, title: id, meta: {} }));
        const form = make("form", "templates-form");
        let sure = false;
        form.append(make("h2", "", it.ariaLabel), ...ask(fields, answers), buttons([["Make the note"]]));
        form.onsubmit = (e) => (e.preventDefault(), (sure = true), it.close());
        it.addEventListener("close", () => ok(sure ? done() : null));
        it.append(form);
        form.querySelector("input, select").focus();
      });
    },
  });
  minna.add("command", { id: "templates", title: "Use a template", key: "Ctrl Shift t", at: ["page", "line"], run: () => void begin() });
  return () => box?.close();
}
