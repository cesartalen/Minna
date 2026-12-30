import type { Day, Range } from "./core.ts";

/** Paths for `<Icon of="pen" />`, drawn on 16 by 16. */
export const icons = {
  close: "m4 4 8 8M12 4l-8 8",
  left: "M10 3 5 8l5 5",
  right: "m6 3 5 5-5 5",
  up: "m4 10 4-4 4 4",
  down: "m4 6 4 4 4-4",
  none: "",
  dots: "M2.6 7.6h.8v.8h-.8zM7.6 7.6h.8v.8h-.8zM12.6 7.6h.8v.8h-.8z",
  plus: "M8 3v10M3 8h10",
  minus: "M3.5 8h9",
  fill: "M6 2.5H2.5V6M10 13.5h3.5V10",
  undo: "M6 3 3 6l3 3M3.5 6H9a4 4 0 0 1 0 8H7",
  redo: "m10 3 3 3-3 3M12.5 6H7a4 4 0 0 0 0 8h2",
  pen: "m3 13 .8-3L11 2.8 13.2 5 6 12.2z",
  find: "M11.5 7a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0M10.5 10.5l3 3",
  lines: "M2.5 4h11M2.5 8h11M2.5 12h11",
  copy: "M2.5 5.5h8v8h-8zM5.5 5.5v-3h8v8h-3",
  share: "M2.5 5h11v8h-11zM2.5 5V3h5v2",
  leave: "M3 8h8M8 4.5 11.5 8 8 11.5M14 3v10",
  same: "M2.5 3.5h11v9h-11zM8 3.5v9",
  tidy: "M2.5 3h11v10h-11zM8 3v10M8 8h5.5",
  free: "M2.5 3h6v5h-6zM7 10h6.5v3H7z",
  quiz: "M5.5 6a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .8-1 1.5M8 12.5h.01",
  night: "M12.5 9.5A5.5 5.5 0 0 1 6.5 3a5.5 5.5 0 1 0 6 6.5z",
  note: "M4 2.5h8v11H4zM6 6h4M6 9h4",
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
/** Is this file a picture, by its name? */
/** ".canvas" of "The house/Plan.canvas", in small letters. "" when it has none. */
export const ending = (path: string) => /\.[^./]+$/.exec(path)?.[0].toLowerCase() ?? "";
/** The endings of files that plugins show now. */
export const shown = new Set<string>();
export const isPicture = (path: string) => /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(path);
/**
 * A drawing with dark lines and nothing behind them cannot be seen on a dark page, so it gets the class `lines` once it has come,
 * and its light and dark change places there. So does one without colours. What has colours, and does well as it is, keeps them.
 */
export function seen({ currentTarget }: Event) {
  const img = currentTarget as HTMLImageElement;
  const size = 160;
  const page = Object.assign(document.createElement("canvas"), { width: size, height: size }).getContext("2d", { willReadFrequently: true })!;
  page.drawImage(img, 0, 0, size, size);
  const { data } = page.getImageData(0, 0, size, size);
  let [clear, dark, coloured] = [0, 0, 0];
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b, a] = [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!];
    if (a < 24) clear++;
    else if (0.3 * r + 0.59 * g + 0.11 * b < 60) dark++;
    else if (Math.max(r, g, b) - Math.min(r, g, b) > 40) coloured++;
  }
  const some = size * size * 0.003;
  img.classList.toggle("lines", img.src.startsWith("data:image/svg") && (coloured < some || (dark > some && clear > size * size * 0.25)));
}
export const today = (now = new Date()): Day => `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
// Making a format takes far longer than using it, and a year has hundreds of days.
const formats = new Map<string, Intl.DateTimeFormat>();
/** "22 December", or with other options: `date(day, { month: "long" })`. */
export const date = (day: Day, options: Intl.DateTimeFormatOptions = { day: "numeric", month: "long" }) => {
  const key = JSON.stringify(options);
  if (!formats.has(key)) formats.set(key, new Intl.DateTimeFormat("en-GB", options));
  return formats.get(key)!.format(new Date(`${day}T12:00`)); // noon, so that no time zone moves the day
};
/** "22 December", with the year if that is another than this one. */
export const day = (day: Day) => date(day, { day: "numeric", month: "long", ...(day.slice(0, 4) !== today().slice(0, 4) && { year: "numeric" }) });
/** "December", with the year if that is another than this one. */
export const monthName = (day: Day) => date(day, day.slice(0, 4) === today().slice(0, 4) ? { month: "long" } : { month: "long", year: "numeric" });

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

/** Ctrl Enter where one writes: done. */
export const ctrlEnter = (done: () => unknown) => (e: KeyboardEvent) => {
  if (e.defaultPrevented || e.isComposing || e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  done();
};

/** Call it before the window may become another one, and what it returns afterwards: whoever wrote in a field writes on in the same one, with
 *  the caret where it was, whatever took the focus meanwhile or takes it in the next second. A person who goes elsewhere is let go. */
export function held() {
  const was = document.activeElement;
  if (!(was instanceof HTMLInputElement || was instanceof HTMLTextAreaElement)) return () => {};
  const { value, selectionStart: from, selectionEnd: to } = was;
  const like = () => [...document.querySelectorAll<typeof was>(was.localName)].filter((el) => ["type", "aria-label", "placeholder", "name", "id"].every((x) => el.getAttribute(x) === was.getAttribute(x)));
  const at = like().indexOf(was);
  return () => {
    const now = was.isConnected ? was : like()[at];
    if (!now) return;
    if (value && !now.value) {
      now.value = value;
      now.dispatchEvent(new Event("input", { bubbles: true }));
    }
    let tries = 5; // something else may want it just as much
    const back = () => document.activeElement !== now && tries-- > 0 && now.focus({ preventScroll: true });
    back();
    if (now !== was && from !== null) now.setSelectionRange(from, to);
    const own = new AbortController();
    const options = { signal: own.signal, capture: true };
    addEventListener("focusin", back, options);
    addEventListener("pointerdown", () => own.abort(), options);
    addEventListener("keydown", (e) => (/^(Tab|Escape|Enter|Arrow|F\d)/.test(e.key) || e.ctrlKey || e.altKey || e.metaKey) && own.abort(), options);
    setTimeout(() => own.abort(), 1000);
  };
}

/** Any CSS colour as "#rrggbb", which is what the title bar takes. */
export function hex(colour: string) {
  const c = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })!; // not on the graphics card, which takes 60 ms to answer
  c.fillStyle = colour;
  c.fillRect(0, 0, 1, 1);
  return `#${[...c.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
}
/** "a, b and c" */
export const and = (some: string[]) => some.join(", ").replace(/, ([^,]*)$/, " and $1");
