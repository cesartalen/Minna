// Drawing by hand, in files that end with ".ink". What is in such a file: see shapes.js. How it is drawn: see paint.js.
import { add, again, around, boxOf, bytesOf, COLORS, copy, differs, endsOf, ENOUGH, fit, hit, isGood, MOST, move, nameOf, parse, remove, set, sizeOf, tell, thin, unseen, wordsOf, write } from "./shapes.js";
import { colorOf, measure, paint, sized, useFace } from "./paint.js";

const words = new TextDecoder();
const make = (tag, name, text = "", more = {}) => Object.assign(document.createElement(tag), { className: name, textContent: text }, more);
const id = () => crypto.randomUUID().slice(0, 8);
const isEnds = (t) => t?.type === "arrow" || t?.type === "line";
const mapOf = (all) => new Map(all.things.filter(isGood).map((t) => [t.id, t]));
const ICONS = {
  pick: "M5 3l13 8-6 1.4L9 18z", pen: "M4 20l1-5L16 4l4 4L9 19z", rub: "M9 19h11M4 14l9-9 6 6-8 8H8z", box: "M4 6h16v12H4z", oval: "M12 6c5 0 9 2.7 9 6s-4 6-9 6-9-2.7-9-6 4-6 9-6z",
  arrow: "M5 19L19 5M10 5h9v9", line: "M5 19L19 5", text: "M5 6h14M12 6v13", pan: "M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3",
};
const TOOLS = [["pick", "Pick and move", "v"], ["pen", "Draw", "p"], ["rub", "Rub out", "e"], ["box", "Box", "b"], ["oval", "Oval", "o"], ["arrow", "Arrow", "a"], ["line", "Line", "l"], ["text", "Text", "t"], ["pan", "Move the paper", "h"]];
const HEAVY = 8000; // points that are too many to be drawn anew for each picture while something moves
const SIZES = [["Thin", 2, 14], ["Medium", 4, 20], ["Thick", 9, 32]];
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.appendChild(document.createElementNS(svg.namespaceURI, "path")).setAttribute("d", ICONS[name]);
  return svg;
}

function mount(el, { file }, minna) {
  const box = el.appendChild(make("div", "draw"));
  const bar = box.appendChild(make("div", "draw-bar", "", { role: "toolbar", ariaLabel: "Drawing" }));
  const stage = box.appendChild(make("div", "draw-stage", "", { tabIndex: 0, role: "application" }));
  const [still, live] = [stage.appendChild(make("canvas", "")), stage.appendChild(make("canvas", ""))]; // what is there, and what is being done
  const said = box.appendChild(make("p", "draw-said", "", { ariaLive: "polite" }));
  const bad = stage.appendChild(make("p", "draw-bad", "", { hidden: true, role: "alert" }));
  const less = stage.appendChild(make("p", "draw-less"));
  const say = (text) => (said.textContent = text);

  let base, mark, all; // as it is in the file, and with what is not saved yet
  let byId = new Map();
  let broken; // why the file cannot be read now. What was read last is still here, and what is drawn waits
  const pending = []; // { edit, quick, step }
  let turn = Promise.resolve();
  const steps = []; // what the person has done here: { all, from, to, alone, old, back }
  let done = 0; // how many of them that are not undone
  let view = { x: 0, y: 0, scale: 1 };
  let moved = false; // the person has chosen what to look at. Until then all of it is in sight
  let [width, height] = [0, 0];
  let picks = new Set();
  let act; // what the pointer does now: { move, up, cancel }
  let field; // the text somebody writes: { save }
  let hidden = new Set(); // things that are drawn on `live` for the moment
  let show = () => {}; // draws them
  let hasPen = false; // then fingers only move the paper
  let gone = false;
  let { tool = "pen", color = "ink", size = 1, fill = false } = minna.state.remembered["draw/with"] ?? {};
  if (!SIZES[size]) size = 1;

  // ------------------------------------------------------------------ the file

  const known = (next) => ((all = next), (byId = mapOf(next)), (picks = new Set([...picks].filter((one) => byId.has(one)))));
  const replay = (from) => pending.reduce((a, { edit }) => edit(a), from);
  async function read() {
    try {
      follow();
      const now = await minna.files.read(file);
      const next = parse(words.decode(now.bytes));
      if (now.mark !== mark) others(now.mark);
      [base, mark, broken] = [next, now.mark, undefined];
      known(replay(base));
      bad.hidden = true;
    } catch (e) {
      broken = e;
      if (gone) throw e;
      bad.hidden = false;
      bad.classList.toggle("over", !!all);
      bad.textContent = all ? `The file cannot be read just now. What you draw is saved as soon as it can: ${e.message}` : `This drawing cannot be read, and is left as it is: ${e.message}`;
      throw e;
    }
  }
  /** To the file's new name, if it has got one. */
  function follow() {
    if (mark && !minna.files.all.some((f) => f.id === file)) file = minna.files.all.find((f) => f.mark === mark && /\.ink$/i.test(f.id))?.id ?? file;
  }
  /** Somebody else has changed the file: Minna's own undo of a step here, or anybody. */
  function others(now) {
    const [i, k] = [steps.findIndex((s) => s.from === now), steps.findLastIndex((s) => s.to === now)];
    if (!pending.length && i >= 0 && i < done) done = i;
    else if (!pending.length && k >= 0) done = k + 1;
    else for (const s of steps) s.old = true;
  }
  /** Too much is there already, so one can look and take away. The room that is left is for what is under way. */
  const tooLarge = (a) => a.things.length > ENOUGH || bytesOf(a) > MOST - 1000;
  const full = () => all.things.length >= ENOUGH || bytesOf(all) > MOST * 0.95;
  const tooMuch = () => minna.say(`This drawing is full: ${ENOUGH.toLocaleString("en")} things, or 10 MB, are the most. Take something away, or begin another.`);
  /** One change and one step to undo. It is seen at once, and is made again in what is there if somebody else was first.
   *  `quick`: more of the same may come at once, and they are saved together. False if there is no room for it. */
  function change(edit, quick, step) {
    if (!all) return false;
    const next = edit(all);
    if (next === all) return true;
    // If somebody else has made it so large while a line was drawn, the line is kept all the same: see `leave`.
    if (tooLarge(next) && !tooLarge(all)) return draw(), tooMuch(), false;
    if (!step) {
      steps.splice(done, Infinity, (step = { all: differs(all, next) }));
      if (steps.length > 200) steps.shift();
      done = steps.length;
    } else step = undefined;
    known(next);
    pending.push({ edit, quick, step });
    clearTimeout(rest);
    since ??= Date.now();
    if (quick && Date.now() - since < 3000) rest = setTimeout(flush, 800);
    else void flush();
    draw();
    return true;
  }
  let rest, since;
  function flush() {
    clearTimeout(rest);
    since = undefined;
    return (turn = turn.then(save).catch((e) => void (broken || minna.say(`The drawing is not saved yet: ${e.message}`))));
  }
  /** Minna undoes whole files. Here one line at a time, also of several that were saved together, and when an agent has written since. */
  function undo(back) {
    const step = steps[back ? done - 1 : done];
    if (!step || (back ? step.alone && !step.old && !pending.length && step.to === mark : !step.back)) return false; // Minna's own
    done += back ? -1 : 1;
    step.back = back;
    for (const s of steps) s.old = true;
    const was = all;
    change((a) => again(a, step.all, back), false, step);
    say(all === was ? "Somebody else has changed it since, so it is left" : back ? "Undone" : "Done again");
    return true;
  }
  async function save() {
    for (let tries = 0; pending.length && !broken; ) {
      follow();
      const some = pending.slice(0, pending[0].quick ? (pending.findIndex((p) => !p.quick) + 1 || pending.length + 1) - 1 : 1);
      const next = some.reduce((a, { edit }) => edit(a), base);
      const saved = next === base ? { ok: true, mark } : await minna.files.save(file, write(next), mark);
      if (saved.ok) {
        for (const { step } of some) if (step) Object.assign(step, { from: mark, to: saved.mark, alone: some.length === 1 });
        [base, mark, tries] = [next, saved.mark, 0];
        pending.splice(0, some.length);
      } else if (++tries > 5) throw new Error("somebody else changes it all the time");
      else {
        await read();
        draw();
      }
    }
  }
  /** When there will be no more tries: what could not be saved goes to a file of its own. */
  async function leave() {
    act?.up();
    letGo();
    field?.save();
    await flush();
    if (!pending.length) return;
    try {
      if (broken) await read();
      await save();
    } catch {
      // All of it, or only what is new if that is too much for one file.
      const kept = write(bytesOf(all) < MOST - 1000 ? all : replay({ drawing: 1, things: [] }));
      const name = file.replace(/(\.ink)?$/i, ` kept ${Date.now().toString(36)}.ink`);
      if ((await minna.files.save(name, kept)).ok) pending.length = 0;
      minna.say(`What was drawn could not be saved in ${file.split("/").pop()}, so it is in ${name.split("/").pop()}.`);
    }
  }

  // ------------------------------------------------------------------ what is seen

  const look = () => ({ view, dark: minna.state.dark });
  let frame = 0;
  let whole = false;
  /** `only` what is being done, unless something else has changed too. */
  function draw(only = false) {
    whole ||= !only;
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      if (gone || !all) return;
      if (whole) {
        repaint();
        buttons();
        field?.place();
      }
      whole = false;
      overlay();
    });
  }
  let painted; // what `still` shows: { things, count, view, hidden, dark, work }
  let calm;
  function repaint() {
    const now = { things: all.things, view, hidden, dark: minna.state.dark, w: still.width, h: still.height };
    const same = painted && ["hidden", "dark", "w", "h"].every((k) => painted[k] === now[k]);
    clearTimeout(calm);
    if (same && painted.work > HEAVY && painted.view !== view && painted.things === all.things) {
      // The picture itself is moved, and is made anew when the hand rests.
      const { x, y, scale } = painted.view;
      still.style.transform = `matrix(${view.scale / scale}, 0, 0, ${view.scale / scale}, ${(x - view.x) * view.scale}, ${(y - view.y) * view.scale})`;
      calm = setTimeout(() => ((painted = undefined), draw()), 150);
      return;
    }
    still.style.transform = "";
    // What has come last is put on what is there.
    const on = same && painted.view === view && painted.things.length <= all.things.length && painted.things.every((t, i) => t === all.things[i]);
    const { work } = paint(still, on ? all.things.slice(painted.things.length) : all.things, byId, { ...look(), only: (t) => !hidden.has(t.id), on });
    painted = { ...now, work };
  }
  const boxFor = (ids, map = byId) => around([...ids].map((one) => map.get(one)).filter(Boolean).map((t) => boxOf(t, map, measure)));
  const corners = ([l, t, r, b]) => [[l, t], [r, t], [r, b], [l, b]];
  const single = () => { const t = picks.size === 1 && byId.get([...picks][0]); return isEnds(t) && t; };
  function overlay() {
    const ctx = paint(live, [], byId, look());
    const px = 1 / view.scale;
    show(ctx);
    if (!picks.size || act?.quiet) return;
    ctx.strokeStyle = ctx.fillStyle = getComputedStyle(stage).getPropertyValue("--blue") || "#1d4fb8";
    ctx.lineWidth = 1.5 * px;
    const dot = ([x, y]) => (ctx.beginPath(), ctx.arc(x, y, 5 * px, 0, 7), ctx.fill());
    const t = single();
    if (t) return void endsOf(t, byId, measure)?.forEach(dot);
    const b = boxFor(picks);
    if (!Number.isFinite(b[0])) return;
    const air = 6 * px;
    const out = [b[0] - air, b[1] - air, b[2] + air, b[3] + air];
    ctx.strokeRect(out[0], out[1], out[2] - out[0], out[3] - out[1]);
    corners(out).forEach(dot);
  }
  const middle = () => [view.x + stage.clientWidth / 2 / view.scale, view.y + stage.clientHeight / 2 / view.scale];
  function zoom(by, [x, y] = middle()) {
    const scale = Math.max(0.05, Math.min(16, view.scale * by));
    moved = true;
    view = { scale, x: x - ((x - view.x) * view.scale) / scale, y: y - ((y - view.y) * view.scale) / scale };
    draw();
  }
  const pan = (dx, dy) => ((moved = true), (view = { ...view, x: view.x + dx / view.scale, y: view.y + dy / view.scale }), draw());
  function fitAll() {
    const b = boxFor(byId.keys());
    const [w, h] = [stage.clientWidth, stage.clientHeight];
    if (!Number.isFinite(b[0])) view = { x: -w / 2, y: -h / 2, scale: 1 };
    else {
      const scale = Math.max(0.05, Math.min(1, (w - 60) / (b[2] - b[0] || 1), (h - 60) / (b[3] - b[1] || 1)));
      view = { scale, x: (b[0] + b[2]) / 2 - w / 2 / scale, y: (b[1] + b[3]) / 2 - h / 2 / scale };
    }
    draw();
  }

  // ------------------------------------------------------------------ the buttons

  const press = (name, title, run, inside) => { const it = make("button", "draw-tool", "", { title, ariaLabel: title.replace(/ \(.*/, ""), tabIndex: -1, onclick: (e) => { run(); if (e.detail) stage.focus({ preventScroll: true }); } }); /* by the mouse: the keys are for the paper again */ it.dataset.name = name; it.append(inside); return it; };
  const group = (name, ...some) => { const it = make("div", "draw-group", "", { role: "group", ariaLabel: name }); it.append(...some); return it; };
  bar.append(
    group("Tools", ...TOOLS.map(([name, title, key]) => press(name, `${title} (${key.toUpperCase()})`, () => use(name), icon(name)))),
    group("Colours", ...Object.keys(COLORS).map((name) => press(name, name[0].toUpperCase() + name.slice(1), () => style({ color: name }), make("i", "")))),
    group("Sizes", ...SIZES.map(([title, width], i) => press(`size${i}`, title, () => style({ size: i }), Object.assign(make("b", ""), { style: `height:${width}px` })))),
    group("Changes", press("fill", "Filled", () => style({ fill: !fill }), icon("box")), press("drop", "Remove (Delete)", () => drop(), "×")),
    group("Nearer and farther", press("less", "Farther away (−)", () => zoom(1 / 1.25), "−"), press("more", "Nearer (+)", () => zoom(1.25), "+"), press("all", "All of it (0)", fitAll, "All")),
  );
  bar.onkeydown = (e) => {
    const some = [...bar.querySelectorAll("button:not(:disabled)")];
    const at = some.indexOf(e.target);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: some.length - 1 }[e.key];
    if (to === undefined || at < 0) return;
    e.preventDefault();
    some.at(to % some.length).focus();
  };
  bar.addEventListener("focusin", (e) => { for (const it of bar.querySelectorAll("button")) it.tabIndex = it === e.target ? 0 : -1; });
  function buttons() {
    const on = { [tool]: 1, [color]: 1, [`size${size}`]: 1, ...(fill && { fill: 1 }) };
    for (const it of bar.querySelectorAll("button")) {
      const { name } = it.dataset;
      if (!["drop", "less", "more", "all"].includes(name)) it.ariaPressed = !!on[name];
      if (COLORS[name]) it.style.setProperty("--it", COLORS[name][+minna.state.dark]);
      if (name === "drop") it.disabled = !picks.size;
    }
    if (!bar.querySelector('button[tabindex="0"]:not(:disabled)')) bar.querySelector("button").tabIndex = 0;
    stage.dataset.tool = tool;
    const some = told !== all && unseen(all);
    if (told !== all) less.textContent = some ? `${some} ${some === 1 ? "thing" : "things"} in the file cannot be shown.` : "";
    if (told !== all) stage.ariaLabel = `Drawing: ${tell((told = all)).slice(0, 500)}. ${less.textContent} Page Down goes from thing to thing, arrows move, Enter writes, Delete removes.`;
  }
  let told; // the drawing that is in the label
  // In a moment, since a text is also ended by the page being taken away, and nothing may be remembered in the midst of that.
  const keep = () => queueMicrotask(() => gone || minna.remember("draw/with", { tool, color, size, fill }));
  function use(name) {
    tool = name;
    if (name !== "pick") picks.clear();
    keep();
    draw();
  }
  /** For what is picked, and for what is drawn from now on. */
  function style(more) {
    ({ color, size, fill } = { color, size, fill, ...more });
    keep();
    if (!picks.size) return draw();
    const ids = new Set(picks);
    const [, width, letters] = SIZES[size];
    change((a) => set(a, ids, "color" in more ? { color } : "fill" in more ? { fill: fill || undefined } : { width, size: letters }));
  }
  const looks = () => ({ color, width: SIZES[size][1] });
  function drop() {
    if (!picks.size) return;
    const ids = new Set(picks);
    say(`${ids.size === 1 ? nameOf(byId.get([...ids][0])) : `${ids.size} things`} removed`);
    change((a) => remove(a, ids, measure));
    stage.focus({ preventScroll: true });
  }

  // ------------------------------------------------------------------ the pointer

  const at = (e) => {
    const r = stage.getBoundingClientRect();
    const much = r.width / stage.offsetWidth || 1; // the sheet may lie on a wall that is made smaller
    return [view.x + (e.clientX - r.left) / much / view.scale, view.y + (e.clientY - r.top) / much / view.scale];
  };
  const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) * view.scale;
  const hitAt = (p, e) => hit(all.things, byId, measure, p, (e?.pointerType === "touch" ? 14 : 6) / view.scale);
  const joins = (p, e) => { const t = hitAt(p, e); return t && !isEnds(t) ? t.id : undefined; };
  /** Shows things on `live`, and those with the same id not on `still`, until it is over. */
  function lift(ids, some) {
    if (ids.size !== hidden.size || [...ids].some((one) => !hidden.has(one))) (hidden = ids), draw();
    const map = new Map([...byId, ...some.map((t) => [t.id, t])]);
    show = (ctx) => {
      paint(live, some, map, look());
      return ctx;
    };
    draw(true);
  }
  /** Takes a thing away from the picture. Among very many it is wiped out, with what crosses it, until the hand lets go. */
  function wipe(t, ids) {
    if (painted?.hidden === hidden && painted.view === view && painted.work > HEAVY) {
      const ctx = still.getContext("2d");
      ctx.globalCompositeOperation = "destination-out";
      paint(still, [t], byId, { ...look(), on: true });
      ctx.globalCompositeOperation = "source-over";
      painted.hidden = ids;
    }
    lift(ids, []);
  }
  function over() {
    act = undefined;
    live.style.transform = "";
    hidden = new Set();
    show = () => {};
    draw();
  }

  const ACTS = {
    pan(p, e) {
      let last = [e.clientX, e.clientY];
      return { quiet: true, move: (_, now) => (pan(last[0] - now.clientX, last[1] - now.clientY), (last = [now.clientX, now.clientY])), up: over };
    },
    pen(p, e) {
      const one = { id: id(), type: "pen", ...looks(), points: [] };
      const put = (now) => { const q = at(now); if (now.pointerType === "pen") q.push(now.pressure); const was = one.points.at(-1); if (!was || far(q, was) > 0.7) one.points.push(q); };
      put(e);
      const see = () => lift(hidden, [{ ...one, points: one.points.slice() }]);
      see();
      return {
        move(_, now) { for (const each of now.getCoalescedEvents?.().length ? now.getCoalescedEvents() : [now]) put(each); see(); },
        up() { over(); const done = { ...one, points: thin(one.points, 0.35 / Math.min(2, Math.max(0.5, view.scale))) }; change((a) => add(a, done), true); },
        few: () => one.points.length < 6,
      };
    },
    rub(p, e) {
      const ids = new Set();
      const go = (q, now) => { const t = hitOther(q, now, ids); if (!t) return; ids.add(t.id); wipe(t, new Set(ids)); };
      go(p, e);
      return { quiet: true, move: (_, now) => { for (const each of now.getCoalescedEvents?.().length ? now.getCoalescedEvents() : [now]) go(at(each), now); }, up() { over(); if (ids.size) change((a) => remove(a, ids, measure)); }, few: () => !ids.size };
    },
    shape(p, e) {
      let one;
      const see = (q) => {
        one = { id: one?.id ?? id(), type: tool, x: Math.min(p[0], q[0]), y: Math.min(p[1], q[1]), w: Math.abs(q[0] - p[0]) || 1, h: Math.abs(q[1] - p[1]) || 1, ...looks(), size: SIZES[size][2], ...(fill && { fill: true }) };
        lift(hidden, [one]);
      };
      see(p);
      return {
        move: (q, now) => see(now.shiftKey ? [p[0] + Math.sign(q[0] - p[0]) * Math.max(Math.abs(q[0] - p[0]), Math.abs(q[1] - p[1])), p[1] + Math.sign(q[1] - p[1]) * Math.max(Math.abs(q[0] - p[0]), Math.abs(q[1] - p[1]))] : q),
        up() { over(); if (one.w * view.scale < 6 && one.h * view.scale < 6) Object.assign(one, { x: p[0] - 80, y: p[1] - 40, w: 160, h: 80 }); born(fit(add({ things: [] }, one), new Set([one.id]), [0, 0, 1, 1], [0, 0, 1, 1]).things[0]); },
        few: () => one.w < 6 && one.h < 6,
      };
    },
    ends(p, e, old, side = "to") {
      const one = old ? { ...old } : { id: id(), type: tool, from: joins(p, e) ?? p, to: p, ...looks(), size: SIZES[size][2] };
      const other = side === "to" ? "from" : "to";
      let q = p;
      const see = (now, e) => {
        q = now;
        const to = joins(q, e);
        one[side] = to && to !== one[other] ? to : q;
        lift(old ? new Set([old.id]) : hidden, [{ ...one }]);
      };
      return {
        move: see,
        up() {
          over();
          const point = (v) => (typeof v === "string" ? v : v.map((n) => Math.round(n * 10) / 10));
          const done = { ...one, from: point(one.from), to: point(one.to) };
          if (old) change((a) => set(a, new Set([old.id]), { [side]: done[side] }));
          else if (far(p, q) > 6) born(done);
        },
        few: () => far(p, q) < 6,
      };
    },
    pick(p, e) {
      const slack = (e.pointerType === "touch" ? 22 : 10) / view.scale;
      const line = single();
      const tips = line && endsOf(line, byId, measure);
      const tip = tips ? tips.findIndex((q) => far(q, p) < slack * view.scale) : -1;
      if (tip >= 0) return ACTS.ends(p, e, line, tip ? "to" : "from");
      const b = picks.size && !line && boxFor(picks);
      const air = 6 / view.scale;
      const corner = b ? corners([b[0] - air, b[1] - air, b[2] + air, b[3] + air]).findIndex((q) => far(q, p) < slack * view.scale) : -1;
      if (corner >= 0) return pull(p, b, (q, now) => {
        const [l, r] = [corner === 0 || corner === 3, corner < 2];
        const next = [l ? Math.min(b[0] + q[0] - p[0], b[2] - 4) : b[0], r ? Math.min(b[1] + q[1] - p[1], b[3] - 4) : b[1], l ? b[2] : Math.max(b[2] + q[0] - p[0], b[0] + 4), r ? b[3] : Math.max(b[3] + q[1] - p[1], b[1] + 4)];
        if (now.shiftKey) {
          const much = Math.max((next[2] - next[0]) / (b[2] - b[0] || 1), (next[3] - next[1]) / (b[3] - b[1] || 1));
          const [w, h] = [(b[2] - b[0]) * much, (b[3] - b[1]) * much];
          (l ? (next[0] = b[2] - w) : (next[2] = b[0] + w)), (r ? (next[1] = b[3] - h) : (next[3] = b[1] + h));
        }
        return next;
      });
      const t = hitAt(p, e);
      if (!t) {
        const before = e.shiftKey ? new Set(picks) : new Set();
        picks = new Set(before);
        let q = p;
        const area = () => [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])];
        draw(true);
        show = (ctx) => { const [l, top, r, end] = area(); ctx.strokeStyle = "#8886"; ctx.lineWidth = 1 / view.scale; ctx.strokeRect(l, top, r - l, end - top); };
        return { move(now) {
          q = now;
          const [l, top, r, end] = area();
          picks = new Set([...before, ...[...byId.values()].filter((x) => { const y = boxOf(x, byId, measure); return y && y[0] >= l && y[1] >= top && y[2] <= r && y[3] <= end; }).map((x) => x.id)]);
          draw(true);
        }, up: over };
      }
      if (e.shiftKey) picks.has(t.id) ? picks.delete(t.id) : picks.add(t.id);
      else if (!picks.has(t.id)) picks = new Set([t.id]);
      draw();
      const from = boxFor(picks);
      const a = Number.isFinite(from[0]) ? from : [0, 0, 1, 1];
      return pull(p, a, (q) => a.map((n, i) => n + q[i % 2] - p[i % 2]));
    },
  };
  const hitOther = (q, e, ids) => hit(ids.size ? all.things.filter((t) => !ids.has(t?.id)) : all.things, byId, measure, q, (e.pointerType === "touch" ? 10 : 5) / view.scale);
  /** Moves or scales what is picked, which is in the box `a`, to the one that `how` gives. */
  function pull(p, a, how) {
    const ids = new Set(picks);
    const few = { things: all.things.filter((t) => isGood(t) && (ids.has(t.id) || (isEnds(t) && (ids.has(t.from) || ids.has(t.to))))) };
    const both = new Set(few.things.map((t) => t.id));
    const heavy = few.things.reduce((sum, t) => sum + (t.points?.length ?? 4), 0) > HEAVY;
    let b;
    return {
      move(q, now) {
        if (!b && far(p, q) < 4) return;
        const first = !b;
        b = how(q, now);
        act.quiet = true;
        if (heavy) {
          // Drawn once, and then that picture is moved.
          if (first) lift(both, few.things);
          const [sx, sy] = [(b[2] - b[0]) / (a[2] - a[0] || 1), (b[3] - b[1]) / (a[3] - a[1] || 1)];
          live.style.transform = `matrix(${sx}, 0, 0, ${sy}, ${(b[0] - view.x + (view.x - a[0]) * sx) * view.scale}, ${(b[1] - view.y + (view.y - a[1]) * sy) * view.scale})`;
          return;
        }
        lift(both, fit(few, ids, a, b).things);
        const paintThem = show;
        show = (ctx) => { paintThem(ctx); ctx.strokeStyle = getComputedStyle(stage).getPropertyValue("--blue"); ctx.lineWidth = 1.5 / view.scale; ctx.strokeRect(b[0], b[1], b[2] - b[0], b[3] - b[1]); };
      },
      up() { over(); if (b) change((all) => fit(all, ids, a, b)); },
    };
  }
  /** A new shape, which is picked, so that one can move it or write in it. */
  function born(t) {
    if (!change((a) => add(a, t))) return;
    picks = new Set([t.id]);
    tool = "pick";
    keep();
    say(`${nameOf(t)} added`);
    draw();
  }

  const down = new Map(); // pointers
  let pinch;
  stage.onpointerdown = (e) => {
    if (!all || e.target.closest("textarea")) return;
    // A hand rests on the paper while the pen writes.
    if (e.pointerType === "touch" && [...down.values()].some((x) => x.pointerType === "pen")) return void e.preventDefault();
    if (field) field.save();
    if (e.pointerType === "pen") {
      hasPen = true;
      if (down.size) {
        if (act?.few?.()) over();
        else act?.up();
        down.clear();
        pinch = undefined;
      }
    }
    if (e.button > 1 && e.button !== 5) return;
    e.preventDefault(); // or Minna would pull something
    stage.focus({ preventScroll: true });
    stage.setPointerCapture(e.pointerId);
    down.set(e.pointerId, e);
    moved = true;
    if (down.size === 2 && e.pointerType === "touch") {
      // Two fingers move the paper. What the first had just begun was no line.
      if (act?.few?.()) over();
      else act?.up();
      const [a, b] = down.values();
      return void (pinch = { a, b });
    }
    if (down.size > 1) return;
    const p = at(e);
    const kind = e.button === 1 || space || tool === "pan" || (e.pointerType === "touch" && hasPen) || (full() && tool !== "pick" && tool !== "rub" && (tooMuch(), true)) ? "pan" : e.button === 5 ? "rub" : tool === "box" || tool === "oval" ? "shape" : tool === "arrow" || tool === "line" ? "ends" : tool;
    if (kind === "text") return void (act = { move() {}, up() { over(); begin(p); } });
    act = ACTS[kind](p, e);
    draw(true);
  };
  stage.onpointermove = (e) => {
    if (!down.has(e.pointerId)) return;
    if (pinch) {
      const { a, b } = pinch;
      const was = [a, b].map((x) => down.get(x.pointerId));
      down.set(e.pointerId, e);
      const now = [a, b].map((x) => down.get(x.pointerId));
      if (was.some((x) => !x) || now.some((x) => !x)) return;
      const mid = ([x, y]) => ({ clientX: (x.clientX + y.clientX) / 2, clientY: (x.clientY + y.clientY) / 2 });
      const wide = ([x, y]) => Math.hypot(x.clientX - y.clientX, x.clientY - y.clientY) || 1;
      pan(mid(was).clientX - mid(now).clientX, mid(was).clientY - mid(now).clientY);
      return zoom(wide(now) / wide(was), at(mid(now)));
    }
    down.set(e.pointerId, e);
    act?.move(at(e), e);
  };
  stage.onpointerup = stage.onpointercancel = (e) => {
    if (!down.delete(e.pointerId)) return;
    if (pinch) return void (down.size || (pinch = undefined));
    act?.up();
  };
  stage.ondblclick = (e) => {
    if (tool !== "pick" || !all || e.target.closest("textarea")) return;
    const t = hitAt(at(e), e);
    if (t && t.type !== "pen") begin(undefined, t);
    else if (!t) begin(at(e));
  };
  stage.addEventListener("wheel", (e) => {
    if (e.target.closest("textarea")) return;
    e.preventDefault();
    const much = e.deltaMode ? 24 : 1;
    if (e.ctrlKey || e.metaKey) zoom(Math.exp((-e.deltaY * much) / 400), at(e));
    else pan(...(e.shiftKey && !e.deltaX ? [e.deltaY * much, 0] : [e.deltaX * much, e.deltaY * much]));
  }, { passive: false });

  // ------------------------------------------------------------------ words

  /** Words in a thing, or new ones at a point. */
  function begin(p, t) {
    if (field) return;
    if (full()) return tooMuch();
    const old = t ? wordsOf(t) : "";
    const letters = t ? sizeOf(t) : SIZES[size][2];
    const mine = make("textarea", "draw-field", "", { value: old, ariaLabel: t ? `The words of: ${nameOf(t)}` : "New text", spellcheck: false });
    const b = t && boxOf(t, byId, measure);
    const inside = t && t.type !== "text";
    const from = b ? (inside ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : [b[0], b[1]]) : [p[0], p[1] - letters * 0.65];
    const place = () => {
      const [w, h] = measure(mine.value || " ", letters);
      const wide = Math.max(60, (inside && !isEnds(t) ? b[2] - b[0] : w + letters) * view.scale);
      const high = Math.max(h, letters * 1.3) * view.scale;
      const [x, y] = [(from[0] - view.x) * view.scale, (from[1] - view.y) * view.scale];
      Object.assign(mine.style, { fontSize: `${letters * view.scale}px`, width: `${wide}px`, height: `${high + 2}px`, left: `${inside ? x - wide / 2 : x}px`, top: `${inside ? y - high / 2 : y}px`, textAlign: inside ? "center" : "left", color: colorOf(t ?? { color }, minna.state.dark) });
    };
    let done = false;
    const save = () => {
      if (done) return;
      done = true;
      field = undefined;
      const text = mine.value.replace(/\s+$/, "");
      const focus = document.activeElement === mine;
      mine.remove();
      hidden = new Set();
      if (focus && !gone) stage.focus({ preventScroll: true });
      if (text === old) return draw();
      if (!t) return born({ id: id(), type: "text", x: Math.round(from[0]), y: Math.round(from[1]), text, color, size: letters });
      const spare = { id: id(), type: "text", x: Math.round(b[0]), y: Math.round(b[1]), text, size: letters };
      // Somebody else may have taken the thing away meanwhile. The words are not lost with it.
      change((a) => (!a.things.some((x) => x?.id === t.id) ? (text ? add(a, spare) : a) : text || t.type !== "text" ? set(a, new Set([t.id]), { text: text || (t.type === "text" ? "" : undefined) }) : remove(a, new Set([t.id]), measure)));
    };
    field = { save, place };
    if (t?.type === "text") hidden = new Set([t.id]);
    mine.oninput = place;
    mine.onblur = () => document.hasFocus() && save();
    mine.onkeydown = (e) => {
      e.stopPropagation(); // these are letters, and not for Minna
      if (e.isComposing || (e.key !== "Escape" && !(e.key === "Enter" && (e.ctrlKey || e.metaKey)))) return;
      e.preventDefault();
      save();
    };
    stage.append(mine);
    place();
    draw();
    mine.focus();
    mine.select();
  }

  // ------------------------------------------------------------------ the keyboard

  let space = false;
  let nudge; // arrows that are held make one step: { ids, dx, dy, way }
  function letGo() {
    if (!nudge) return;
    const { ids, a, b, dx, dy } = nudge;
    nudge = undefined;
    over();
    if (a) change((all) => fit(all, ids, a, b));
    else if (dx || dy) change((all) => move(all, ids, dx, dy));
  }
  stage.onkeydown = (e) => {
    if (!all || e.target !== stage) return;
    moved = true;
    const ctrl = e.ctrlKey || e.metaKey;
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    const things = all.things.filter(isGood);
    const one = picks.size === 1 ? byId.get([...picks][0]) : undefined;
    const key = e.key.toLowerCase();
    if (ctrl && !e.altKey && key === "a") {
      picks = new Set(byId.keys());
      tool = "pick";
      say(`${picks.size} things picked`);
      draw();
    } else if (ctrl && !e.altKey && key === "d" && !e.shiftKey) {
      if (picks.size && full()) tooMuch();
      else if (picks.size) {
        const ids = new Set(picks);
        const names = [];
        let made;
        if (!change((a) => { let n = 0; const [next, some] = copy(a, ids, () => (names[n++] ??= id())); made ??= some; return next; })) return e.preventDefault();
        picks = made;
        say(`${made.size === 1 ? "A copy" : `${made.size} copies`} made`);
        draw();
      }
    } else if (ctrl && !e.altKey && ((key === "z" && !e.shiftKey) || key === "y" || key === "z")) {
      if (!undo(key === "z" && !e.shiftKey)) return;
    } else if (ctrl) return; // Minna's own
    else if (step && picks.size) {
      nudge ??= { ids: new Set(picks), dx: 0, dy: 0 };
      const by = e.shiftKey ? 1 : 10;
      if (e.altKey) {
        const { ids } = nudge;
        nudge.a ??= boxFor(ids);
        const [l, t, r, b] = (nudge.b ??= nudge.a);
        nudge.b = [l, t, Math.max(l + 4, r + step[0] * by), Math.max(t + 4, b + step[1] * by)];
        hidden = new Set();
        const some = fit({ things: things.filter((t) => ids.has(t.id)) }, ids, nudge.a, nudge.b).things;
        lift(ids, some);
      } else if (!nudge.a) {
        (nudge.dx += step[0] * by), (nudge.dy += step[1] * by);
        lift(nudge.ids, move({ things: things.filter((t) => nudge.ids.has(t.id)) }, nudge.ids, nudge.dx, nudge.dy).things);
      }
    } else if (step && !e.altKey) pan(step[0] * 60, step[1] * 60);
    else if (e.altKey) return;
    else if ((e.key === "PageDown" || e.key === "PageUp") && things.length) {
      const last = things.findIndex((t) => t.id === [...picks].at(-1));
      const next = things[(last + (e.key === "PageDown" ? 1 : last < 0 ? 0 : -1) + things.length) % things.length];
      if (!e.shiftKey) picks.clear();
      picks.delete(next.id);
      picks.add(next.id);
      tool = "pick";
      say(`${nameOf(next)}, ${things.indexOf(next) + 1} of ${things.length}`);
      const b = boxOf(next, byId, measure);
      const [w, h] = [stage.clientWidth / view.scale, stage.clientHeight / view.scale];
      if (b && (b[0] < view.x || b[1] < view.y || b[2] > view.x + w || b[3] > view.y + h)) view = { ...view, x: (b[0] + b[2]) / 2 - w / 2, y: (b[1] + b[3]) / 2 - h / 2 };
      draw();
    } else if (e.key === "Enter" && full()) tooMuch();
    else if (e.key === "Enter") {
      const [x, y] = middle().map(Math.round);
      if (tool === "arrow" || tool === "line" || (tool === "pick" && picks.size === 2)) {
        const two = picks.size === 2 && [...picks].filter((p) => !isEnds(byId.get(p)));
        born({ id: id(), type: tool === "line" ? "line" : "arrow", from: two?.length === 2 ? two[0] : [x - 80, y], to: two?.length === 2 ? two[1] : [x + 80, y], ...looks() });
      } else if (one && one.type !== "pen") begin(undefined, one);
      else if (tool === "text") begin([x, y]);
      else if (tool === "box" || tool === "oval") born({ id: id(), type: tool, x: x - 80, y: y - 40, w: 160, h: 80, ...looks(), size: SIZES[size][2], ...(fill && { fill: true }) });
      else return;
    } else if (e.key === "Delete" || e.key === "Backspace") drop();
    else if (e.key === "Escape" && (picks.size || act)) (over(), picks.clear(), draw());
    else if (e.key === " ") space = true;
    else if (e.key === "+" || e.key === "=") zoom(1.25);
    else if (e.key === "-") zoom(1 / 1.25);
    else if (e.key === "0") fitAll();
    else {
      const found = TOOLS.find(([, , k]) => k === key);
      if (!found) return;
      // Two that are picked stay so for an arrow between them.
      const two = picks.size === 2 && (key === "a" || key === "l") ? new Set(picks) : undefined;
      use(found[0]);
      if (two) picks = two;
      say(found[1]);
    }
    e.preventDefault();
    e.stopPropagation();
  };
  stage.onkeyup = (e) => {
    if (e.key === " ") space = false;
    if (e.key.startsWith("Arrow")) letGo();
  };
  stage.onblur = () => ((space = false), letGo());

  // ------------------------------------------------------------------ from the beginning to the end

  function resize() {
    const [w, h] = [stage.clientWidth, stage.clientHeight];
    if (!w || !h) return;
    if (all && !moved) fitAll();
    else view = { ...view, x: view.x + (width - w) / 2 / view.scale, y: view.y + (height - h) / 2 / view.scale }; // the middle stays
    [width, height] = [w, h];
    sized(still, w, h);
    sized(live, w, h);
    field?.place();
    whole = true;
    draw();
  }
  const watcher = new ResizeObserver(resize);
  watcher.observe(stage);
  useFace(getComputedStyle(box).fontFamily);
  void document.fonts.ready.then(() => (useFace(getComputedStyle(box).fontFamily), (painted = undefined), draw()));
  const stop = minna.watch(() => minna.files.get(file)?.mark, () => {
    turn = turn.then(async () => {
      if (all && minna.files.get(file)?.mark === mark) return;
      await read();
      resize();
      if (pending.length) void flush();
    }).catch(() => {}); // it is told of
  });
  // Nothing waits when one goes somewhere else.
  addEventListener("blur", flush);
  document.addEventListener("visibilitychange", flush);
  const dark = minna.watch(() => minna.state.dark, () => draw());
  const staying = minna.leaving(leave);
  return {
    stop() {
      gone = true; // nothing more is drawn or remembered, and what is not finished is saved
      letGo();
      void leave();
      removeEventListener("blur", flush);
      document.removeEventListener("visibilitychange", flush);
      cancelAnimationFrame(frame);
      for (const end of [stop, dark, staying]) end();
      watcher.disconnect();
      box.remove();
    },
  };
}

/** A drawing in a note, as it is now. */
function show(el, block, minna) {
  const box = el.appendChild(make("div", "draw-in"));
  const canvas = make("canvas", "", "", { role: "img" });
  const note = make("p", "draw-note");
  const file = () => minna.files.get(block.name);
  const open = make("button", "btn alt draw-open", "Change the drawing", { onclick: () => file() && minna.run("open", file().id) });
  let all, was, mark;
  let near = false;
  let gone = false;
  function draw() {
    if (gone || !all || !box.clientWidth) return;
    const byId = mapOf(all);
    const b = around([...byId.values()].map((t) => boxOf(t, byId, measure)));
    if (!Number.isFinite(b[0])) return void ((note.textContent = "An empty drawing."), box.replaceChildren(note, open));
    const air = 16;
    const [w, h] = [b[2] - b[0] + air * 2, b[3] - b[1] + air * 2];
    const scale = Math.min(1, box.clientWidth / w, 520 / h);
    sized(canvas, Math.round(w * scale), Math.round(h * scale));
    if (canvas.parentElement !== box || note.isConnected) box.replaceChildren(canvas, open);
    canvas.ariaLabel = `Drawing: ${tell(all).slice(0, 1000)}`;
    paint(canvas, all.things, byId, { view: { x: b[0] - air, y: b[1] - air, scale }, dark: minna.state.dark });
  }
  async function read() {
    const now = file();
    if (!near || gone || (now && now.id === was && now.mark === mark)) return;
    try {
      if (!now) throw new Error("it is not there");
      [was, mark] = [now.id, now.mark];
      all = parse(words.decode((await minna.files.read(now.id)).bytes));
      useFace(getComputedStyle(box).fontFamily);
      draw();
    } catch (e) {
      if (gone) return;
      all = was = undefined;
      note.textContent = `The drawing ${block.name} cannot be shown: ${e.message}`;
      box.replaceChildren(note);
    }
  }
  const stops = [minna.watch(() => [file()?.id, file()?.mark], () => void read()), minna.watch(() => minna.state.dark, draw)];
  const eye = new IntersectionObserver(([it]) => it.isIntersecting && ((near = true), void read()), { rootMargin: "600px", scrollMargin: "600px" });
  eye.observe(box);
  const wide = new ResizeObserver(draw);
  wide.observe(box);
  return {
    update(next) {
      const other = next.name !== block.name;
      block = next;
      if (other) void read();
    },
    stop() {
      gone = true;
      stops.forEach((stop) => stop());
      eye.disconnect();
      wide.disconnect();
      box.remove();
    },
  };
}

export function start(minna) {
  minna.add("file", { id: ".ink", title: "Drawing", mount: (el, props) => mount(el, props, minna) });
  minna.add("drawing", { id: "draw", title: "Drawing", fits: (block) => block.type === "embed" && /\.ink$/i.test(block.name), mount: (el, block) => show(el, block, minna) });
  async function begin() {
    const day = new Date().toLocaleDateString("sv");
    for (let i = 1; i < 1000; i++) {
      const name = `Drawing ${day}${i > 1 ? ` ${i}` : ""}.ink`;
      if (!minna.files.get(name) && (await minna.files.save(name, write({ drawing: 1, things: [] }))).ok) return name;
    }
  }
  minna.add("command", { id: "draw-new", title: "New drawing", at: "page", run: async () => { const name = await begin(); if (name) minna.run("open", name); } });
  minna.add("command", { id: "draw-here", title: "Drawing", at: "line", async run() {
    const hand = minna.writing;
    const name = await begin();
    if (!name) return;
    hand?.put(`![[${name}]]`);
    minna.run("open", name);
  } });
}
