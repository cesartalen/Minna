// Draws the things of a drawing on a canvas. Where they are and what they are: see shapes.js.
import { boxOf, COLORS, endsOf, isGood, meets, sizeOf, widthOf, wordsOf } from "./shapes.js";

const LINE = 1.3; // the height of a line of text, in letters
const pen = document.createElement("canvas").getContext("2d");
let face = "sans-serif";
const sizes = new Map();
export function useFace(name) { face = name; sizes.clear(); wrapped = new WeakMap(); }
const font = (size) => `${size}px ${face}`;
/** [w, h] of a text that is not wrapped. */
export function measure(text, size) {
  const key = `${size} ${text}`;
  if (!sizes.has(key)) {
    if (sizes.size > 5000) sizes.clear();
    pen.font = font(size);
    const lines = text.split("\n");
    sizes.set(key, [Math.max(size / 2, ...lines.map((l) => pen.measureText(l).width)), lines.length * size * LINE]);
  }
  return sizes.get(key);
}
let wrapped = new WeakMap();
function linesIn(t) {
  if (!wrapped.has(t)) {
    pen.font = font(sizeOf(t));
    const room = Math.max(20, t.w - 16);
    wrapped.set(t, wordsOf(t).split("\n").flatMap((line) => {
      const out = [""];
      for (const word of line.split(/(?<=\s)/)) {
        if (out.at(-1) && pen.measureText(out.at(-1) + word.trimEnd()).width > room) out.push("");
        out[out.length - 1] += word;
      }
      return out;
    }));
  }
  return wrapped.get(t);
}

export const colorOf = (t, dark) => (Object.hasOwn(COLORS, t.color) ? COLORS[t.color][+dark] : /^#[\da-f]{6}$/i.test(t.color) ? t.color : COLORS.ink[+dark]);

/** The line as it was drawn. One that was pressed unevenly is a shape with two sides, the others a line of one width. */
const paths = new WeakMap();
function pathOf(t) {
  if (paths.has(t)) return paths.get(t);
  const { points } = t;
  const press = points.map(([, , p]) => (Number.isFinite(p) ? Math.max(0, Math.min(1, p)) : 0.5));
  const even = press.every((p) => Math.abs(p - press[0]) < 0.03);
  const path = new Path2D();
  const width = (p) => widthOf(t) * (0.35 + p * 1.3);
  const half = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  if (points.length === 1) path.arc(points[0][0], points[0][1], width(press[0]) / 2, 0, 7);
  else if (even) {
    path.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length - 1; i++) path.quadraticCurveTo(points[i][0], points[i][1], ...half(points[i], points[i + 1]));
    path.lineTo(points.at(-1)[0], points.at(-1)[1]);
  } else {
    // Rounded first, as above, and then a side to the left and one to the right.
    const line = [[...points[0].slice(0, 2), press[0]]];
    for (let i = 1; i < points.length - 1; i++) {
      const [a, b] = [half(points[i - 1], points[i]), half(points[i], points[i + 1])];
      const steps = Math.min(6, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 4));
      for (let k = 1; k <= steps; k++) {
        const [u, v] = [k / steps, 1 - k / steps];
        line.push([0, 1].map((n) => v * v * a[n] + 2 * u * v * points[i][n] + u * u * b[n]).concat(press[i - 1] * v * 0.5 + press[i] * 0.5 + press[i + 1] * u * 0.5));
      }
    }
    line.push([...points.at(-1).slice(0, 2), press.at(-1)]);
    const right = [];
    line.forEach(([x, y, p], i) => {
      const [a, b] = [line[Math.max(0, i - 1)], line[Math.min(line.length - 1, i + 1)]];
      const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const r = width(p) / 2;
      const [dx, dy] = [(-(b[1] - a[1]) / far) * r, ((b[0] - a[0]) / far) * r];
      if (i) path.lineTo(x + dx, y + dy);
      else path.moveTo(x + dx, y + dy);
      right.push([x - dx, y - dy]);
    });
    right.reverse().forEach(([x, y]) => path.lineTo(x, y));
    path.closePath();
    for (const [x, y, p] of [line[0], line.at(-1)]) (path.moveTo(x + width(p) / 2, y), path.arc(x, y, width(p) / 2, 0, 7));
  }
  paths.set(t, { path, line: even && points.length > 1 && width(press[0]) });
  return paths.get(t);
}

function one(ctx, t, byId, dark) {
  ctx.strokeStyle = ctx.fillStyle = colorOf(t, dark);
  ctx.lineWidth = widthOf(t);
  if (t.type === "pen") {
    const { path, line } = pathOf(t);
    if (!line) return ctx.fill(path);
    ctx.lineWidth = line;
    return ctx.stroke(path);
  }
  const size = sizeOf(t);
  if (t.type === "text") {
    ctx.font = font(size);
    ctx.textAlign = "left";
    return t.text.split("\n").forEach((l, i) => ctx.fillText(l, t.x, t.y + (i + 0.5) * size * LINE));
  }
  if (t.type === "arrow" || t.type === "line") {
    const [a, b] = endsOf(t, byId, measure);
    ctx.beginPath();
    ctx.moveTo(...a);
    ctx.lineTo(...b);
    if (t.type === "arrow") {
      const way = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const tip = Math.min(8 + widthOf(t) * 2.5, Math.hypot(b[0] - a[0], b[1] - a[1]) / 2);
      for (const side of [2.6, -2.6]) (ctx.moveTo(...b), ctx.lineTo(b[0] + Math.cos(way + side) * tip, b[1] + Math.sin(way + side) * tip));
    }
    ctx.stroke();
    if (!wordsOf(t)) return;
    const [w, h] = measure(t.text, size);
    const [x, y] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    ctx.clearRect(x - w / 2 - 5, y - h / 2, w + 10, h);
    ctx.font = font(size);
    ctx.textAlign = "center";
    return t.text.split("\n").forEach((l, i, all) => ctx.fillText(l, x, y + (i - (all.length - 1) / 2) * size * LINE));
  }
  ctx.beginPath();
  if (t.type === "oval") ctx.ellipse(t.x + t.w / 2, t.y + t.h / 2, t.w / 2, t.h / 2, 0, 0, 7);
  else ctx.roundRect(t.x, t.y, t.w, t.h, Math.min(8, t.w / 4, t.h / 4));
  if (t.fill) {
    ctx.globalAlpha = 0.18;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  ctx.stroke();
  if (!wordsOf(t)) return;
  ctx.font = font(size);
  ctx.textAlign = "center";
  const lines = linesIn(t);
  lines.forEach((l, i) => ctx.fillText(l.trimEnd(), t.x + t.w / 2, t.y + t.h / 2 + (i - (lines.length - 1) / 2) * size * LINE));
}

/** `view`: { x, y, scale }, where x and y are what is at the top left. Only what is in sight is drawn. `only` says which things, and `on` that
 *  they are put on what is there. `ctx.work` is about how much there was to draw. */
export function paint(canvas, things, byId, { view, dark, only = () => true, on = false }) {
  const much = canvas.width / (canvas.clientWidth || canvas.width);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (!on) ctx.clearRect(0, 0, canvas.width, canvas.height), (ctx.work = 0);
  const s = view.scale * much;
  ctx.setTransform(s, 0, 0, s, -view.x * s, -view.y * s);
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.textBaseline = "middle";
  const sight = [view.x, view.y, view.x + canvas.width / s, view.y + canvas.height / s];
  for (const t of things) {
    if (!isGood(t) || !only(t)) continue;
    const b = boxOf(t, byId, measure);
    const more = widthOf(t) + (wordsOf(t) ? 200 : 0); // words may be larger than what they are in
    if (b && meets([b[0] - more, b[1] - more, b[2] + more, b[3] + more], sight)) one(ctx, t, byId, dark), (ctx.work += t.points?.length ?? 4);
  }
  return ctx;
}
/** A canvas as large as its place, with as many points as the screen has there. Answers whether it is another size than before. */
export function sized(canvas, w, h) {
  const much = Math.min(3, devicePixelRatio || 1);
  const [cw, ch] = [Math.max(1, Math.round(w * much)), Math.max(1, Math.round(h * much))];
  Object.assign(canvas.style, { width: `${w}px`, height: `${h}px` });
  if (canvas.width === cw && canvas.height === ch) return false;
  [canvas.width, canvas.height] = [cw, ch];
  return true;
}
