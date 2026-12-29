// Runs the person's own agent, or any other program, on the open note. The question and the note go in by its standard input, never on its
// command line. The answer is shown below the note as it comes, and is put in the note only when the person says so.
import { added, plain, quoted, short } from "./plain.js";

const MOST = 300_000; // letters of an answer. A program that goes on for ever is stopped there
const QUIET = 1000, LAST = 5000; // when the program has ended, what it left behind is stopped after a second of silence, or at the latest then

function make(tag, name, text = "", more = {}) {
  return Object.assign(document.createElement(tag), { className: name, textContent: text }, more);
}

export function start(minna) {
  const { notes, state } = minna;
  // Kept for this computer and not in the notes folder: another computer has other programs, and nobody can choose one by writing a file.
  const how = () => state.remembered["ask-agent/how"];
  const panels = new Set(); // each is one place where a note is open
  const asked = new Map(); // note -> { words, run }, for as long as its panel is open
  const tell = (note) => panels.forEach((panel) => panel.note === note && panel.draw());
  /** What was asked goes with its note to a new name or folder, whatever is open, and goes away with it: a new note may get the old name. */
  minna.watch(() => notes.all, () => {
    for (const [note, now] of [...asked]) {
      const id = notes.get(note)?.id;
      if (id === note) continue;
      asked.delete(note);
      if (id) {
        asked.set(id, now);
        for (const panel of panels) if (panel.note === note) panel.note = id;
        tell(id);
      } else if (now.run) finish(now.run, "stopped");
    }
  });

  async function ask(note, words) {
    const { file, args } = how();
    const stop = new AbortController();
    const run = { state: "going", text: "", line: "", side: "", began: Date.now(), stop };
    asked.set(note, { words, run });
    tell(note);
    let last = Date.now();
    const listen = async (from, heard) => {
      const clean = plain();
      for await (const piece of from.pipeThrough(new TextDecoderStream())) {
        if (run.state !== "going") return;
        last = Date.now();
        heard(clean.add(piece));
        for (const [note, now] of asked) if (now.run === run) tell(note);
      }
    };
    try {
      const [now] = await minna.core.read([note]);
      if (!now) throw new Error("The note is not there any more.");
      const program = await minna.programs.start(file, args, { signal: stop.signal });
      // One that ends or answers without having read it all is no fault.
      program.write(words ? `${words}\n\nThe note:\n\n${now.text}` : now.text).then(program.end).catch(() => {});
      const all = Promise.all([
        listen(program.out, ({ done, line }) => {
          run.text += done;
          run.line = line;
          if (run.text.length + line.length > MOST) finish(run, "long");
        }),
        listen(program.err, ({ done, line }) => (run.side = (run.side + done).slice(-4000), run.last = line.slice(-1000))),
      ]);
      all.catch(() => {}); // it is waited for further down, unless something else went wrong first
      run.code = await program.exit;
      const ended = Date.now();
      let over = false;
      const heard = all.finally(() => (over = true));
      heard.catch(() => {});
      while (!over && Date.now() - last < QUIET && Date.now() - ended < LAST) await Promise.race([heard, new Promise((go) => setTimeout(go, 200))]);
      finish(run, run.code === 0 ? "done" : "failed");
    } catch (error) {
      run.why = error.code === "missing" ? `There is no program called ${quoted(file)} here, or it cannot be found. Write the whole path to it.` : error.message;
      finish(run, "failed");
    }
  }
  /** Only the first reason counts. Whatever the program has started is ended with it. */
  function finish(run, as) {
    if (run.state !== "going") return;
    Object.assign(run, { state: as, took: Date.now() - run.began });
    run.stop.abort();
    for (const [note, now] of asked) {
      if (now.run !== run) continue;
      tell(note);
      if (![...panels].some((panel) => panel.note === note)) minna.say(`Your agent has finished with “${notes.get(note)?.title ?? note}”.`);
    }
  }

  /** At the end of the note, as one step to undo, also when somebody else is writing in it. */
  async function put(note, run) {
    if (run.putting) return;
    run.putting = true;
    try {
      for (let i = 0; i < 5; i++) {
        const id = notes.get(note)?.id ?? note, [now] = await minna.core.read([id]);
        if (!now) return minna.say("The note is not there any more.");
        if (!(await notes.save(id, added(now.text, run.text + run.line), now.head)).ok) continue;
        run.put = true;
        tell(id);
        return minna.say("The answer is at the end of the note.");
      }
      minna.say("Something else writes in the note all the time. Try again.");
    } catch (error) {
      minna.say(`The answer could not be put in the note: ${error.message}`);
    } finally {
      run.putting = false;
    }
  }

  function mount(el, props) {
    const box = el.appendChild(make("section", "ask-agent", "", { ariaLabel: "Ask my agent" }));
    const close = make("button", "tool sq", "×", { ariaLabel: "Close Ask my agent", onclick: () => (finishOf(panel.note), asked.delete(panel.note), tell(panel.note)) });
    const head = make("header", "ask-agent-head");
    head.append(make("h3", "", "Ask my agent"), close);

    // Which program. Nothing is chosen from the beginning.
    const choose = make("form", "ask-agent-form");
    const file = make("input", "ask-agent-field", "", { spellcheck: false, autocomplete: "off", required: true, placeholder: "A name, or the whole path" });
    const args = make("textarea", "ask-agent-field", "", { spellcheck: false, rows: 3, placeholder: "One on each line" });
    const label = (text, field) => { const it = make("label", "", text); it.append(field); return it; };
    const never = make("button", "btn alt", "Cancel", { type: "button", onclick: () => { choosing = false; show(); field.focus(); } });
    const buttons = make("div", "ask-agent-buttons");
    buttons.append(make("button", "btn", "Use this program"), never);
    choose.append(
      make("p", "ask-agent-say", "Choose the program that answers. It is started only when you press Ask, in an empty folder, and gets your question and the note in its standard input. It can do anything on this computer that you can, and may cost you money."),
      label("Program", file), label("What it is started with", args), buttons,
    );
    choose.onsubmit = (event) => {
      event.preventDefault();
      choosing = false;
      minna.remember("ask-agent/how", { file: file.value.trim(), args: args.value.split("\n").map((arg) => arg.trim()).filter(Boolean) });
      show();
      field.focus();
    };

    const question = make("form", "ask-agent-form");
    const field = make("textarea", "ask-agent-field", "", { rows: 2, placeholder: "What shall it do with this note?", ariaLabel: "What shall it do with this note?" });
    const go = make("button", "btn", "Ask"), line = make("code", "");
    const runs = make("p", "ask-agent-say", "Runs "), change = make("button", "link", "Change", { type: "button", onclick: () => { choosing = true; show(); file.focus(); } });
    runs.append(line, " ", change);
    const below = make("div", "ask-agent-buttons");
    below.append(go, runs);
    question.append(field, below);
    question.onsubmit = (event) => {
      event.preventDefault();
      const now = asked.get(panel.note);
      if (now && now.run?.state !== "going") void ask(panel.note, field.value.trim());
    };
    field.oninput = () => (asked.get(panel.note).words = field.value);
    field.onkeydown = (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      if (!event.repeat) question.requestSubmit();
    };

    const answer = make("div", "ask-agent-answer");
    const said = make("p", "ask-agent-said", "", { role: "status" }), time = make("span", ""), halt = make("button", "btn alt", "Stop", { onclick: () => finishOf(panel.note) });
    const top = make("div", "ask-agent-buttons");
    top.append(halt, said, time);
    const text = make("div", "ask-agent-text", "", { tabIndex: 0, role: "group", ariaLabel: "The answer" });
    const [done, last] = [document.createTextNode(""), document.createTextNode("")];
    text.append(done, last);
    const keep = make("button", "btn", "Put at the end of the note", { onclick: (event) => event.detail < 2 && put(panel.note, asked.get(panel.note).run) });
    const more = make("details", "ask-agent-say"), side = make("pre", "ask-agent-side");
    more.append(make("summary", "", "What the program said beside the answer"), side);
    answer.append(top, text, keep, more);
    box.append(head, choose, question, answer);

    let choosing = false, waits = 0, shown, drawn = 0;
    function show() {
      waits = 0;
      const now = asked.get(panel.note);
      box.hidden = !now;
      if (!now) return;
      const ready = how() && !choosing, { run } = now;
      choose.hidden = ready;
      question.hidden = !ready;
      never.hidden = !how();
      if (how() && ready) {
        [file.value, args.value] = [how().file, how().args.join("\n")];
        line.textContent = [how().file, ...how().args].map(quoted).join(" ");
      }
      if (field.value !== now.words) field.value = now.words;
      const going = run?.state === "going";
      go.disabled = going;
      answer.hidden = !run;
      if (!run) return;
      const follows = text.scrollTop + text.clientHeight > text.scrollHeight - 30;
      if (shown !== run) [done.data, drawn] = ["", 0];
      shown = run;
      // Whole lines, so what was cut once stays so.
      if (run.text.length > drawn) done.appendData(short(run.text.slice(drawn)));
      drawn = run.text.length;
      const end = short(run.line);
      if (last.data !== end) last.data = end;
      const any = (run.text + run.line).trim() !== "";
      text.hidden = !any;
      if (going && any && !run.seen && box.contains(document.activeElement)) (run.seen = true, answer.scrollIntoView({ block: "nearest" }));
      if (going && follows) text.scrollTop = text.scrollHeight;
      const words = {
        going: any ? "It answers." : "It works, and has said nothing yet.",
        done: any ? "Done." : "It ended without an answer.",
        stopped: "Stopped.",
        long: `Stopped, since it did not end: this is the first ${MOST.toLocaleString("en")} letters.`,
        failed: run.why ?? (run.code === null ? "It was ended by something else." : `It went wrong and ended with the number ${run.code}.${any ? " This is what it had said." : ""}`),
      }[run.state];
      if (said.textContent !== words) said.textContent = words;
      const passed = Math.floor((run.took ?? Date.now() - run.began) / 1000);
      time.textContent = passed < 60 ? `${passed} s` : `${Math.floor(passed / 60)} min ${passed % 60} s`;
      const held = document.activeElement === halt;
      halt.hidden = !going;
      if (held && !going) field.focus({ preventScroll: true });
      keep.hidden = going || !any;
      keep.className = run.put ? "btn alt" : "btn";
      keep.textContent = run.put ? "Put it there again" : "Put at the end of the note";
      const beside = `${run.side}${run.last ?? ""}`.trim();
      more.hidden = !beside;
      if (side.textContent !== beside) side.textContent = beside;
      if (run.state === "failed" && !any && !run.opened) run.opened = more.open = true;
    }
    /** At most once for each picture on the screen, however much the program writes. */
    const draw = () => (waits ||= requestAnimationFrame(show));
    const clock = setInterval(() => asked.get(panel.note)?.run?.state === "going" && draw(), 1000);
    const panel = {
      note: props.note,
      draw,
      begin() {
        show();
        (choose.hidden ? field : file).focus({ preventScroll: true });
        box.scrollIntoView({ block: "nearest" });
      },
    };
    panels.add(panel);
    const stop = minna.watch(how, draw);
    return {
      update({ note }) {
        panel.note = note;
        draw();
      },
      stop() {
        stop();
        clearInterval(clock);
        cancelAnimationFrame(waits);
        panels.delete(panel);
        box.remove();
      },
    };
  }
  const finishOf = (note) => asked.get(note)?.run && finish(asked.get(note).run, "stopped");

  minna.add("extra", { id: "ask-agent", at: "note", mount });
  minna.add("command", {
    id: "ask-agent",
    title: "Ask my agent",
    key: "Alt a",
    at: "note",
    run(note) {
      const open = [...panels];
      const panel = open.find((it) => it.note && it.note === note) ?? (note ? undefined : open.findLast((it) => it.note));
      if (!panel) return minna.say("Open a note first.");
      if (!asked.has(panel.note)) asked.set(panel.note, { words: "", run: null });
      panel.begin();
    },
  });
}
