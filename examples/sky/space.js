// Where the stars are, and where one sees them from. No drawing here: see main.js.

/** 0 to 1, and always the same for the same text, so that the same notes always give the same sky. */
export function chance(text) {
  let n = 2166136261;
  for (let i = 0; i < text.length; i++) n = Math.imul(n ^ text.charCodeAt(i), 16777619);
  n = Math.imul(n ^ (n >>> 15), 2246822507);
  return ((n ^ (n >>> 13)) >>> 0) / 2 ** 32;
}
const unit = ([x, y, z]) => { const far = Math.hypot(x, y, z) || 1; return [x / far, y / far, z / far]; };
/** `count` directions, as far from each other as they can be. */
export function spread(count) {
  return Array.from({ length: count }, (_, i) => {
    const y = 1 - (2 * i + 1) / count, r = Math.sqrt(1 - y * y), a = i * Math.PI * (3 - Math.sqrt(5));
    return [Math.cos(a) * r, y, Math.sin(a) * r];
  });
}
/** Each part is a cloud of its own on a ball that is 1 from its middle, larger if it has much in it. `parts`: { id, notes }[].
 *  Gives { notes, at: Float32Array (three for each), part: which of them, middles }. A note in two parts lies in the first. */
export function layOut(parts) {
  const middles = spread(parts.length), had = new Set(), notes = [], at = [], part = [];
  const total = parts.reduce((n, p) => n + p.notes.length, 0) || 1;
  parts.forEach((p, k) => {
    const wide = 0.12 + 0.9 * Math.sqrt(p.notes.length / total);
    for (const note of p.notes) {
      if (had.has(note.id)) continue;
      had.add(note.id);
      const [a, b, c] = [chance(note.id), chance(`${note.id}/b`), chance(`${note.id}/c`)];
      const [turn, far] = [a * 2 * Math.PI, wide * Math.sqrt(b)], [x, y, z] = middles[k];
      // Two directions across the one to the middle.
      const u = unit(Math.abs(y) < 0.9 ? [-z, 0, x] : [0, z, -y]), v = [y * u[2] - z * u[1], z * u[0] - x * u[2], x * u[1] - y * u[0]];
      const [s, t] = [Math.cos(turn) * far, Math.sin(turn) * far], where = unit([x + u[0] * s + v[0] * t, y + u[1] * s + v[1] * t, z + u[2] * s + v[2] * t]);
      const high = 0.88 + c * 0.24;
      notes.push(note);
      at.push(...where.map((n) => n * high));
      part.push(k);
    }
  });
  return { notes, at: new Float32Array(at), part, middles };
}

/** What a place is multiplied by to be seen: turned, `far` away, and smaller the farther it is. By columns, as WebGL wants it. */
export function seenFrom({ turn, tilt, far }, wide, high) {
  const [st, ct, sp, cp] = [Math.sin(turn), Math.cos(turn), Math.sin(tilt), Math.cos(tilt)];
  const f = 1.7 * Math.min(1, wide / high), [fx, fy] = [(f * high) / wide, f]; // the whole ball fits both ways
  const near = 0.02, deep = 20, a = (near + deep) / (near - deep), b = (2 * near * deep) / (near - deep);
  // The third row of the turn is towards the one who looks.
  const [r0, r1, r2] = [[ct, 0, st], [sp * st, cp, -sp * ct], [-cp * st, sp, cp * ct]];
  return new Float32Array([0, 1, 2, 3].flatMap((c) => (c < 3 ? [fx * r0[c], fy * r1[c], a * r2[c], -r2[c]] : [0, 0, -a * far + b, far])));
}
/** In px from the corner, and how far away. undefined if it is behind the one who looks. */
export function project(m, x, y, z, wide, high) {
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  if (w < 0.03) return;
  return [((m[0] * x + m[4] * y + m[8] * z + m[12]) / w + 1) * wide * 0.5, (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w) * high * 0.5, w];
}
/** Which one lies at a point, at most `room` px away. Of two that are as near the one in front. */
export function nearest(m, at, px, py, wide, high, room) {
  let best = -1, least = Infinity;
  for (let i = 0; i < at.length / 3; i++) {
    const p = project(m, at[i * 3], at[i * 3 + 1], at[i * 3 + 2], wide, high);
    if (!p) continue;
    const away = Math.hypot(p[0] - px, p[1] - py);
    if (away <= room && away + p[2] * 4 < least) [best, least] = [i, away + p[2] * 4];
  }
  return best;
}
/** The view that has a place in the middle, in front. */
export const facing = (x, y, z) => ({ turn: Math.atan2(-x, z), tilt: Math.atan2(y, Math.hypot(x, z)) });
export const within = (n, least, most) => Math.max(least, Math.min(most, n));
/** The shortest way round from one angle to another. */
export const around = (from, to) => from + ((((to - from) % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
