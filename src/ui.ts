import type { Day, Range } from "./core.ts";

/** Paths for `<Icon of="pen" />`, drawn on 16 by 16. */
export const icons = {
  close: "m4 4 8 8M12 4l-8 8",
  left: "M10 3 5 8l5 5",
  up: "m4 10 4-4 4 4",
  down: "m4 6 4 4 4-4",
  dots: "M3 8h.01M8 8h.01M13 8h.01",
  plus: "M8 3v10M3 8h10",
  minus: "M3.5 8h9",
  fill: "M6 2.5H2.5V6M10 13.5h3.5V10",
  undo: "M6 3 3 6l3 3M3.5 6H9a4 4 0 0 1 0 8H7",
  redo: "m10 3 3 3-3 3M12.5 6H7a4 4 0 0 0 0 8h2",
  pen: "m3 13 .8-3L11 2.8 13.2 5 6 12.2z",
  find: "M11.5 7a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0M10.5 10.5l3 3",
  column: "M2 3h12v10H2zM6.5 3v10",
  beside: "M2.5 5.5h8v8h-8zM6.5 2.5h7v7",
  newspaper: "M2.5 3.5h11M2.5 6.5h5v6h-5zM10 6.5h3.5M10 9.5h3.5M10 12.5h3.5",
  phrasebook: "M2.5 3h11v7.5H8L5 13.5v-3H2.5z",
  year: "M2 8h12M4 6v4M8 5v6M12 6v4",
  list: "M3 4h10M3 8h10M3 12h10",
  index: "M3 12.5 6 3.5l3 9M4 9.5h4M11 4h2.5M11 8h2.5M11 12h2.5",
};

const two = (n: number) => String(n).padStart(2, "0");
/** The person's own day, not the one in London. */
export const today = (now = new Date()): Day => `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
/** "22 December", or with other options: `date(day, { month: "long" })`. */
export const date = (day: Day, options: Intl.DateTimeFormatOptions = { day: "numeric", month: "long" }) =>
  new Date(`${day}T12:00`).toLocaleDateString("en-GB", options); // noon, so that no time zone moves the day

/** Splits a text into marked and unmarked runs: `{#each marked(hit.text, hit.marks) as run}`. */
export function marked(text: string, marks: Range[]) {
  const runs: { text: string; on: boolean }[] = [];
  let at = 0;
  for (const [from, to] of [...marks].sort((a, b) => a[0] - b[0])) {
    if (to <= at) continue;
    if (from > at) runs.push({ text: text.slice(at, from), on: false });
    runs.push({ text: text.slice(Math.max(at, from), to), on: true });
    at = to;
  }
  if (at < text.length) runs.push({ text: text.slice(at), on: false });
  return runs;
}

/** Any CSS colour as "#rrggbb", which is what the title bar takes. */
export function hex(colour: string) {
  const c = new OffscreenCanvas(1, 1).getContext("2d")!;
  c.fillStyle = colour;
  c.fillRect(0, 0, 1, 1);
  return `#${[...c.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
}
