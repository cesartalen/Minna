// A block of code in the language "flow" is drawn as boxes and arrows:
//
//   ```flow
//   Rain -> Umbrella
//   Umbrella -> Walk: dry feet
//   ```

const ROW = 34, GAP = 46, LETTER = 8.2;

/** What the lines say: the boxes in their order, the arrows, and lines that could not be read. */
function read(text) {
  const boxes = new Map(), arrows = [], odd = [];
  const box = (name) => boxes.get(name) ?? boxes.set(name, { name }).get(name);
  for (const line of text.split("\n").map((l) => l.trim()).filter(Boolean)) {
    const [way, ...said] = line.split(/:\s*/);
    const names = way.split(/\s*-+>\s*/);
    if (names.some((name) => !name)) odd.push(line);
    else names.map(box).forEach((to, i, all) => i && arrows.push({ from: all[i - 1], to, said: said.join(": ") }));
  }
  // As far down as it is arrows from the top, where nothing leads to it. In a ring that is the first that was written.
  const all = [...boxes.values()], tops = all.filter((box) => !arrows.some(({ to }) => to === box));
  for (const top of [...tops, ...all]) {
    if (top.row !== undefined) continue;
    top.row = 0;
    for (const next = [top]; next.length; ) {
      const from = next.shift();
      for (const { to } of arrows.filter((a) => a.from === from)) if (to.row === undefined) next.push(Object.assign(to, { row: from.row + 1 }));
    }
  }
  return { boxes: all, arrows, odd };
}

function make(tag, attrs = {}, ...inside) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  el.append(...inside);
  return el;
}

function draw(text) {
  const { boxes, arrows, odd } = read(text);
  const rows = Object.values(Object.groupBy(boxes, (box) => box.row));
  for (const box of boxes) box.w = Math.max(56, box.name.length * LETTER + 28);
  const wide = (row) => row.reduce((sum, box) => sum + box.w + 24, -24);
  const beside = Math.max(0, ...arrows.map(({ from, to, said }) => (to.row > from.row ? 0 : 44 + said.length * 7))); // room for arrows back up, on the right
  const w = Math.max(160, ...rows.map(wide)) + 2 * beside + 4, h = rows.length * (ROW + GAP) - GAP + 4;
  rows.forEach((row, i) => {
    let x = (w - wide(row)) / 2;
    for (const box of row) [box.x, box.y, x] = [x, i * (ROW + GAP) + 2, x + box.w + 24];
  });
  const lines = arrows.flatMap(({ from, to, said }) => {
    const [x1, x2] = [from.x + from.w / 2, to.x + to.w / 2];
    const down = to.y > from.y;
    // Back up again goes round on the right side.
    const right = Math.max(from.x + from.w, to.x + to.w);
    const d = down ? `M${x1} ${from.y + ROW} C${x1} ${from.y + ROW + GAP / 2} ${x2} ${to.y - GAP / 2} ${x2} ${to.y - 5}` : `M${from.x + from.w} ${from.y + ROW / 2} C${right + 34} ${from.y + ROW / 2} ${right + 34} ${to.y + ROW / 2} ${to.x + to.w + 5} ${to.y + ROW / 2}`;
    const label = make("text", down ? { x: (x1 + x2) / 2 + 8, y: (from.y + ROW + to.y) / 2 + 4 } : { x: right + 34, y: (from.y + to.y + ROW) / 2 + 4 }, said);
    return [make("path", { d, "marker-end": "url(#flow-tip)" }), label];
  });
  const svg = make("svg", { class: "flow", viewBox: `0 0 ${w} ${Math.max(h, 10)}`, width: w, height: Math.max(h, 10), role: "img", "aria-label": arrows.map((a) => `${a.from.name} leads to ${a.to.name}`).join(", ") || "An empty chart" },
    make("defs", {}, make("marker", { id: "flow-tip", viewBox: "0 0 8 8", refX: 4, refY: 4, markerWidth: 7, markerHeight: 7, orient: "auto" }, make("path", { d: "M0 0 8 4 0 8z" }))),
    ...lines,
    ...boxes.map(({ name, x, y, w }) => make("g", {}, make("rect", { x, y, width: w, height: ROW, rx: 6 }), make("text", { x: x + w / 2, y: y + ROW / 2 + 5 }, name))));
  const words = !boxes.length && !odd.length ? "Write lines such as  Rain -> Umbrella" : odd.length ? `Not understood: ${odd.join(", ")}` : "";
  const note = Object.assign(document.createElement("p"), { className: "flow-note", textContent: words });
  return boxes.length ? [svg, note] : [note];
}

export function start(minna) {
  minna.add("drawing", {
    id: "flow",
    title: "Flow chart",
    fits: (block) => block.type === "code" && block.name === "flow",
    mount(el, block) {
      const box = el.appendChild(document.createElement("div"));
      box.className = "flow-box";
      const show = ({ text }) => box.replaceChildren(...draw(text));
      show(block);
      return { update: show, stop: () => box.remove() }; // `update` comes while the block is written in
    },
  });
  minna.add("command", { id: "flow", title: "Flow chart", at: "line", run: () => minna.writing?.put("```flow\nFirst -> Then\n```") });
}
