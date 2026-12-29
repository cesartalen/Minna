// A drawing is a file such as "Plan.ink", in plain JSON, that a person or an agent can read and write:
//
//   { "drawing": 1, "things": [
//     { "id": "stove", "type": "box", "x": 0, "y": 0, "w": 160, "h": 80, "text": "Stove", "color": "red", "fill": true },
//     { "id": "sink", "type": "oval", "x": 300, "y": 0, "w": 160, "h": 80, "text": "Sink" },
//     { "id": "way", "type": "arrow", "from": "stove", "to": "sink", "text": "3 m" },
//     { "id": "wall", "type": "line", "from": [0, 200], "to": [460, 200], "width": 8 },
//     { "id": "note", "type": "text", "x": 0, "y": 120, "text": "Measured\nin May", "size": 20 },
//     { "id": "k1", "type": "pen", "color": "blue", "width": 4, "points": [[0, 90, 0.5], [8, 92, 0.7], [15, 99, 0.4]] }
//   ] }
//
// x grows to the right and y downwards. What comes later lies on top. `from` and `to` are the id of what is joined, and the arrow follows
// it, or a point. The third number of a point in a pen line is how hard it was pressed, 0 to 1, and may be left out.
// `color`: ink, gray, red, orange, green or blue, which have a light and a dark form of their own, or "#rrggbb", which is always the same.
// `width` is that of the line, 4 if it is left out, and `size` that of the letters, 20. `fill` is for boxes and ovals.
// Every `id` is used once. What is not understood is not shown, and is kept as it is: so is an arrow to another arrow, to a line or to
// nothing. No number may be over 1,000,000,000. In a drawing with more than 20,000 things, or over 10 MB, one can only look and remove.

export const COLORS = {
  ink: ["#17191d", "#eceff4"], gray: ["#767b85", "#9aa1ad"], red: ["#c22f2f", "#ff8a80"],
  orange: ["#b85c00", "#ffb35c"], green: ["#1c7c43", "#6fd896"], blue: ["#1d4fb8", "#8db8ff"],
};
export const ENOUGH = 20_000; // things in one drawing
export const MOST = 10 << 20; // bytes that Minna saves in one file
const FAR = 1e9;
const isNear = (n) => Number.isFinite(n) && Math.abs(n) <= FAR;
const ends = (t) => t.type === "arrow" || t.type === "line";
const round = (n, by = 10) => Math.round(n * by) / by;
const isPoint = (p) => Array.isArray(p) && isNear(p[0]) && isNear(p[1]);
export const widthOf = (t) => (t.width > 0 && t.width <= 200 ? t.width : 4);
export const sizeOf = (t) => (t.size > 0 && t.size <= 1000 ? t.size : 20);
export const wordsOf = (t) => (typeof t.text === "string" ? t.text : "");

function good(t) {
  if (!t || typeof t !== "object" || typeof t.id !== "string") return false;
  if (t.type === "pen") return Array.isArray(t.points) && t.points.length > 0 && t.points.every(isPoint);
  if (ends(t)) return [t.from, t.to].every((e) => typeof e === "string" || isPoint(e));
  if (t.type === "text") return isPoint([t.x, t.y]) && typeof t.text === "string";
  return (t.type === "box" || t.type === "oval") && [t.x, t.y, t.w, t.h].every(isNear) && t.w > 0 && t.h > 0;
}
const fine = new WeakMap(); // things are never changed, only replaced
export const isGood = (t) => { if (!t || typeof t !== "object") return false; if (!fine.has(t)) fine.set(t, good(t)); return fine.get(t); };

export function parse(text) {
  const all = text.trim() ? JSON.parse(text) : {};
  if (!all || typeof all !== "object" || Array.isArray(all) || !Array.isArray(all.things ?? [])) throw new Error('it is not { "drawing": 1, "things": [ … ] }');
  return { drawing: 1, ...all, things: all.things ?? [] };
}
const lines = new WeakMap();
const line = (t) => { if (!t || typeof t !== "object") return JSON.stringify(t); if (!lines.has(t)) lines.set(t, JSON.stringify(t)); return lines.get(t); };
const sizes = new WeakMap();
const letters = new TextEncoder();
let top = { of: [], size: 0 }; // of the last one: what else is in the file hardly ever changes
/** How large it is as a file, nearly. */
export function bytesOf({ things, ...others }) {
  const of = Object.entries(others).flat();
  if (of.length !== top.of.length || of.some((v, i) => v !== top.of[i])) top = { of, size: letters.encode(write({ ...others, things: [] })).length };
  let sum = top.size;
  for (const t of things) {
    if (!t || typeof t !== "object") continue;
    if (!sizes.has(t)) sizes.set(t, letters.encode(line(t)).length + 6);
    sum += sizes.get(t);
  }
  return sum;
}
/** One thing on each line. */
export function write({ things, ...others }) {
  const top = Object.entries(others).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},\n`).join("");
  return `{\n${top}  "things": [${things.length ? `\n    ${things.map(line).join(",\n    ")}\n  ` : ""}]\n}\n`;
}

// ------------------------------------------------------------------ where things are. A box is [left, top, right, bottom]

/** `measure(text, size)` gives [w, h]. A text's size depends on the letters, which only the one who draws knows. */
export function boxOf(t, byId, measure) {
  if (t.type === "text") { const [w, h] = measure(t.text, sizeOf(t)); return [t.x, t.y, t.x + w, t.y + h]; }
  if (t.type === "pen") return penBox(t);
  if (!ends(t)) return [t.x, t.y, t.x + t.w, t.y + t.h];
  const two = endsOf(t, byId, measure);
  return two && [Math.min(two[0][0], two[1][0]), Math.min(two[0][1], two[1][1]), Math.max(two[0][0], two[1][0]), Math.max(two[0][1], two[1][1])];
}
const boxes = new WeakMap();
function penBox(t) {
  if (!boxes.has(t)) {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of t.points) { if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y; }
    boxes.set(t, b);
  }
  return boxes.get(t);
}
export const around = (all) => all.reduce((a, b) => (b ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] : a), [Infinity, Infinity, -Infinity, -Infinity]);
export const meets = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];

/** The two ends of an arrow or a line: at the edge of what it joins. undefined if that is gone, or is an arrow itself. */
export function endsOf(t, byId, measure) {
  const at = [t.from, t.to].map((e) => {
    if (typeof e !== "string") return { p: e };
    const other = byId.get(e);
    if (!other || ends(other) || !isGood(other)) return;
    const b = boxOf(other, byId, measure);
    return { p: [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], b, oval: other.type === "oval" };
  });
  if (!at[0] || !at[1]) return;
  const edge = ({ p, b, oval }, [x, y]) => {
    if (!b) return [p[0], p[1]];
    const [dx, dy] = [x - p[0], y - p[1]];
    const far = Math.hypot(dx, dy);
    if (!far) return p;
    const [w, h] = [(b[2] - b[0]) / 2 + 6, (b[3] - b[1]) / 2 + 6]; // a little air
    const part = oval ? 1 / Math.hypot(dx / w, dy / h) : Math.min(w / Math.abs(dx), h / Math.abs(dy));
    return [p[0] + dx * Math.min(part, 1), p[1] + dy * Math.min(part, 1)];
  };
  return [edge(at[0], at[1].p), edge(at[1], at[0].p)];
}

const toLine = ([x, y], [ax, ay], [bx, by]) => {
  const [dx, dy] = [bx - ax, by - ay];
  const part = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - ax - dx * part, y - ay - dy * part);
};
/** What is at a point, the topmost first. What has nothing in it is hit at its edge, and inside only when nothing else is there. */
export function hit(things, byId, measure, p, slack) {
  let inside;
  for (let i = things.length - 1; i >= 0; i--) {
    const t = things[i];
    if (!isGood(t)) continue;
    const b = boxOf(t, byId, measure);
    const near = slack + (t.type === "text" ? 0 : widthOf(t) / 2);
    if (!b || !meets([p[0] - near, p[1] - near, p[0] + near, p[1] + near], b)) continue;
    if (t.type === "text") return t;
    if (t.type === "pen") {
      if (t.points.length === 1 || t.points.some((q, k) => k && toLine(p, t.points[k - 1], q) <= near)) return t;
    } else if (ends(t)) {
      if (toLine(p, ...endsOf(t, byId, measure)) <= near) return t;
    } else {
      const [w, h] = [t.w / 2, t.h / 2];
      const [dx, dy] = [Math.abs(p[0] - t.x - w), Math.abs(p[1] - t.y - h)];
      const oval = t.type === "oval";
      if (oval && Math.hypot(dx / (w + near), dy / (h + near)) > 1) continue;
      const deep = oval ? w > near && h > near && Math.hypot(dx / (w - near), dy / (h - near)) < 1 : dx < w - near && dy < h - near;
      if (!deep || t.fill || wordsOf(t)) return t;
      inside ??= t;
    }
  }
  return inside;
}

// ------------------------------------------------------------------ changes. Each gives a new drawing, and touches only what it is about

const change = (all, ids, edit) => ({ ...all, things: all.things.map((t) => (ids.has(t?.id) && isGood(t) ? edit(t) : t)) });
export const add = (all, ...some) => ({ ...all, things: [...all.things, ...some] });
export const set = (all, ids, more) => change(all, ids, (t) => { const next = { ...t, ...more }; for (const k in more) if (more[k] === undefined) delete next[k]; return next; });
/** Moves and scales from one box to another. Arrows between things that are joined follow by themselves. */
export function fit(all, ids, a, b) {
  const [sx, sy] = [(b[2] - b[0]) / (a[2] - a[0] || 1), (b[3] - b[1]) / (a[3] - a[1] || 1)];
  const p = ([x, y, ...more]) => [round(b[0] + (x - a[0]) * sx), round(b[1] + (y - a[1]) * sy), ...more];
  return change(all, ids, (t) => {
    if (t.type === "pen") return { ...t, points: t.points.map(p) };
    if (ends(t)) return { ...t, ...(typeof t.from !== "string" && { from: p(t.from) }), ...(typeof t.to !== "string" && { to: p(t.to) }) };
    const [x, y] = p([t.x, t.y]);
    if (t.type === "text") return { ...t, x, y, ...(sx !== 1 || sy !== 1 ? { size: round(Math.max(4, Math.min(1000, sizeOf(t) * Math.min(sx, sy)))) } : {}) };
    return { ...t, x, y, ...(sx !== 1 || sy !== 1 ? { w: Math.max(1, round(t.w * sx)), h: Math.max(1, round(t.h * sy)) } : {}) };
  });
}
export const move = (all, ids, dx, dy) => fit(all, ids, [0, 0, 1, 1], [dx, dy, dx + 1, dy + 1]);
/** What was joined to them ends where it ended. */
export function remove(all, ids, measure) {
  const byId = new Map(all.things.filter(isGood).map((t) => [t.id, t]));
  return { ...all, things: all.things.filter((t) => !ids.has(t?.id) || !isGood(t)).map((t) => {
    if (!isGood(t) || !ends(t) || (!ids.has(t.from) && !ids.has(t.to))) return t;
    const two = endsOf(t, byId, measure)?.map((p) => p.map((n) => round(n)));
    return two ? { ...t, ...(ids.has(t.from) && { from: two[0] }), ...(ids.has(t.to) && { to: two[1] }) } : t;
  }) };
}
/** Copies of them, joined among themselves as they were. */
export function copy(all, ids, id, by = 20) {
  const names = new Map([...ids].map((one) => [one, id()]));
  const some = all.things.filter((t) => ids.has(t?.id) && isGood(t)).map((t) => ({ ...t, id: names.get(t.id), ...(ends(t) && { from: names.get(t.from) ?? t.from, to: names.get(t.to) ?? t.to }) }));
  return [move(add(all, ...some), new Set(names.values()), by, by), new Set(some.map((t) => t.id))];
}

/** What makes `b` of `a`: [id, was, now, the id it comes after]. */
export function differs(a, b) {
  const [was, now] = [a, b].map(({ things }) => {
    const all = new Map();
    let before;
    for (const t of things) if (isGood(t)) all.set(t.id, [t, before]), (before = t.id);
    return all;
  });
  const all = [];
  for (const [id, [t, before]] of was) if (now.get(id)?.[0] !== t) all.push([id, t, now.get(id)?.[0], before]);
  for (const [id, [t, before]] of now) if (!was.has(id)) all.push([id, undefined, t, before]);
  return all;
}
/** Takes such a step back, or makes it again, and leaves what somebody else has changed since. */
export function again(all, step, back) {
  const there = new Map(all.things.filter(isGood).map((t) => [t.id, t]));
  const next = new Map(), after = new Map();
  for (const [id, was, now, before] of step) {
    const [from, to] = back ? [now, was] : [was, now];
    if (from ? !there.has(id) || line(there.get(id)) !== line(from) : there.has(id)) continue;
    if (from) next.set(id, to);
    else after.set(before, [...(after.get(before) ?? []), to]);
  }
  if (!next.size && !after.size) return all;
  const things = [];
  const put = (before) => { const some = after.get(before) ?? []; after.delete(before); for (const t of some) things.push(t), put(t.id); };
  put(undefined);
  for (const t of all.things) {
    const id = isGood(t) ? t.id : undefined;
    if (!next.has(id)) things.push(t);
    else if (next.get(id)) things.push(next.get(id));
    if (id !== undefined) put(id);
  }
  for (const before of [...after.keys()]) put(before); // what they came after is gone
  return { ...all, things };
}

/** A line as it was drawn, without the points that make no difference that is seen. */
export function thin(points, much = 0.35) {
  const keep = new Uint8Array(points.length).fill(0);
  keep[0] = keep[points.length - 1] = 1;
  const parts = [[0, points.length - 1]];
  while (parts.length) {
    const [a, b] = parts.pop();
    let [far, at] = [0, -1];
    for (let i = a + 1; i < b; i++) {
      const part = (i - a) / (b - a);
      const press = Math.abs((points[i][2] ?? 0.5) - (points[a][2] ?? 0.5) * (1 - part) - (points[b][2] ?? 0.5) * part);
      const off = Math.max(toLine(points[i], points[a], points[b]), press * 4);
      if (off > far) [far, at] = [off, i];
    }
    if (far > much) (keep[at] = 1), parts.push([a, at], [at, b]);
  }
  return points.filter((_, i) => keep[i]).map(([x, y, p]) => (p === undefined ? [round(x), round(y)] : [round(x), round(y), round(p, 100)]));
}

/** How many things are in the file and not on the paper. */
export function unseen(all) {
  const byId = new Map(all.things.filter(isGood).map((t) => [t.id, t]));
  const joined = (e) => typeof e !== "string" || (byId.has(e) && !ends(byId.get(e)));
  return all.things.filter((t) => !isGood(t) || (ends(t) && !(joined(t.from) && joined(t.to)))).length;
}

/** What a drawing is, in words. */
export function tell(all) {
  const things = all.things.filter(isGood);
  const byId = new Map(things.map((t) => [t.id, t]));
  const name = (e) => (typeof e === "string" && byId.get(e) ? wordsOf(byId.get(e)) || `a ${byId.get(e).type}` : "");
  const pen = things.filter((t) => t.type === "pen").length;
  const words = things.flatMap((t) => {
    if (t.type === "pen") return [];
    if (!ends(t)) return wordsOf(t).trim() || [];
    return name(t.from) && name(t.to) ? `${name(t.from)} to ${name(t.to)}${wordsOf(t) ? `: ${wordsOf(t)}` : ""}` : [];
  });
  return [...words, ...(pen ? [`${pen} ${pen === 1 ? "line" : "lines"} by hand`] : [])].join(", ").replace(/\s+/g, " ") || (things.length ? `${things.length} things without words` : "nothing yet");
}
export const nameOf = (t) => `${{ pen: "Line by hand", box: "Box", oval: "Oval", arrow: "Arrow", line: "Line", text: "Text" }[t.type]}${wordsOf(t) ? ` “${wordsOf(t).replace(/\s+/g, " ").slice(0, 80)}”` : ""}`;
