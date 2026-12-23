import type { Rect } from "./tree.ts";

type Point = [x: number, y: number];
interface Corner { at: Point; to: [Corner, number][]; far: number; via?: Corner }

/** The shortest ways along the edges of the sheets, so that the thread never crosses a text. null: there is none. */
export function routes(rects: Rect[], from: Point, ends: Point[]): (Point[] | null)[] {
  const corners = new Map<string, Corner>();
  const corner = (x: number, y: number) => {
    const key = `${x},${y}`;
    if (!corners.has(key)) corners.set(key, { at: [x, y], to: [], far: Infinity });
    return corners.get(key)!;
  };
  const sides = rects.flatMap(({ x, y, w, h }) => {
    const [X, Y] = [x + w + 1, y + h + 1];
    for (const [a, b] of [[x, y], [X, y], [x, Y], [X, Y]] as const) corner(a, b);
    return [[x, y, x, Y], [X, y, X, Y], [x, y, X, y], [x, Y, X, Y]] as const;
  });
  const start = corner(...from);
  const goals = ends.map((end) => corner(...end));
  for (const [x, y, X, Y] of sides) {
    const on = [...corners.values()].filter(({ at: [a, b] }) => a >= x && a <= X && b >= y && b <= Y).sort((p, q) => p.at[0] - q.at[0] || p.at[1] - q.at[1]);
    on.forEach((p, i) => {
      const q = on[i - 1];
      if (!q) return;
      const far = Math.abs(p.at[0] - q.at[0]) + Math.abs(p.at[1] - q.at[1]);
      p.to.push([q, far]);
      q.to.push([p, far]);
    });
  }
  const open = new Set([start]);
  start.far = 0;
  while (open.size) {
    const p = [...open].reduce((a, b) => (a.far <= b.far ? a : b));
    open.delete(p);
    for (const [q, far] of p.to)
      if (p.far + far < q.far) {
        q.far = p.far + far;
        q.via = p;
        open.add(q);
      }
  }
  return goals.map((goal) => {
    const way: Point[] = [];
    for (let p: Corner | undefined = goal; p; p = p.via) way.unshift(p.at);
    return goal.far < Infinity ? way : null;
  });
}

/** A path through the points, with the corners rounded a little. */
export function bend(points: Point[], round = 9): string {
  const different = points.filter((p, i) => !i || p[0] !== points[i - 1]![0] || p[1] !== points[i - 1]![1]);
  const p = different.filter((b, i, all) => {
    const [a, c] = [all[i - 1], all[i + 1]];
    return !a || !c || !((a[0] === b[0] && b[0] === c[0]) || (a[1] === b[1] && b[1] === c[1]));
  });
  const near = ([x, y]: Point, [a, b]: Point): Point => {
    const long = Math.hypot(a - x, b - y);
    const by = Math.min(round, long / 2) / long;
    return [x + (a - x) * by, y + (b - y) * by];
  };
  return p.map((at, i) => (!i ? `M${at}` : i === p.length - 1 ? `L${at}` : `L${near(at, p[i - 1]!)}Q${at} ${near(at, p[i + 1]!)}`)).join("");
}
