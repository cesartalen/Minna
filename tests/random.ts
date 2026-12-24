// What the random test loads into a page: the editor on a real `Writing`, on the example folder, and ways to look at it.
import { core } from "../src/core.ts";
import { open } from "../src/notes.svelte.ts";
import { app } from "../src/state.svelte.ts";
import { mount, type Editor } from "../src/write/editor.ts";
import { Writing } from "../src/write/writing.svelte.ts";

await open(() => {});
const LINES = "p, h1, h2, h3, h4, h5, h6, li > div, blockquote, pre > code, td, th, .raw";
const id = "The house/Boiler service";
let w: Writing;
let ed: Editor;
let root: HTMLElement;
const main = document.querySelector("main")!;

/** The letters of a line, a picture as one letter, without the break that only gives an empty line its height. */
function leaves(line: Node, marks = ""): [letters: string, marks: string][] {
  return [...line.childNodes].flatMap((n): [string, string][] => {
    if (n.nodeType === 3) return [[n.nodeValue!, marks]];
    const e = n as HTMLElement;
    if (e.className?.startsWith("picture")) return [["\ufffc", ""]];
    if (e.className === "hold") return [[e.textContent!.replace("\u200b", ""), marks]]; // a place for the caret
    return e.tagName === "SPAN" ? leaves(e, marks) : leaves(e, `${marks}${e.tagName}${e.getAttribute("href") ?? ""} `);
  });
}
const linesOf = (at: Element) => [...at.querySelectorAll<HTMLElement>(LINES)];
const said = (line: Node) => leaves(line).map((x) => x[0]).join("");
/** Every line that is not empty, with the marks of its letters. */
const seen = (at: Element) =>
  linesOf(at)
    .map((line) => leaves(line).map(([t, marks]) => [...t].map((c) => (c === "\n" ? c : `${c}${/\s/.test(c) ? "" : `{${marks}}`}`)).join("")).join(""))
    .join("\n").split("\n").map((l) => l.trim()).filter(Boolean).join("\n").replaceAll("{}", "");

/** What stands in front of each item: how far in it is, and its number, its box, or nothing but a dot. */
const signs = (at: Element) => [...at.querySelectorAll<HTMLElement>("li")].map((li) => `${">".repeat(Number(li.style.getPropertyValue("--d")))}${li.querySelector(".box")?.ariaChecked ?? ""}${li.dataset.n ?? "•"}`).join(" ");
let slow = 0;

export async function begin(text: string, titled: boolean) {
  if (w) {
    await w.leave(field);
    if (w.dirty) throw Error("not saved");
  }
  for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
  app.remembered = {};
  app.steps = [];
  texts = new Set();
  const [{ head }] = (await core.read([id])) as [{ head: number }];
  await core.write(id, head, text);
  w = new Writing(id);
  while (w.text === undefined) await new Promise((go) => setTimeout(go));
  root = document.createElement("div");
  main.replaceChildren(root);
  ed = mount(root, w.text, { titled, onchange: () => (w.typed(field), texts?.add(shown())), picture: (window as any).show, onpicture: async () => (await new Promise((go) => setTimeout(go, slow)), "![photo](pictures/a.png)") });
  Object.assign(field, { text: ed.text, outside: ed.outside, composing: ed.composing, arriving: ed.arriving, editing: () => true });
  w.enter(field);
  if (titled) w.typed(field);
  root.focus();
  texts = new Set([shown()]);
}
/** Every text there has been, letters only, to know what undo may lead to. null: others have written in the middle of it. */
let texts: Set<string> | null = null;
const shown = () => linesOf(root).map(said).join("").replace(/\s+/g, "");
export const known = () => !texts || texts.has(shown());
const field = {} as Parameters<Writing["enter"]>[0];

function offset(node: Node | null, off: number): [line: number, at: number] | null {
  const lines = linesOf(root);
  const i = lines.findIndex((l) => l.contains(node));
  const range = document.createRange();
  if (i < 0) {
    if (!node || !root.contains(node) || !lines.length) return null;
    // Between the lines: the beginning of the next.
    const next = lines.findIndex((l) => (range.selectNode(l), range.collapse(true), range.comparePoint(node, off) <= 0));
    return next < 0 ? [lines.length - 1, said(lines.at(-1)!).length] : [next, 0];
  }
  range.setStart(lines[i]!, 0);
  const picture = (node as Element).parentElement!.closest(".picture") ?? (node as Element).closest?.(".picture");
  if (!picture) range.setEnd(node!, off);
  else if (off) range.setEndAfter(picture);
  else range.setEndBefore(picture);
  return [i, said(range.cloneContents()).length];
}
/** What is on the screen, what the file would be, and what is wrong between them. */
export async function state() {
  await new Promise((go) => requestAnimationFrame(() => setTimeout(go))); // the editor is told where the caret is
  const s = getSelection()!;
  const text = ed.text();
  const again = document.createElement("div");
  mount(again, text);
  const [live, back] = [seen(root), seen(again)];
  const problems = [];
  if (!ed.composing() && live !== back) problems.push(`opened again it is\n${back}\nand not\n${live}`);
  const all = linesOf(root).map(said);
  // An empty paragraph is not in the file, and may stand in the middle of a list.
  if (!ed.composing() && all.every((l) => l.trim()) && signs(root) !== signs(again)) problems.push(`opened again the items have ${signs(again)} and not ${signs(root)}`);
  const [from, to] = [offset(s.anchorNode, s.anchorOffset), offset(s.focusNode, s.focusOffset)];
  // A picture that stands alone is chosen, and it is seen.
  let [first, last] = from && to && (from[0] - to[0] || from[1] - to[1]) > 0 ? [to, from] : [from, to];
  const isDrawn = (n: Node | null, o: number) => (n?.childNodes[o] ?? n?.childNodes[o - 1] ?? n)?.nodeName === "HR";
  const drawn = isDrawn(s.focusNode, s.focusOffset);
  const fromDrawn = isDrawn(s.anchorNode, s.anchorOffset);
  // After a picture that stands alone the next line begins.
  if (first && last && first[0] < last[0] && first[1] && all[first[0]] === "\ufffc" && !linesOf(root)[first[0]]!.closest("table, pre")) first = [first[0] + 1, 0];
  // To the beginning of the next line is no more than the picture.
  const one = first && last && (first[0] === last[0] || (!first[1] && last[0] === first[0] + 1 && !last[1])) ? first[0] : -1;
  const alone = !drawn && !fromDrawn && all[one] === "\ufffc" && !linesOf(root)[one]!.closest("table, pre") ? one : -1;
  const chosen = linesOf(root).findIndex((l) => l.querySelector(".chosen"));
  if (document.activeElement !== root) problems.push("the text has lost the keys");
  if (all.length && (!from || !to)) problems.push(`the caret is nowhere: ${s.anchorNode?.nodeName} ${s.anchorOffset} in ${s.anchorNode?.parentElement?.outerHTML.slice(0, 200)}`);
  if (chosen !== alone && (chosen >= 0 || first![0] === last![0])) problems.push(`the picture in line ${alone} should be chosen, and it is ${chosen}`);
  const lines = (t = "") => t.replace(/\r?\n(\s*\r?\n)*/g, "\n"); // empty paragraphs are only here
  if (lines(text) !== lines(w.text)) problems.push(`Writing has ${JSON.stringify(w.text)}`);
  return {
    composing: ed.composing(),
    /** Every item: how deep it is, and its words. */
    items: [...root.querySelectorAll<HTMLElement>("li")].map((li) => `${li.style.getPropertyValue("--d")} ${said(li.querySelector("div")!).trimStart().split("\n")[0]}`),
    lines: all,
    chosen,
    kinds: linesOf(root).map((l) => l.closest("table, pre, li, .raw, p, blockquote, h1, h2, h3, h4, h5, h6")!.tagName + (l.className === "raw" ? "RAW" : "")),
    text,
    from,
    to,
    /** At a drawn line, which holds no letters. What is written there goes in a line of its own. */
    drawn,
    fromDrawn,
    problems,
    clashes: w.clashes.map((c) => c.theirs).join("\n"),
  };
}
/** Any two places. `n`: it ends on this picture, as when the mouse is let go there. */
export function choose([a, x]: [number, number], [b, y]: [number, number], n = -1) {
  const boxes = root.querySelectorAll(".picture");
  const lines = linesOf(root);
  const at = (line: number, share: number): [Node, number] => {
    const l = lines[line % lines.length]!;
    const walker = document.createTreeWalker(l, NodeFilter.SHOW_TEXT, (n) => (n.parentElement!.closest(".picture") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
    const all: Text[] = [];
    while (walker.nextNode()) all.push(walker.currentNode as Text);
    // Between whole letters, as a person can.
    let left = Math.round(share * all.reduce((n, t) => n + t.length, 0));
    for (const t of all) {
      if (left <= t.length) {
        const ends = [0, ...[...new Intl.Segmenter().segment(t.data)].map((g) => g.index + g.segment.length)];
        return [t, ends.reduce((best, e) => (Math.abs(e - left) < Math.abs(best - left) ? e : best), 0)];
      }
      left -= t.length;
    }
    return [l, 0];
  };
  const end = n < 0 || !boxes.length ? at(b, y) : ([boxes[n % boxes.length]!, 0] as const);
  getSelection()!.setBaseAndExtent(...at(a, x), ...end);
  if (n >= 0) root.dispatchEvent(new MouseEvent("mouseup"));
}
/** With a clipboard of its own, since other programs use the real one. */
export function clip(type: "cut" | "paste", text?: string) {
  if (type === "cut" || text !== undefined) held = new DataTransfer();
  if (text !== undefined) held.setData("text/plain", text);
  const n = getSelection()!.anchorNode!;
  (n.nodeType === 3 ? n.parentNode! : n).dispatchEvent(new ClipboardEvent(type, { clipboardData: held, bubbles: true, cancelable: true }));
}
/** A picture from the clipboard, or let go over a line. */
export async function picture(line = -1, wait = 0) {
  slow = wait;
  const data = new DataTransfer();
  data.items.add(new File(["x"], "photo", { type: "image/png" }));
  const { x, y, width, height } = (linesOf(root)[line] ?? root).getBoundingClientRect();
  root.dispatchEvent(line < 0 ? new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }) : new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true, clientX: x + width / 3, clientY: y + height / 2 }));
  if (!wait) await arrived();
}
export async function arrived() {
  while (ed.arriving()) await ed.arriving();
}
/** The middle of a picture, and the place after it. */
export function pictureAt(n: number) {
  const all = [...root.querySelectorAll<HTMLElement>(".picture > img")];
  const img = all[n % all.length];
  if (!img) return null;
  img.scrollIntoView({ block: "center" });
  const { x, y, width, height } = img.getBoundingClientRect();
  const box = img.parentElement!;
  return { x: x + width / 2, y: y + height / 2, after: offset(box.parentNode, [...box.parentNode!.childNodes].indexOf(box) + 1) };
}
let held = new DataTransfer();
/** As when a misspelt word is put right from the menu. */
export function correct(text: string) {
  const { anchorNode, anchorOffset, focusNode, focusOffset } = getSelection()!;
  const [from, to] = [offset(anchorNode, anchorOffset)!, offset(focusNode, focusOffset)!];
  const ends = [[anchorNode!, anchorOffset], [focusNode!, focusOffset]] as [Node, number][];
  if (from[1] > to[1]) ends.reverse();
  const range = new StaticRange({ startContainer: ends[0]![0], startOffset: ends[0]![1], endContainer: ends[1]![0], endOffset: ends[1]![1] });
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertReplacementText", data: text, targetRanges: [range], bubbles: true, cancelable: true }));
}
export const spot = (line: number) => {
  const l = linesOf(root)[line % linesOf(root).length] ?? root;
  l.scrollIntoView({ block: "center" });
  const { x, y, height } = l.getBoundingClientRect();
  return [x + 3, y + Math.min(height / 2, 12)];
};
/** Somebody else changes the file. What is here and not saved is not in it. */
export async function outside(edit: "top" | "end" | "middle" | "inside", word: string, at: number) {
  const [{ head, text }] = (await core.read([id])) as [{ head: number; text: string }];
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const front = /^\uFEFF?(---\r?\n[^]*?\r?\n---\r?\n)?/.exec(text)![0];
  const body = text.slice(front.length);
  const gaps = [...body.matchAll(/(?:\r?\n){2}(?=\S)/g)].map((m) => m.index + m[0].length);
  const plain = [...body.matchAll(/^[A-Za-z]\w+ \w+(?=\r?$)/gm)];
  let now = `${word}${eol}${eol}${body}`;
  if (edit === "end") now = `${body.trimEnd()}${eol}${eol}${word}${eol}`;
  if (edit === "middle" && gaps.length) now = body.slice(0, gaps[at % gaps.length]) + word + eol + eol + body.slice(gaps[at % gaps.length]);
  if (edit === "inside" && plain.length) {
    const m = plain[at % plain.length]!;
    now = `${body.slice(0, m.index)}${m[0]} ${word}${body.slice(m.index + m[0].length)}`;
  }
  await core.write(id, head, front + now);
  if (/top|end/.test(edit) && texts) texts = new Set([...texts].map((t) => (edit === "top" ? word + t : t + word)));
  else texts = null;
}
export const settled = async () => {
  await new Promise((go) => setTimeout(go));
  await w.save();
  await new Promise((go) => setTimeout(go));
  await w.save();
  texts?.add(shown());
  return ((await core.read([id])) as [{ text: string }])[0].text;
};
export const save = () => void w.save();
export const act = (run: (ed: Editor) => void) => run(ed);
export const undoAll = () => {
  for (let i = 0; i < 600; i++) ed.undo();
  return ed.text();
};
