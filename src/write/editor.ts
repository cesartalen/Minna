import {
  cells, cut, DEEPEST, depthIn, END, farIn, formula, inline, isEmpty, isFormula, kind, letters, linked, make, MARKS, parse, PICTURE, placed, reshape, runs, settled, signs, source, stringify, textOf, withText,
  type Block, type Kind, type Mark, type Plan, type Run, type Type,
} from "./md.ts";
import type { Block as Drawn, Hand, Where } from "../types.ts";
import { address, fromHtml, leads, safe } from "./html.ts";
import { back as backwards, both, doubtful, explains, mover, whole as wholeSign, type Splice } from "./places.ts";
import { differences } from "./versions.ts";

/**
 * The editor: one `contenteditable` page over a list of blocks. The blocks decide what the text is, and the page shows
 * them. The browser does only plain typing, simple deletion and composition inside one line. Of that the letters are
 * compared with those in the block, never the HTML. Everything else is stopped in `beforeinput`. Undo is a list of changes.
 *
 * The caret is kept in the same way: `held` is where it was put last, or was seen when a key went down. If the browser has
 * moved it by the time something is written, it goes back first. Beside a picture, where the browser has no place for a
 * caret, there is a letter that is not in the text. A picture alone in its paragraph is chosen, and never written in.
 */
interface Options {
  /** A short first line is the title. For a note that is being begun. */
  titled?: boolean;
  /** Begins with an empty line after the text, and the caret there. */
  below?: boolean;
  /** The person changed the text. */
  onchange?(): void;
  /** Escape: the way out for those who use the keyboard. */
  onleave?(): void;
  /** Ctrl Y where nothing has been written. What was undone last is then something else. */
  onredo?(): void;
  onlink?(to: { note: string } | { url: string }): void;
  /** The id of the note a [[link]] leads to. */
  find?(link: string): string | undefined;
  /** Shows the picture that is written so, if there is one. */
  picture?(written: string, img: HTMLImageElement): void;
  /** Keeps a pasted or dropped picture, and gives how it is written. */
  onpicture?(picture: File): Promise<string | undefined>;
}
/** What is selected, for a bar with tools. */
export interface About { type: Type; level?: number; check?: boolean; empty: boolean; marks: Mark[]; /** An empty line. */ blank: boolean; /** What stands after [[ before the caret. */ name?: string; /** What stands before the caret in its paragraph, unless that is code. */ before?: string }
export interface Editor {
  text(): string;
  /** The text is another one now. The caret stays with its words, and what the person did can still be undone. */
  /** `step`: it is a step to undo here, as when a plugin mends what is written. */
  outside(text: string, step?: boolean): void;
  /** In the middle of a composed word, when nobody else may change the text. */
  composing(): boolean;
  /** Pictures that are still being saved, and come into the text when they are, even if it is no longer on the page. */
  arriving(): Promise<unknown> | undefined;
  undo(): void;
  redo(): void;
  /** Off: the same page, only to read. Boxes can still be ticked. */
  edit(on: boolean): void;
  /** The hand goes to the text: to a place it had before, or to the end. `follow`: the page scrolls to it. */
  focus(at?: Caret, follow?: boolean): void;
  /** Where one begins to write, seen from the top: below the title. */
  top(): Caret;
  /** As if these keys had been pressed. A new line is Enter. */
  type(keys: string): void;
  /** Where the caret was last, also when the text is not on the page any more. */
  caret(): Caret;
  about(): About | null;
  mark(kind: Mark): void;
  /** `note`: a note's name, whatever it looks like. */
  link(to: string, note?: boolean): void;
  /** The [[ that is being written becomes a link to this note. */
  name(to: string, title: string): void;
  /** Instead of an empty line. */
  add(what: "table" | "hr"): void;
  pictures(files: File[]): void;
  turn(to: Pick<Plan, "type" | "level" | "check">): void;
  table(what: "row" | "column", add: boolean): void;
  /** The chosen words become an answer, and the caret waits where its question goes. */
  ask(): void;
  /** The element that shows this paragraph now. `at` tells which, if there are more like it. */
  shown(paragraph: string, at?: number): HTMLElement | undefined;
  /** Goes to the heading with these words, or the paragraph that ends in "^" and this name, as a link says it. Tells whether there is one. */
  find(place: string): boolean;
  /** Where the link that this is in leads, as it is written. */
  to(el: Element): string | undefined;
  /** What one reads, paragraph by paragraph and cell by cell, and where its letters are on the page. */
  lines(): { at: HTMLElement; block: Block; type: Kind; text: string; range(from: number, to: number): Range; beside(some: Aside[]): void; /** Whether something can stand in the place of these letters: no picture, and no piece of a link. */ free(from: number, to: number): boolean; inside(some: Inside[]): void }[];
  /** The blocks that somebody else may draw. The name of an embed is as it is written, brackets and all. */
  blocks(): (Drawn & { at: HTMLElement })[];
  /** The block the caret is in, while somebody writes. */
  here(): HTMLElement | undefined;
  /** The blocks that are chosen from beginning to end. */
  chosen(): HTMLElement[];
  /** The caret goes to the beginning of this block. */
  into(at: HTMLElement): void;
  /**
   * What is before the caret in its paragraph, and what is chosen, or so many letters before the caret, as Markdown. `put` writes
   * instead of just that, wherever it is by then, and goes on after what it wrote. It throws if that is gone or changed, or the
   * text is not open for writing. The caret and the focus stay where they are, unless the caret was there.
   */
  said(letters?: number): Said;
}
/** Shown after so many letters of a line, and never part of the text. `by`: whose it is. */
export interface Aside { at: number; says: string; by: string }
/** An element in a line in the place of these letters, which are folded away. Neither it nor what is in it is part of the text. */
export interface Inside { from: number; to: number; el: HTMLElement }
type Said = Pick<Hand, "before" | "chosen" | "from" | "to" | "box"> & {
  /** The same for another place. */
  at(from: Where, to?: Where): Said;
  /** `inside`: by what stands in the line in the place of those letters. Then they look as they did, and it can also be while the text is
   *  only read, as a box can be ticked. `group`: all that is written for the same one, with nothing between, is one step to undo. */
  put(markdown: string, inside?: boolean, group?: object): void | Promise<void>;
  /** The caret and the focus go there, and the page follows. */
  go(): void | Promise<void>;
};

/** A place in the text: block, cell, letter. */
export interface Place { b: number; c: number; o: number }
interface Selected { a: Place; f: Place; from: Place; to: Place; empty: boolean; /** A picture alone in its paragraph. */ picture?: boolean }
type Points = [Node, number, Node, number];
type Caret = [anchor: Place, focus: Place] | null;
/** Where `put` writes. */
interface Spot { from: Place; to: Place; empty: boolean; /** What is chosen, as Markdown. */ words: string; gone?: boolean; /** What it writes looks so. */ next?: Partial<Run> }
interface Step { i: number; old: Block[]; put: Block[]; before: Caret; after: Caret; typing: boolean; /** Which letters gave way to which, if that is known. */ how?: Splice[]; places: Places; /** Those that follow each other with the same one are undone together. */ group?: object }
/** Where a plugin was to write, counted from the first block of a step. `over`: this is what it wrote itself. */
type Was = Pick<Spot, "from" | "to" | "gone"> & { over?: boolean };
/** Those places before and after a step. */
type Places = WeakMap<Spot, [before: Was, after: Was]>;

const TITLE = 64; // letters; a longer first line is text
const PAUSE = 600; // ms; typing with shorter pauses is one step
const TAG = { e: "span", w: "a", a: "a", c: "code", s: "s", i: "em", b: "strong" } as const; // innermost first
const AS = { b: "**", i: "*", s: "~~", c: "`" } as Record<Mark, string>;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: Node[]) {
  const e = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) e.setAttribute(name, value);
  e.append(...kids);
  return e;
}
const HOLD = "\u200b";
/** Holds a caret beside a picture. One letter in it is not in the text: the first, unless the browser wrote before it. */
const holds = (n: Node | null): n is HTMLElement => (n as Element | null)?.className === "hold";
const inHold = (n: Node) => holds(n.parentNode) && n.nodeValue!.includes(HOLD);
const size = (rs: Run[]) => letters(rs).length;
/** As source: for code, where a picture is what is written. */
const flat = (rs: Run[]): Run[] => [{ t: rs.map((r) => (r.t === PICTURE && r.e) || r.t).join("") }];
const isSource = (b: Block) => b.type === "code" || b.type === "raw";
const order = (x: Place, y: Place) => x.b - y.b || x.c - y.c || x.o - y.o;
const shifted = (b: Block, by: number, above: Block[]) => placed(b, Math.max(0, Math.min(DEEPEST, b.depth! + by)), above);
const setDepth = (e: HTMLElement, { type, depth }: Block) => {
  e.style.setProperty("--d", String(depth));
  if (type === "li") e.ariaLevel = String(depth! + 1);
  else e.className = depth === undefined ? "" : "in";
};
const ticked = (b: Block, check: boolean): Block => ({ ...b, check, pre: b.pre.replace(/\[[ xX]\]/, check ? "[x]" : "[ ]") });

/**
 * What a script commands with `document.execCommand` the browser does at once, without asking in `beforeinput`, and then the
 * page is no longer what the blocks say. So it is asked here, and what the editor knows nothing of is not done.
 */
const COMMANDS: Record<string, string> = {
  inserttext: "insertText", insertparagraph: "insertParagraph", insertlinebreak: "insertLineBreak", delete: "deleteContentBackward", forwarddelete: "deleteContentForward",
  undo: "historyUndo", redo: "historyRedo", bold: "formatBold", italic: "formatItalic",
};
if (typeof Document !== "undefined") {
  const command = Document.prototype.execCommand;
  Document.prototype.execCommand = function (name, ui, value) {
    const root = this.activeElement;
    const does = () => command.call(this, name, ui, value);
    if (!root?.matches(".ed[contenteditable=true]") || /^(copy|cut|paste|selectall)$/i.test(name)) return does();
    const inputType = COMMANDS[name.toLowerCase()];
    if (!inputType) return false;
    const data = inputType === "insertText" ? String(value ?? "") : null;
    // Not taken by the editor, it is plain typing.
    return !root.dispatchEvent(new InputEvent("beforeinput", { inputType, data, bubbles: true, cancelable: true })) || (data !== null && does());
  };
}

export function mount(root: HTMLElement, text: string, on: Options = {}): Editor {
  const file = parse(text);
  const blocks = file.blocks;
  /** The element of each block. */
  const els: HTMLElement[] = [];
  let past: Step[] = [];
  let future: Step[] = [];
  let lastTyped = 0;
  /** What the next typed letters should be, after Ctrl B with nothing selected. */
  let next: Partial<Run> | null = null;
  let composing = false;
  /** Where the word that is being composed begins. */
  let word: Place | null = null;
  /** This composition has made a step to undo. */
  let composed = false;
  /** Where the caret was put, or was seen last. null: a person is moving it, so what the browser has is right. */
  let held: Points | null = null;
  /** The picture that is chosen. */
  let chosen: Element | null = null;
  /** The block the browser is typing in, and the caret before it did. */
  let touched: HTMLElement | null = null;
  let caretBefore: Caret = null;
  /** Places that stay with their words, whatever is changed around them. */
  const kept = new Set<Place>();
  /** So do these, for as long as somebody has them. */
  const spots = new Set<WeakRef<Spot>>();
  /** While a plugin writes: the caret is not moved until all is done, and then to here if it was there. */
  let writing: { to?: Place; group?: object } | null = null;
  let arriving: Promise<unknown> | undefined;
  /** Where words were cut beside a picture, which is chosen now. Put back at once they go there, and not after it. */
  let cutAt: Place | null = null;

  // What an element stands for.
  const lines = new WeakSet<Node>(); // elements that hold the text of a block or a cell
  const pictures = new WeakMap<Node, Run>();
  const marks = new WeakMap<Node, { mark: Mark | "e"; as: string }>();
  const lists = new WeakSet<Node>();
  /** What is shown beside words in a line, as it was asked for. Only CSS says it, so that there are no letters to read or write in. */
  const asides = new WeakMap<Node, { as: string; els: HTMLElement[] }>();
  const insides = new WeakMap<Node, { as: string; els: HTMLElement[] }>();
  /** What others have put into lines. All that is asked of the page passes over them. */
  const guests = new WeakSet<Node>();
  const guestOf = (n: Node | null): Node | null => (!n || n === root || guests.has(n) ? (n === root ? null : n) : guestOf(n.parentNode));
  /** Had the focus in one of them when its line was drawn again. */
  let left: HTMLElement | null = null;

  const read = (b: Block, c = 0) => textOf(b, c, file.eol);
  const put = (b: Block, c: number, rs: Run[]) => withText(b, c, rs, file.eol);
  const paragraph = (rs: Run[], sep = ""): Block => ({ ...make({ type: "p", rs, eol: file.eol }), sep });
  /** The same words as a paragraph. Without an empty line after it, other programs would read the rest of its list as part of it. */
  const plain = (b: Block) => paragraph(read(b), b.type === "li" ? file.eol + file.eol : b.sep);

  // ---------------------------------------------------------------- drawing

  function drawRun(r: Run): Node {
    if (r.t === PICTURE && r.e) {
      const name = /\[([^\]]*)/.exec(r.e.replace("![[", "!["))?.[1] ?? "";
      const img = el("img", { alt: name, hidden: "" });
      const box = el("span", { class: "picture", contenteditable: "false" }, img, el("span", {}, document.createTextNode(name || "Picture")));
      pictures.set(box, r);
      on.picture?.(r.e, img);
      return box;
    }
    let n: Node = document.createTextNode(r.t);
    for (const mark of Object.keys(TAG) as (keyof typeof TAG)[]) {
      const as = r[mark];
      if (!as) continue;
      const e = el(TAG[mark], {}, n);
      if (mark === "w") {
        const id = on.find?.(linked(as));
        e.setAttribute("href", "#");
        if (/[^|]\|$/.test(as)) e.title = linked(as); // only its name is shown
        if (id) e.dataset.note = id;
        else e.className = "nowhere";
      }
      const url = mark === "a" ? safe(leads(as)) : "";
      if (url) Object.assign(e, { href: url, title: url });
      marks.set(e, { mark, as });
      n = e;
    }
    return n;
  }
  function fill<E extends HTMLElement>(line: E, rs: Run[]): E {
    line.replaceChildren();
    rs.forEach((r, i) => {
      const isPicture = r.t === PICTURE && r.e;
      if (isPicture && !/[^\n]$/.test(rs[i - 1]?.t.replace(PICTURE, "") ?? "")) line.append(el("span", { class: "hold" }, document.createTextNode(HOLD)));
      line.append(drawRun(r));
      if (isPicture && /^(\n|$)/.test(rs[i + 1]?.t ?? "")) line.append(el("span", { class: "hold" }, document.createTextNode(HOLD)));
    });
    if (!rs.length || rs.at(-1)!.t.endsWith("\n")) line.append(el("br")); // or the last line has no height
    lines.add(line);
    return line;
  }
  function showBeside(line: HTMLElement, c: number, b: number, some: Aside[]) {
    const [was, as] = [asides.get(line), JSON.stringify(some)];
    if (was ? was.as === as && was.els.every((e) => line.contains(e)) : !some.length) return;
    was?.els.forEach((e) => e.remove());
    line.normalize();
    // From the back, so that the places of those before are the same.
    const made = some.toReversed().sort((x, y) => y.at - x.at).map(({ at, says, by }) => {
      const e = el("span", { class: "beside", "data-says": says, "data-by": by });
      const range = new Range();
      range.setStart(...point({ b, c, o: at }));
      range.insertNode(e);
      return e;
    });
    some.length ? asides.set(line, { as, els: made }) : asides.delete(line);
    if (held && points() && document.activeElement === root) saw(); // the caret is as it was, in other nodes
  }
  function free(rs: Run[], from: number, to: number) {
    let at = 0;
    return rs.every((r) => {
      const [start, end] = [at, (at += r.t.length)];
      return !(r.e || r.a || r.w) || from >= end || to <= start || (!!(r.a || r.w) && from <= start && to >= end);
    });
  }
  function showInside(line: HTMLElement, c: number, b: number, some: Inside[]) {
    const [was, as] = [insides.get(line), JSON.stringify(some)];
    const same = was ? was.as === as && was.els.length === some.length && was.els.every((e, i) => e === some[i]!.el && line.contains(e)) : !some.length;
    if (!same) {
      const own = points();
      const now = own && (line.contains(own[0]) || line.contains(own[2])) ? ([place(own[0], own[1]), place(own[2], own[3])] as const) : null; // the browser loses it when letters are moved
      for (const e of was?.els ?? []) if (line.contains(e)) e.remove();
      for (const e of line.querySelectorAll(".covered")) e.replaceWith(...e.childNodes);
      line.normalize();
      if (some.length && line.querySelector(".hold")) fill(line, read(blocks[b]!, c)); // there may be letters beside its own
      const kids = [...line.childNodes].map((n) => ({ n, from: 0, to: 0 }));
      let at = 0;
      for (const kid of kids) [kid.from, kid.to] = [at, (at += leaves({ childNodes: [kid.n] }).reduce((n, x) => n + x.t.length, 0))];
      const textIn = (n: Node): Text => (n.nodeType === 3 ? (n as Text) : textIn(n.firstChild!));
      // From the back, so that the places of those before are the same.
      for (const { from, to, el: e } of some.toReversed()) {
        guests.add(e);
        if (from === to) {
          const kid = kids.find((k) => k.to >= from && k.to > k.from);
          if (!kid) line.prepend(e);
          else if (from === kid.from) line.insertBefore(e, kid.n);
          else if (from === kid.to) line.insertBefore(e, kid.n.nextSibling);
          else textIn(kid.n).splitText(from - kid.from).before(e);
          continue;
        }
        let first: Node | undefined;
        for (const kid of kids) {
          if (kid.to <= from || kid.from >= to) continue;
          let n: ChildNode = kid.n;
          if (kid.from < from || kid.to > to) {
            n = textIn(n);
            if (kid.to > to) (n as Text).splitText(to - kid.from);
            if (kid.from < from) n = (n as Text).splitText(from - kid.from);
          }
          const cover = el("span", { class: "covered" });
          n.replaceWith(cover);
          cover.append(n);
          if (kid.n === n) kid.n = cover;
          kid.to = Math.max(kid.from, Math.min(kid.to, from));
          first ??= cover;
        }
        (first as ChildNode | undefined)?.before(e);
      }
      some.length ? insides.set(line, { as, els: some.map((x) => x.el) }) : insides.delete(line);
      if (now?.[0] && now[1]) stay(now[0], now[1]);
    }
    if (!left || !line.contains(left)) return;
    if (document.activeElement === document.body) left.focus({ preventScroll: true });
    left = null;
  }
  /** The letters and the pictures in a line, each with the marks it is shown with, as `drawRun` would make them. */
  function leaves(line: { childNodes: Iterable<Node> }, marked = "") {
    const out: { t: string; as: string }[] = [];
    for (const n of line.childNodes) {
      if (guests.has(n)) continue;
      const [picture, mark] = [pictures.get(n), marks.get(n)];
      if (picture) out.push({ t: PICTURE, as: `${marked}e${picture.e}` });
      else if (n.nodeType === 3) inHold(n) && n.nodeValue === HOLD ? 0 : out.push({ t: inHold(n) ? n.nodeValue!.replace(HOLD, "") : n.nodeValue!, as: marked });
      else if (n.nodeName === "BR") out.push({ t: "", as: "br" });
      else out.push(...leaves(n, marked + (mark ? mark.mark + mark.as : "?")));
    }
    return out;
  }
  const said = (line: Node) => leaves(line).map((x) => x.t).join("");
  /** The page shows a line exactly as it would be drawn. */
  function isDrawn(line: HTMLElement, rs: Run[]) {
    line.normalize();
    const want = rs.map((r) => ({ t: r.t, as: (Object.keys(TAG).reverse() as (keyof typeof TAG)[]).map((k) => (r[k] ? k + r[k] : "")).join("") }));
    if (!rs.length || rs.at(-1)!.t.endsWith("\n")) want.push({ t: "", as: "br" });
    return JSON.stringify(leaves(line)) === JSON.stringify(want);
  }
  function draw(b: Block): HTMLElement {
    if (b.type === "hr") return el("hr", { contenteditable: "false" });
    if (b.type === "table") {
      let n = 0;
      return el("table", {}, el("tbody", {}, ...b.rows!.map((r, i) => el("tr", {}, ...r.cells.map(() => fill(el(i ? "td" : "th", i ? {} : { scope: "col" }), read(b, n++)))))));
    }
    const rs = read(b);
    if (b.type === "li") {
      const li = el("li");
      if (b.check !== undefined) li.append(el("span", { class: "box", role: "checkbox", tabindex: "0", "aria-checked": String(b.check), "aria-label": letters(rs) || "Done", contenteditable: "false" }));
      li.append(fill(el("div"), rs));
      setDepth(li, b);
      return li;
    }
    if (b.type === "code") return el("pre", { spellcheck: "false" }, fill(el("code"), rs));
    if (b.type === "raw") return fill(el("div", { class: "raw", spellcheck: "false" }), rs);
    if (b.type === "h") return fill(el(`h${b.level}` as "h1"), rs);
    const e = fill(el(b.type === "quote" ? "blockquote" : "p"), rs);
    if (b.depth !== undefined) setDepth(e, b);
    return e;
  }
  const linesOf = (e: Element): HTMLElement[] => (lines.has(e) ? [e as HTMLElement] : [...e.querySelectorAll<HTMLElement>(":is(td, th, li > div, pre > code):not(.inline *)")]);
  /** The child of the page a block is in: itself, or its list. */
  const outer = (e: HTMLElement) => (lists.has(e.parentNode!) ? e.parentElement! : e);

  /** Puts the elements [from, to) into the page after the one before them. Items that follow each other share one list. */
  function attach(from: number, to: number) {
    for (let i = from; i < Math.min(to, els.length); i++) {
      const [e, b, before] = [els[i]!, blocks[i]!, els[i - 1]];
      const list = before && lists.has(before.parentNode!) ? before.parentElement! : null;
      if (before && list && b.type === "li" && (b.depth! > 0 || b.ordered === (list.tagName === "OL"))) {
        const own = e.parentElement; // a list of its own, if it was here before
        if (own === list) continue;
        before.after(...(own ? own.children : [e]));
        own?.remove();
        continue;
      }
      if (before && list && before.nextSibling) {
        // Something else in the middle of a list: what follows is another list.
        const rest = el(list.tagName.toLowerCase() as "ul");
        lists.add(rest);
        rest.append(...[...list.children].slice([...list.children].indexOf(before) + 1));
        list.after(rest);
      }
      let whole = b.type === "li" && e.parentNode && lists.has(e.parentNode) && !e.previousSibling ? e.parentElement! : e;
      if (b.type === "li" && whole === e) {
        whole = el(b.ordered ? "ol" : "ul");
        lists.add(whole);
      }
      if (whole !== e) whole.prepend(e);
      const above = before ? outer(before) : null;
      if (whole.parentNode !== root || whole.previousSibling !== above) root.insertBefore(whole, above ? above.nextSibling : root.firstChild);
    }
    number(from, to);
  }
  /** Every item as deep as it is when the file is read, wherever it was before. Answers where the changes end. */
  function nest(from: number, to: number) {
    while (blocks[from - 1]?.depth !== undefined) from--;
    const list: number[] = [];
    for (let k = from; blocks[k] && (k < to || list.length); k++) {
      const depth = depthIn(list, blocks[k]!);
      if (depth === blocks[k]!.depth) continue;
      setDepth(els[k]!, (blocks[k] = { ...blocks[k]!, depth }));
      to = Math.max(to, k + 1);
    }
    return to;
  }
  /** Numbers in every list in [from, to], as every reader of Markdown shows them: the first as written, then one more each time. */
  function number(from: number, to: number) {
    // A paragraph that belongs to an item has a depth too.
    const goesOn = (k: number) => blocks[k]?.depth !== undefined && blocks[k - 1]?.depth !== undefined;
    let k = Math.min(from, blocks.length - 1);
    while (goesOn(k)) k--;
    let at: number[] = [];
    for (; blocks[k] && (k <= to || goesOn(k)); k++) {
      if (!goesOn(k)) at = [];
      const { type, depth, ordered, pre } = blocks[k]!;
      if (depth !== undefined) at.length = Math.min(at.length, depth + 1);
      if (type !== "li") continue;
      if (ordered) els[k]!.dataset.n = String((at[depth!] = at[depth!] === undefined ? Number(/\d+/.exec(pre)![0]) : at[depth!]! + 1));
      else delete at[depth!];
    }
  }
  /** Every place that somebody has stays with its words. `how`: what was done. Without it the words are compared. */
  function keep(i: number, was: Block[], some: Block[], how?: Splice[], typing = false, step?: Step) {
    const to = carrier(i, was, some, how);
    kept.forEach((p) => Object.assign(p, to(p).at));
    if (seen) seen = [to(seen[0]).at, to(seen[1]).at];
    return keepSpots(i, was, some, how, typing, step);
  }
  /** `step`: it is undone or done again, and knows where the places were that it changed. */
  function keepSpots(i: number, was: Block[], some: Block[], how?: Splice[], typing = false, step?: Step): Places {
    const places: Places = new WeakMap();
    if (writing) return places; // when all is written
    const [to, beside] = [carrier(i, was, some, how), carrier(i, was, some, how, typing)];
    const same = (x: Was, y: Was) => (x.gone || y.gone ? !!x.gone === !!y.gone : !order(x.from, y.from) && !order(x.to, y.to));
    for (const ref of spots) {
      const at = ref.deref();
      const known = at && step?.places.get(at);
      const back = step?.put === was;
      if (!at || (back && known?.[0].over)) {
        if (at) at.gone = true;
        spots.delete(ref);
        continue;
      }
      const before = stands(at, i);
      if (known && same(known[back ? 1 : 0], before)) {
        const { from, to, gone } = known[back ? 0 : 1];
        Object.assign(at, { from: { ...from, b: from.b + i }, to: { ...to, b: to.b + i }, gone });
      } else if (!at.gone) {
        // What is written just beside the chosen words is not among them.
        const [from, end] = at.empty ? [beside(at.from), beside(at.to)] : [to(at.from, true), to(at.to)];
        Object.assign(at, { from: from.at, to: end.at, gone: from.gone || end.gone });
        if (before.to.b >= 0 && before.from.b < was.length) places.set(at, [before, stands(at, i)]);
      }
    }
    return places;
  }
  const stands = ({ from, to, gone }: Spot, i: number): Was => ({ from: { ...from, b: from.b - i }, to: { ...to, b: to.b - i }, gone });
  function swap(i: number, count: number, some: Block[], how?: Splice[], typing = false, step?: Step) {
    const guest = guestOf(document.activeElement);
    if (guest) left = document.activeElement as HTMLElement;
    const here = !guest && root.contains(document.activeElement);
    for (const e of els.splice(i, count, ...some.map(draw))) {
      const whole = outer(e);
      e.remove();
      if (whole !== e && !whole.firstChild) whole.remove();
    }
    const was = blocks.splice(i, count, ...some);
    const places = keep(i, step ? (some === step.old ? step.put : step.old) : was, some, how, typing, step);
    attach(i, nest(i, i + some.length + 1));
    // A box that had focus may be gone, and the next keys are for this text.
    if (here && !root.contains(document.activeElement)) root.focus({ preventScroll: true });
    return places;
  }

  // ---------------------------------------------------------------- places

  /** What `mover` counts in: the letters of each paragraph and cell. */
  const texts = (some: Block[]) => some.flatMap((b) => (cells(b).length ? cells(b).map((_, c) => letters(read(b, c))) : [""]));
  const lineAt = (some: Block[], b: number, c: number) => some.slice(0, b).reduce((n, x) => n + Math.max(1, cells(x).length), c);
  const length = (some: string[]) => some.reduce((n, t) => n + t.length + 1, 0);
  const offset = (some: Block[], { b, c, o }: Place) => length(texts(some).slice(0, lineAt(some, b, c))) + o;
  /** `some` instead of `was`, if that is only to write instead of what is between two places. */
  function instead(i: number, was: Block[], some: Block[], from: Place, to: Place): Splice[] | undefined {
    if (from.b < i || to.b >= i + was.length) return;
    const [old, now] = [texts(was), texts(some)];
    const [x, y] = [from, to].map((p) => offset(was, { ...p, b: p.b - i })) as [number, number];
    const by = length(now) - length(old);
    // Cells are emptied, but stay.
    let start = 0;
    const each = old.flatMap((t) => {
      const [at, end] = [Math.max(x, start), Math.min(y, start + t.length)];
      start += t.length + 1;
      return end < at ? [] : [{ at, del: end - at, ins: 0 }];
    });
    if (each[0]) each[0].ins = by + each.reduce((n, s) => n + s.del, 0);
    return [[{ at: x, del: y - x, ins: by + y - x }], each].find((how) => how[0] && how[0].ins >= 0 && explains(how, old, now));
  }
  /** Tells where places are once `some` stands instead of `was`. `after`: after what was put in just there. */
  function carrier(i: number, was: Block[], some: Block[], how?: Splice[], typing = false) {
    let move: ReturnType<typeof mover> | undefined;
    return (p: Place, after = false): { at: Place; gone: boolean } => {
      if (p.b < i) return { at: { ...p }, gone: false };
      if (p.b >= i + was.length) return { at: { ...p, b: p.b + some.length - was.length }, gone: false };
      if (!some.length) return { at: { b: Math.max(0, i - 1), c: 0, o: i ? END : 0 }, gone: true };
      if (!move) {
        const [old, now] = [texts(was), texts(some)];
        const shape = (b: Block[]) => (b.length === 1 && b[0]!.rows ? b[0]!.rows.map((r) => r.cells.length).join() : NaN);
        move = mover(old, now, how ?? (explains([], old, now) ? [] : null), typing, shape(was) === shape(some));
      }
      const { n, o, gone } = move(lineAt(was, p.b - i, p.c), p.o, after);
      let [b, c] = [0, n];
      while (b < some.length - 1 && c >= Math.max(1, cells(some[b]!).length)) c -= Math.max(1, cells(some[b++]!).length);
      return { at: { b: i + b, c, o }, gone };
    };
  }

  /** How many letters there are in `line` before a place in the page. */
  function measure(line: Node, node: Node, off: number) {
    let n = 0;
    const found = (x: Node): boolean => {
      if (inHold(x) && (x !== node || off > x.nodeValue!.indexOf(HOLD))) n--;
      if (x === node && x.nodeType === 3) {
        n += off;
        return true;
      }
      if (guests.has(x)) return x.contains(node);
      if (pictures.has(x)) {
        const inside = x.contains(node);
        if (!inside || off) n++;
        return inside;
      }
      if (x.nodeType === 3) {
        n += x.nodeValue!.length;
        return false;
      }
      for (let i = 0; i < x.childNodes.length; i++) if ((x === node && i === off) || found(x.childNodes[i]!)) return true;
      return x === node;
    };
    found(line);
    return n;
  }
  function blockAt(node: Node) {
    while (node.parentNode !== root && !lists.has(node.parentNode!)) node = node.parentNode!;
    return els.indexOf(node as HTMLElement);
  }
  function endOf(b: number): Place {
    const c = Math.max(0, cells(blocks[b]!).length - 1);
    return { b, c, o: size(read(blocks[b]!, c)) };
  }
  function place(node: Node, off: number): Place | null {
    if (!root.contains(node)) return null;
    if (node === root || lists.has(node)) {
      const child = node.childNodes[off] ?? (node === root ? null : outer(node.lastChild as HTMLElement).nextSibling);
      return child ? { b: els.indexOf((lists.has(child) ? child.firstChild : child) as HTMLElement), c: 0, o: 0 } : endOf(blocks.length - 1);
    }
    const b = blockAt(node);
    const all = linesOf(els[b]!);
    const c = all.findIndex((l) => l.contains(node));
    if (c >= 0) return { b, c, o: measure(all[c]!, node, off) };
    const range = document.createRange();
    range.setStart(node, off);
    const after = all.findIndex((l) => range.comparePoint(l, 0) >= 0);
    return after >= 0 ? { b, c: after, o: 0 } : endOf(b);
  }
  /** What the browser has now, if it is in this text. */
  function points(): Points | null {
    const { anchorNode: a, anchorOffset, focusNode: f, focusOffset } = getSelection()!;
    return a && f && root.contains(a) && root.contains(f) ? [a, anchorOffset, f, focusOffset] : null;
  }
  /** Where the browser can write: in a line, and not in the name of a picture. */
  const canWrite = (n: Node | null): boolean => !!n && n !== root && !pictures.has(n) && !guests.has(n) && (lines.has(n) || canWrite(n.parentNode));
  /** Before anything is written: puts the caret back if the browser has moved it by itself. Tells whether it had. */
  function hold() {
    const now = points();
    const moved = !!held && root.contains(held[0]) && root.contains(held[2]) && !now?.every((x, i) => x === held![i]);
    if (moved) getSelection()!.setBaseAndExtent(...held!);
    // Or it would write outside of the text, or take letters though none are chosen.
    const s = points() && selection();
    const { anchorNode, focusNode, isCollapsed } = getSelection()!;
    if (!s || blocks[s.f.b]!.type === "hr" || (canWrite(anchorNode) && canWrite(focusNode) && (!s.empty || isCollapsed))) return moved;
    select(s.a, s.f, false);
    return true;
  }
  let seen: Caret = null;
  /** The caret is only in `seen`, until the text has the focus again. */
  let adrift = false;
  /** The caret is where a person, or the editor, has put it. */
  function saw() {
    adrift = false;
    held = points();
    const s = held && selection();
    if (s) seen = [s.a, s.f];
    const now = s && s.picture ? els[s.f.b]!.querySelector(".picture") : null;
    if (now !== chosen) {
      chosen?.classList.remove("chosen");
      now?.classList.add("chosen");
      chosen = now;
    }
  }
  /** A picture that is all there is in its paragraph. */
  const isPicture = (b: Block | undefined) => !!b && /^(p|h|li|quote)$/.test(b.type) && letters(read(b)) === PICTURE;
  function selection(): Selected | null {
    if (document.activeElement === root && !points()) hold();
    const s = points();
    if (!s) return null;
    const a = place(s[0], s[1]);
    const f = place(s[2], s[3]);
    if (!a || !f) return null;
    let [from, to] = order(a, f) <= 0 ? [a, f] : [f, a];
    // Three clicks choose a paragraph and go on to the first place in the next one, which is not meant.
    if (!to.o && (to.b > from.b || to.c > from.c)) {
      const end = to.c ? { ...to, c: to.c - 1, o: size(read(blocks[to.b]!, to.c - 1)) } : endOf(to.b - 1);
      if (order(from, end) < 0) to = end;
    }
    if (from.o && from.b < to.b && isPicture(blocks[from.b])) from = { b: from.b + 1, c: 0, o: 0 }; // after it, which is where the next one begins
    if (from.b === to.b && isPicture(blocks[from.b])) {
      [from, to] = [{ ...from, o: 0 }, { ...from, o: 1 }];
      return { a: from, f: to, from, to, empty: false, picture: true };
    }
    const empty = !order(from, to);
    return order(a, f) <= 0 ? { a: from, f: to, from, to, empty } : { a: to, f: from, from, to, empty };
  }
  /** Only this place, as if the caret was there. */
  const only = (p: Place): Selected => ({ a: p, f: p, from: p, to: p, empty: true, picture: isPicture(blocks[p.b]) });
  const caret = (s = selection()): Caret => s && [s.a, s.f];
  /** The other way: where in the page a place is. */
  function point({ b, c, o }: Place): [Node, number] {
    const e = els[Math.min(b, els.length - 1)]!;
    const line = linesOf(e)[c];
    if (!line) return [e.parentNode!, [...e.parentNode!.childNodes].indexOf(e)];
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (n) =>
      guests.has(n) ? NodeFilter.FILTER_REJECT : pictures.has(n) || n.nodeType === 3 ? NodeFilter.FILTER_ACCEPT : pictures.has(n.parentNode!) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP,
    );
    let left = o;
    let found: [Node, number] | null = null;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const parent = n.parentNode!;
      if (!pictures.has(n)) {
        const extra = Number(inHold(n) && left >= n.nodeValue!.indexOf(HOLD));
        // Between a line break and a picture the caret stands beside the picture.
        if (found) return extra ? [n, 1] : found;
        const size = n.nodeValue!.length - Number(inHold(n));
        if (left < size) return [n, left + extra];
        if (left === size) found = [n, left + extra];
        left -= size;
      } else if (pictures.has(parent)) continue;
      else if (found) return found;
      else if (left < 1) return [parent, [...parent.childNodes].indexOf(n as ChildNode)];
      else left--;
    }
    return found ?? [line, line.childNodes.length - (line.lastChild?.nodeName === "BR" ? 1 : 0)];
  }
  function select(a: Place, f = a, follow = true) {
    if (a.b === f.b && isPicture(blocks[a.b])) a = f = { ...a, o: 1 };
    getSelection()!.setBaseAndExtent(...point(a), ...point(f));
    saw();
    if (follow && document.activeElement === root) reveal();
  }
  /** As `select`, but the focus stays where it is. The browser would move it to where it puts a caret. */
  function stay(a: Place, f: Place) {
    if (document.activeElement === root || !root.isContentEditable) return select(a, f, false);
    const now = points() && caret();
    seen = [a, f];
    if (now && !order(now[0], a) && !order(now[1], f)) return;
    if (points()) getSelection()!.removeAllRanges(); // it is somewhere else now
    adrift = true;
  }
  /** The browser follows the caret only when it types itself. */
  function reveal() {
    const s = getSelection()!;
    const range = document.createRange();
    range.setStart(s.focusNode!, s.focusOffset);
    const at = range.getClientRects()[0] ?? els[selection()?.f.b ?? 0]?.getBoundingClientRect();
    if (at) follow(at);
  }
  /** `first`: it is to be read from there, so it comes to the top. */
  function follow(at: DOMRect, first = false) {
    let box = root.parentElement;
    while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
    if (!box) return;
    const { top: edge, bottom } = box.getBoundingClientRect();
    const top = edge + (parseFloat(getComputedStyle(box).scrollPaddingTop) || 0);
    if (first || at.top < top + 8) box.scrollTop -= top + 24 - at.top;
    else if (at.bottom > bottom - 8) box.scrollTop += at.bottom - bottom + 24;
  }

  // ---------------------------------------------------------------- changing and undoing

  /** While a note is begun its first line is a heading for as long as it is short. */
  function titled(b: Block): Block {
    const rs = read(b);
    if (isPicture(b)) return b;
    const short = size(rs) <= TITLE && !/\n|^Q: /.test(letters(rs));
    if (b.type === "p" && short) return { ...make({ type: "h", rs, eol: file.eol }), sep: b.sep };
    return b.type === "h" && !short ? paragraph(rs, b.sep) : b;
  }
  /** What a paragraph is by what is written in it now. */
  const became = (b: Block, i: number) => (on.titled && !i ? titled(b) : (formula(b, file.eol) ?? b));
  /** The one way to change the text: `some` instead of `count` blocks at `i`. `how`: which letters, or between which places. */
  function change(i: number, count: number, some: Block[], to: Place | null, how?: Splice[] | { from: Place; to: Place }, typing = false) {
    cutAt = null;
    const before = caret();
    const below = -some.length;
    some = settled(blocks, i, count, some);
    count += below + some.length;
    const old = blocks.slice(i, i + count);
    if (blocks.length - count + some.length === 0) some = [paragraph([])];
    some = some.map((b, k) => {
      const now = became(b, i + k);
      if (now.type === "raw" && b !== now) {
        // Signs that had made something bold are there again.
        const longer = (o: number) => signs(cut(read(b), 0, o)).length;
        if (longer(END) !== size(read(b))) how = undefined;
        if (to?.b === i + k) to = { ...to, o: longer(to.o) };
      }
      return now;
    });
    if (how && !Array.isArray(how)) how = instead(i, old, some, how.from, how.to);
    const places = swap(i, count, some, how, typing);
    record({ i, old, put: some, before, after: to && [to, to], typing, how, places });
    if (writing) return void (writing.to = to ?? undefined);
    if (to) select(to);
    on.onchange?.();
  }
  function record(step: Step) {
    const last = past.at(-1);
    const now = Date.now();
    const goesOn = step.typing && last?.typing && last.i === step.i && last.put.length === 1 && step.old.length === 1 && step.put.length === 1;
    if (goesOn && (composing ? composed : now - lastTyped < PAUSE)) {
      merge(last, step);
      if (last.old.length === 1 && source(last.old[0]!) === source(last.put[0]!)) {
        // Typed and taken away again.
        past.pop();
        blocks[step.i] = { ...blocks[step.i]!, fresh: last.old[0]!.fresh };
      }
    } else past.push(step);
    trim();
    future = [];
    lastTyped = now;
    composed = composing;
  }
  /** `step` came just after `last`, and instead of the very blocks that it had put there. */
  function merge(last: Step, step: Step) {
    Object.assign(last, { put: step.put, after: step.after, how: last.how && step.how && both(last.how, step.how) });
    for (const ref of spots) {
      const at = ref.deref();
      const [first, then] = [at && last.places.get(at), at && step.places.get(at)];
      if (first && then) first[1] = then[1];
    }
  }
  /** What is undone together is also forgotten together, and never while it is being written. */
  function trim() {
    while (past.length > 500) {
      const { group } = past[0]!;
      if (group && group === (writing?.group ?? past.at(-1)!.group)) return;
      do past.shift();
      while (group && past[0]?.group === group);
    }
  }
  function travel(back: boolean) {
    sync();
    if (composing) return;
    const [from, to] = back ? [past, future] : [future, past];
    let step = from.pop();
    if (!step) return void (back || to.length || on.onredo?.());
    for (;;) {
      swap(step.i, (back ? step.put : step.old).length, back ? step.old : step.put, back ? step.how && backwards(step.how) : step.how, false, step);
      to.push(step);
      step.typing = false;
      if (!step.group || from.at(-1)?.group !== step.group) break;
      step = from.pop()!;
    }
    const where = back ? step.before : step.after;
    if (where) select(...where);
    on.onchange?.();
  }

  /**
   * Text that takes the place of the letters [from, to). It looks like what it replaces, or like the letter before it, and
   * is in a link or in code only when both its sides are.
   */
  function over(rs: Run[], from: number, to: number, some: Run[]) {
    const at = (o: number) => cut(rs, o, o + 1)[0];
    const [near, last] = to > from ? [at(from), at(to - 1)] : [from ? at(from - 1) : undefined, at(from)];
    const m: Partial<Run> = next ?? { b: near?.b, i: near?.i, s: near?.s };
    const accent = to === from && /^\p{M}/u.test(letters(some)); // belongs to the letter before it
    for (const k of ["a", "w", "c"] as const) if (near?.[k] && (near[k] === last?.[k] || accent)) m[k] = near[k];
    next = null;
    return [...cut(rs, 0, from), ...some.map((r) => ({ ...m, ...r })), ...cut(rs, to)];
  }
  /** Takes in what the browser has typed: the letters that differ, and nothing else. */
  function sync() {
    const i = touched ? els.indexOf(touched) : -1;
    if (!composing) touched = null;
    if (i < 0) return;
    held = points();
    const s = selection();
    let b = blocks[i]!;
    let all = linesOf(els[i]!);
    // The browser may take an emptied line out of the page. Then the whole block is read, and drawn again.
    const whole = all.length === cells(b).length;
    const how: Splice[] = [];
    if (!whole && !b.rows) all = [els[i]!];
    all.forEach((line, c) => {
      const [was, now] = [letters(read(b, c)), said(line)];
      if (was === now) return;
      // The same letter may stand on both sides: what was typed ends at the caret.
      const after = whole && s?.f.b === i && s.f.c === c ? now.length - s.f.o : now.length;
      let [from, same] = [0, 0];
      while (same < Math.min(after, was.length) && was.at(-1 - same) === now.at(-1 - same)) same++;
      while (from < Math.min(was.length, now.length) - same && was[from] === now[from]) from++;
      // Two signs may begin or end alike inside. An accent may come or go alone, but a place is never before it in its sign.
      if (/[\udc00-\udfff]/.test(was[from] ?? now[from] ?? "") && /[\ud800-\udbff]/.test(was[from - 1] ?? "")) from--;
      if (/[\udc00-\udfff]/.test(was.at(-same) ?? "") && same && /[\ud800-\udbff]/.test(was.at(-1 - same) ?? now.at(-1 - same) ?? "")) same--;
      b = put(b, c, over(read(b, c), from, was.length - same, [{ t: now.slice(from, now.length - same) }]));
      from = Math.min(wholeSign(was, from, true), wholeSign(now, from, true));
      same = Math.min(was.length - wholeSign(was, was.length - same), now.length - wholeSign(now, now.length - same));
      how.push({ at: offset([blocks[i]!], { b: 0, c, o: from }), del: was.length - same - from, ins: now.length - same - from });
    });
    const old = blocks[i]!;
    let places: Places | undefined;
    if (!composing) {
      if (became(b, i) !== b) return change(i, 1, [b], s?.f ?? null, how, true);
      const wrong = all.filter((line, c) => !whole || !isDrawn(line, read(b, c)));
      if (!whole) places = swap(i, 1, [b], how, true);
      else all.forEach((line, c) => wrong.includes(line) && fill(line, read(b, c)));
      if (wrong.length && s) select(s.a, s.f);
    }
    if (b === old) return;
    places ??= keep(i, [old], [b], how, true); // or it was done when it was drawn again
    seen = caret(s) ?? seen; // before the browser tells, since the page may be another one by then
    blocks[i] = b;
    const to = nest(i, i + 1);
    if (to > i + 1) attach(i, to);
    record({ i, old: [old], put: [b], before: caretBefore, after: caret(s), typing: true, how, places });
    on.onchange?.();
  }

  // ---------------------------------------------------------------- edits

  /** The blocks that stand where `from.b` to `to.b` were, once what is between the two places is gone. */
  function without({ from, to }: { from: Place; to: Place }): [Block, ...Block[]] {
    const [x, y] = [blocks[from.b]!, blocks[to.b]!];
    const clear = (b: Block, lo: Place, hi: Place) => {
      cells(b).forEach((_, c) => {
        const rs = read(b, c);
        b = put(b, c, [...cut(rs, 0, c < lo.c ? END : c === lo.c ? lo.o : 0), ...cut(rs, c > hi.c ? 0 : c === hi.c ? hi.o : END)]);
      });
      return b;
    };
    if (x.type === "hr" && from.b === to.b) return [paragraph([])];
    if (from.b === to.b) return [clear(x, from, to)];
    const stands = (b: Block) => b.type === "table" || b.type === "hr";
    if (!stands(x) && !stands(y)) {
      if (x.type === "p" && !size(read(x)) && !to.o) return [y];
      const rest = isSource(x) ? flat(cut(read(y), to.o)) : cut(read(y), to.o);
      return [{ ...put(x, 0, [...cut(read(x), 0, from.o), ...rest]), sep: y.sep }];
    }
    const out: Block[] = [];
    if (x.type !== "hr") out.push(clear(x, from, { ...from, c: END }));
    else if (y.type === "table" || isSource(y)) out.push(paragraph([])); // what comes next does not go into them
    if (y.type !== "hr") out.push(clear(y, { ...to, c: -1, o: 0 }, to));
    return [out[0] ?? paragraph([]), ...out.slice(1)];
  }
  const remove = (s: { from: Place; to: Place }) => change(s.from.b, s.to.b - s.from.b + 1, without(s), s.from, s);

  function insert(rs: Run[], s = selection(), typing = false) {
    if (!s) return;
    const [b, ...rest] = without(s);
    const all = read(b, s.from.c);
    const at = blocks[s.from.b]!.type === "hr" ? 0 : s.from.o;
    if (isSource(b)) rs = flat(rs);
    // What is chosen in one line gives its look to what is typed over it.
    const [x, old] = [blocks[s.from.b]!, s.from.b === s.to.b && s.from.c === s.to.c ? s.to.o : at];
    const text = old > at && x.type !== "hr" ? over(read(x, s.from.c), at, old, rs) : over(all, at, at, rs);
    const to = { ...s.from, o: at + size(rs) };
    change(s.from.b, s.to.b - s.from.b + 1, [put(b, s.from.c, text), ...rest], to, s, typing);
    return to;
  }
  /** A new paragraph after block `b`, with the caret in it. */
  function below(b: number, instead: Block[] = [blocks[b]!]) {
    const end = endOf(b);
    const from = { ...end, o: end.o - length(texts([blocks[b]!])) + length(texts(instead)) };
    change(b, 1, [...instead, paragraph([], blocks[b]!.sep)], { b: b + 1, c: 0, o: 0 }, { from, to: end });
  }
  function above(b: number) {
    change(b, 1, [paragraph([]), blocks[b]!], { b, c: 0, o: 0 }, [{ at: 0, del: 0, ins: 1, line: true }]);
  }
  /** A new paragraph after a picture or a line that is chosen, for what comes next. */
  function beside(s: Selected) {
    if (s.picture) enter({ ...s, from: s.to, empty: true, picture: false });
    else if (s.from.b === s.to.b && blocks[s.f.b]!.type === "hr") below(s.f.b);
    else return s;
    return only({ b: s.from.b + 1, c: 0, o: 0 });
  }
  function enter(s = selection()) {
    if (!s) return;
    if (beside(s) !== s) return;
    const now = blocks[s.from.b]!;
    const said = letters(read(now));
    if (isSource(now)) {
      if (now.type === "raw" && s.empty && s.f.o === said.length && isFormula(said)) return below(s.f.b);
      if (now.type === "raw" && s.empty && s.f.o === said.length && said.endsWith("\n")) return below(s.f.b, [put(now, 0, cut(read(now), 0, said.length - 1))]);
      // Enter once more after an empty last line is the way out.
      if (now.type === "code" && s.empty && s.f.o === said.length && said.endsWith("\n\n")) return below(s.f.b, [put(now, 0, cut(read(now), 0, said.length - 2))]);
      // The next line goes in as far as this one, or it would be something else.
      const indent = now.type === "raw" ? /[ \t]*(?=[^\n]*$)/.exec(said.slice(0, s.from.o))![0] : "";
      return insert([{ t: `\n${indent}` }], s);
    }
    if (now.type === "table") return down(s.from);
    if (s.empty && !said && (now.type === "li" || now.type === "quote")) return change(s.from.b, 1, [now.depth ? shifted(now, -1, blocks.slice(0, s.from.b)) : plain(now)], s.from);
    if (s.empty && now.type === "p" && /^```\w*$/.test(said)) return change(s.f.b, 1, [{ ...make({ type: "code", eol: file.eol }), pre: said + file.eol, sep: now.sep }], { ...s.f, o: 0 });
    // A formula on lines of its own ends with the $$ that ends it, or with an empty line. One goes on below it.
    if (s.empty && now.type === "p" && /^\$\$(\n|$)/.test(said) && !said.endsWith("\n") && !read(now)[0]!.e) return insert([{ t: "\n" }], s);
    if (s.empty && now.type === "p" && /^\|([^|]+\|)+$/.test(said)) {
      const head = said.split("|").slice(1, -1).map((t) => [{ t: t.trim() }]);
      return change(s.f.b, 1, [{ ...make({ type: "table", cells: [head, []], eol: file.eol }), sep: now.sep }], { b: s.f.b, c: head.length, o: 0 });
    }
    const [b, ...rest] = without(s);
    const rs = read(b);
    const { o } = s.from;
    const tail = cut(rs, o);
    const heading = b.type === "h";
    let after: Block;
    if (b.type === "li") after = { ...put(b, 0, tail), check: b.check === undefined ? undefined : false, pre: b.pre.replace(/\d+/, (d) => String(Number(d) + 1)).replace(/\[[xX]\]/, "[ ]") };
    else after = { ...make({ type: heading ? (o || !tail.length ? "p" : "h") : b.type, level: b.level, rs: tail, eol: file.eol }), sep: b.sep };
    const head = heading && !o && tail.length ? paragraph([]) : put(b, 0, cut(rs, 0, o));
    head.sep = b.type === "li" ? b.sep.replace(/\n[^]*/, "\n") : "";
    change(s.from.b, s.to.b - s.from.b + 1, [head, after, ...rest], { b: s.from.b + 1, c: 0, o: 0 }, s);
  }
  /** Backspace at the start of a block. */
  function join(i: number) {
    const [b, before] = [blocks[i]!, blocks[i - 1]];
    if (b.type !== "p" && cells(b).length === 1 && !(on.titled && !i)) return change(i, 1, [b.depth ? shifted(b, -1, blocks.slice(0, i)) : plain(b)], { b: i, c: 0, o: 0 });
    if (!before) return;
    if (before.type === "hr") return change(i - 1, 1, [], { b: i - 1, c: 0, o: 0 });
    if (isPicture(before)) return choose(i - 1, i);
    const end = endOf(i - 1);
    if (before.type === "table" || b.type === "table") return select(end);
    remove({ from: end, to: { b: i, c: 0, o: 0 } });
  }

  /** The picture in block `i`, from block `from` beside it, which goes if it is empty. */
  function choose(i: number, from: number) {
    if (!isEmpty(blocks[from]!)) return select({ b: i, c: 0, o: 1 });
    change(from, 1, [], { b: i - Number(from < i), c: 0, o: 1 });
  }
  /** Delete at the end of a block takes only the break, not also the first word of the next. */
  function joinNext(i: number) {
    const [b, next] = [blocks[i]!, blocks[i + 1]];
    if (!next || b.type === "table" || next.type === "table") return;
    if (isPicture(next)) return choose(i + 1, i);
    remove({ from: endOf(i), to: { b: i + 1, c: 0, o: 0 } });
  }
  /**
   * The arrow keys to, from and past a picture, where the browser has no way of its own. Before the first picture and after
   * the last a paragraph is made.
   */
  function step(key: string, s: Selected, extend: boolean) {
    const by = /left|up/.test(key) ? -1 : 1;
    const { b, c, o } = s.f;
    const [, , node, off] = points()!;
    if (!s.picture) {
      if (/up|down/.test(key) || !(s.empty || extend)) return false;
      const letter = letters(read(blocks[b]!, c))[by < 0 ? o - 1 : o];
      if (letter ? letter !== PICTURE && !holds(node.parentNode) : blocks[b]!.rows || !isPicture(blocks[b + by])) return false;
      const to = letter ? { b, c, o: o + by } : { b: b + by, c: 0, o: by < 0 ? 0 : 1 };
      select(extend ? s.a : to, to);
      return true;
    }
    if (extend && place(node, off)!.b !== b) return false;
    let i = b + by;
    while (blocks[i]?.type === "hr") i += by;
    const to = blocks[i] && (by < 0 ? endOf(i) : { b: i, c: 0, o: 0 });
    if (to) select(extend ? (by < 0 ? s.to : s.from) : to, to);
    else if (!extend) by < 0 ? above(b) : below(b);
    return true;
  }

  /** Each chosen piece of a block or a cell. */
  function within({ from, to }: Selected) {
    const out: { b: number; c: number; from: number; to: number }[] = [];
    for (let b = from.b; b <= to.b; b++)
      cells(blocks[b]!).forEach((_, c) => {
        const piece = { b, c, from: b === from.b && c === from.c ? from.o : 0, to: b === to.b && c === to.c ? to.o : END };
        if (order({ b, c, o: piece.to }, from) > 0 && order({ b, c, o: piece.from }, to) < 0 && !isSource(blocks[b]!)) out.push(piece);
      });
    return out;
  }
  /** Spaces between words count for nothing, unless they are all that is chosen. */
  function marked(some: ReturnType<typeof within>, k: Mark) {
    const all = some.flatMap((x) => cut(read(blocks[x.b]!, x.c), x.from, x.to));
    const words = all.filter((r) => r.t.trim());
    return (words.length ? words : all).every((r) => r[k]);
  }
  function mark(k: Mark, as: string | undefined = AS[k]) {
    const s = selection();
    if (!s || s.picture) return;
    if (s.empty) {
      const { t: _, e: __, ...near } = next ? { t: "", ...next } : (cut(read(blocks[s.f.b]!, s.f.c), s.f.o - 1, s.f.o)[0] ?? { t: "" });
      next = { ...near, [k]: near[k] ? undefined : as };
      return;
    }
    const some = blocks.slice(s.from.b, s.to.b + 1);
    const all = within(s);
    const link = k === "a" || k === "w";
    const already = !link && marked(all, k);
    for (const { b, c, from, to } of all) {
      const i = b - s.from.b;
      const rs = read(some[i]!, c);
      some[i] = put(some[i]!, c, [...cut(rs, 0, from), ...cut(rs, from, to).map((r) => ({ ...r, ...(link ? { a: undefined, w: undefined, [k]: as } : { [k]: already ? undefined : (r[k] ?? as) }) })), ...cut(rs, to)]);
    }
    change(s.from.b, some.length, some, s.from);
    select(s.a, s.f);
  }
  /** The chosen words lead to an address, or to the note with this name. Nothing: to nowhere. */
  function link(to: string, note = false) {
    root.focus({ preventScroll: true });
    hold();
    const s = selection();
    if (!s) return;
    const { from, to: end } = s;
    // A double click takes the space after the word too.
    const words = from.b === end.b && from.c === end.c ? letters(cut(read(blocks[from.b]!, from.c), from.o, end.o)) : "";
    if (words.trim()) select({ ...from, o: end.o - words.trimStart().length }, { ...end, o: from.o + words.trimEnd().length });
    const url = !note && (safe(to) || (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(to) ? `https://${to}` : ""));
    url ? mark("a", address(url)) : mark("w", to.replace(/[[\]|]/g, " ").trim() || undefined);
  }
  /** Where the [[ is that is being written, and what stands after it. */
  function naming(s: Selected) {
    const b = blocks[s.f.b]!;
    if (!s.empty || isSource(b)) return;
    const rs = cut(read(b, s.f.c), 0, s.f.o);
    const m = /\[\[([^[\]|\n]*)$/.exec(letters(rs));
    if (m && !cut(rs, m.index, s.f.o).some((r) => r.c || r.w || r.a || r.e)) return { from: m.index, words: m[1]! };
  }
  function name(to: string, title: string) {
    const s = selection();
    const now = s && naming(s);
    if (!now) return;
    const { b, c, o } = s.f;
    change(b, 1, [put(blocks[b]!, c, over(read(blocks[b]!, c), now.from, o, [{ t: title, w: to }]))], { b, c, o: now.from + title.length }, { from: { b, c, o: now.from }, to: s.f });
    next = {};
  }
  function add(what: "table" | "hr") {
    const s = selection();
    if (!s) return;
    const { b } = s.f;
    const { sep } = blocks[b]!;
    const made = make({ type: what, cells: [[[], []], []], eol: file.eol });
    if (what === "hr") change(b, 1, [made, paragraph([], sep)], { b: b + 1, c: 0, o: 0 });
    else change(b, 1, [{ ...made, sep }], { b, c: 0, o: 0 });
  }
  /** Something that became an item is as deep as it was. */
  const item = (made: Block, was: Block, above: Block[]) => (made.type === "li" ? placed(made, was.depth ?? 0, above) : made);
  /** The chosen blocks as another kind, or as paragraphs if they already are that. */
  function turn(to: Pick<Plan, "type" | "level" | "check">) {
    const s = selection();
    if (!s) return;
    const some = blocks.slice(s.from.b, s.to.b + 1);
    const is = (b: Block) => b.type === to.type && (b.type !== "h" || b.level === to.level) && (b.type !== "li" || (b.check === undefined) === (to.check === undefined));
    const text = (b: Block) => /^(p|h|li|quote)$/.test(b.type);
    const back = some.filter(text).every(is);
    const above = blocks.slice(0, s.from.b);
    const made = some.map((b) => {
      if (!text(b) || (is(b) && !back)) above.push(b);
      else above.push(back ? plain(b) : item({ ...make({ ...to, rs: read(b), eol: file.eol }), sep: b.sep }, b, above));
      return above.at(-1)!;
    });
    change(s.from.b, some.length, made, s.f);
    select(s.a, s.f);
  }
  function ask() {
    const s = selection();
    if (!s) return;
    const words = within(s).map(({ b, c, from, to }) => letters(cut(read(blocks[b]!, c), from, to))).join(" ").replace(/\s+/g, " ").trim();
    let i = s.to.b;
    // Neither a list nor another question and its answer is split.
    while ((blocks[i]!.type === "li" && blocks[i + 1]?.type === "li") || /^A: /.test(blocks[i + 1]?.text ?? "")) i++;
    const b = blocks[i]!;
    change(i, 1, [{ ...b, sep: "" }, paragraph([{ t: "Q: " }]), paragraph([{ t: `A: ${words}` }], b.sep)], { b: i + 1, c: 0, o: 3 }, { from: endOf(i), to: endOf(i) });
  }
  function tick(i: number) {
    const s = document.activeElement === root && caret();
    change(i, 1, [ticked(blocks[i]!, !blocks[i]!.check)], null);
    if (s) select(...s);
  }

  // Tables. Cells are counted through the whole table, so a place in it is a row and a column.
  function spot({ b, c }: Place) {
    const { rows } = blocks[b]!;
    let row = 0;
    while (c >= rows![row]!.cells.length) c -= rows![row++]!.cells.length;
    return { row, column: c, rows: rows! };
  }
  const cellAt = (b: number, row: number, column: number): Place => {
    const rows = blocks[b]!.rows!;
    const before = rows.slice(0, row).reduce((n, r) => n + r.cells.length, 0);
    return { b, c: before + Math.min(column, rows[row]!.cells.length - 1), o: 0 };
  };
  function table(what: "row" | "column", add: boolean) {
    const f = selection()?.f;
    if (!f || blocks[f.b]!.type !== "table") return;
    const { row, column, rows } = spot(f);
    const step = Number(add);
    const made = reshape(blocks[f.b]!, what, (what === "row" ? row : column) + step, add);
    if (!made) return;
    // Whole cells come or go: a row of them, or one in each row.
    const all = texts([blocks[f.b]!]);
    const wide = rows[0]!.cells.length;
    const first = what === "row" ? [(row + step) * wide] : rows.map((_, i) => i * wide + column + step);
    const many = what === "row" ? wide : 1;
    const how = first.map((n) => ({ at: length(all.slice(0, n)), del: add ? 0 : length(all.slice(n, n + many)), ins: add ? many : 0, line: true }));
    change(f.b, 1, [made], null, explains(how, all, texts([made])) ? how : undefined);
    const count = what === "row" ? rows.length - 2 : rows[0]!.cells.length - 2;
    const to = what === "row" ? cellAt(f.b, add ? row + 1 : Math.min(row, count), column) : cellAt(f.b, row, add ? column + step : Math.min(column, count));
    past.at(-1)!.after = [to, to];
    select(to);
  }
  function tab(by: 1 | -1) {
    const { b, c } = selection()!.f;
    const to = c + by;
    if (to >= cells(blocks[b]!).length) {
      table("row", true);
      select(cellAt(b, blocks[b]!.rows!.length - 1, 0));
    } else if (to >= 0) select({ b, c: to, o: 0 }, { b, c: to, o: size(read(blocks[b]!, to)) });
  }
  function down({ b, c }: Place) {
    const { row, column, rows } = spot({ b, c, o: 0 });
    if (row + 1 < rows.length) select(cellAt(b, row + 1, column));
    else if (blocks[b + 1]) select({ b: b + 1, c: 0, o: 0 });
    else below(b);
  }

  const BEGINNINGS: [RegExp, (m: RegExpExecArray) => Plan][] = [
    [/^(#{1,3}) $/, (m) => ({ type: "h", level: m[1]!.length })],
    [/^[-*+] $/, () => ({ type: "li" })],
    [/^1[.)] $/, () => ({ type: "li", ordered: true })],
    [/^\[ ?\] $/, () => ({ type: "li", check: false })],
    [/^> $/, () => ({ type: "quote" })],
  ];
  /** What was typed may mean something: "- " begins a list, and the last star of **bold** makes it so. */
  function meant(typed: string | null) {
    const s = selection();
    if (!s?.empty) return;
    const b = blocks[s.f.b]!;
    if (isSource(b)) return;
    const rs = read(b, s.f.c);
    const before = letters(cut(rs, 0, s.f.o));
    // As one is used to from writing the signs of a list.
    if (typed === " " && b.type === "li" && (b.ordered ? /^\d+[.)] $/ : /^[-*+] $/).test(before)) {
      lastTyped = 0;
      return change(s.f.b, 1, [put(b, 0, cut(rs, before.length))], { ...s.f, o: 0 }, { from: { ...s.f, o: 0 }, to: s.f });
    }
    const free = b.type === "p" || (on.titled && !s.f.b && b.type === "h");
    if (typed === " " && (free || (b.type === "li" && before[0] === "[")))
      for (const [begins, plan] of BEGINNINGS) {
        const m = begins.exec(before);
        if (!m) continue;
        lastTyped = 0;
        return change(s.f.b, 1, [item({ ...make({ ...plan(m), rs: cut(rs, before.length), eol: file.eol }), sep: b.sep }, b, blocks.slice(0, s.f.b))], { ...s.f, o: 0 }, { from: { ...s.f, o: 0 }, to: s.f });
      }
    // A [[note]], or [words](address).
    const to = typed === "]" ? /\[\[([^[\]|\n]+)(?:\|([^[\]|\n]+))?\]\]$/.exec(before) : typed === ")" ? /(?<!!)\[([^[\]\n]+)\]\(([^\s()]+)\)$/.exec(before) : null;
    if (to) {
      const begin = before.length - to[0].length;
      const url = typed === ")" && safe(to[2]!);
      if ((typed === ")" && !url) || cut(rs, begin, before.length).some((r) => r.c || r.w || r.a || r.e)) return;
      const link = url ? { t: to[1]!, a: address(url) } : runs(to[0], kind(b))[0]!;
      const { t } = link;
      lastTyped = 0;
      change(s.f.b, 1, [put(b, s.f.c, [...cut(rs, 0, begin), link, ...cut(rs, before.length)])], { ...s.f, o: begin + t.length }, { from: { ...s.f, o: begin }, to: s.f });
      next = {};
      return;
    }
    // Between the same marks on both sides.
    const m = /(?:^|[\s(])(\*\*|\*|`|~~|_)([^\s*`~_](?:[^*`~_]*[^\s*`~_])?)\1$/.exec(before);
    if (!m) return;
    const as = m[1]!;
    const k = { "**": "b", "*": "i", _: "i", "`": "c", "~~": "s" }[as]!;
    const end = before.length;
    const start = end - m[2]!.length - 2 * as.length;
    if (cut(rs, start, end).some((r) => r.c || r.w || r.a || r.t === as)) return; // signs in code or in a name are only signs
    lastTyped = 0;
    change(s.f.b, 1, [put(b, s.f.c, [...cut(rs, 0, start), ...cut(rs, start + as.length, end - as.length).map((r) => ({ ...r, [k]: as })), ...cut(rs, end)])], { ...s.f, o: end - 2 * as.length }, [start, end - as.length].map((o) => ({ at: offset([b], { ...s.f, b: 0, o }), del: as.length, ins: 0 })));
    next = {};
  }

  // ---------------------------------------------------------------- what the browser tells

  const listen = <K extends keyof HTMLElementEventMap>(name: K, run: (e: HTMLElementEventMap[K]) => void) =>
    root.addEventListener(name, (e) => {
      const at = e.target as HTMLElement;
      if (at === root || !guestOf(at)) return run(e);
      // What happens in something that stands in a line is its own, but for what it has no use for.
      const field = at.isContentEditable || at.matches("input, textarea, select");
      if (/^drag(over)$|^drop$/.test(name) && !field && !e.defaultPrevented) return run(e);
      if (name === "mouseup" && document.activeElement === root) return run(e);
      const { key, ctrlKey, metaKey, shiftKey } = e as KeyboardEvent;
      if (name !== "keydown" || field || e.defaultPrevented || !(ctrlKey || metaKey) || !/^[zy]$/i.test(key)) return;
      e.preventDefault();
      travel(key.toLowerCase() === "z" && !shiftKey);
    });

  listen("beforeinput", (e) => {
    const type = e.inputType;
    if (/Composition/.test(type) || composing) {
      if (word) touched = els[word.b]!;
      if (/^insert(Paragraph|LineBreak)$/.test(type)) e.preventDefault();
      return;
    }
    sync();
    if (!e.isTrusted && points()) saw(); // a script means the place where it has just put the caret
    // What the browser means to change, unless it has lost the caret.
    const range = type !== "insertReplacementText" && hold() ? undefined : e.getTargetRanges()[0];
    let s = selection();
    if (!s) return e.preventDefault();
    caretBefore = caret(s);
    const native = () => void (touched = els[s.f.b]!);
    if (type === "insertText") {
      const { anchorNode: n, anchorOffset } = getSelection()!;
      const parent = n!.parentNode!;
      // After a line break the browser may write in the line above.
      const easy = !s.picture && n!.nodeType === 3 && anchorOffset > 0 && n!.nodeValue![anchorOffset - 1] !== "\n" && (lines.has(parent) || /^[bis]$/.test(marks.get(parent)?.mark ?? ""));
      if (s.empty && easy && !next) return native();
      e.preventDefault();
      insert([{ t: e.data ?? e.dataTransfer?.getData("text/plain") ?? "" }], beside(s), true);
      return meant(e.data);
    }
    const from = range && place(range.startContainer, range.startOffset);
    const to = range && place(range.endContainer, range.endOffset);
    if (/^delete/.test(type) && !/Drag/.test(type)) {
      const back = /Backward/.test(type);
      const line = letters(read(blocks[s.f.b]!, s.f.c));
      if (s.empty && s.f.o === (back ? 0 : line.length)) {
        e.preventDefault();
        if (blocks[s.f.b]!.type === "table" && s.f.c) return;
        return back ? join(s.f.b) : joinNext(s.f.b);
      }
      /** This much, and nothing else. */
      const erase = (some: string) => {
        e.preventDefault();
        const o = s!.f.o - (back ? some.length : 0);
        remove({ from: { ...s!.f, o }, to: { ...s!.f, o: o + some.length } });
      };
      const letter = line[s.f.o - Number(back)]!;
      if (s.empty && /[\n\ufffc]/.test(letter)) return erase(letter);
      // With a letter before it in the same line. Otherwise the browser may leave the caret on the other side of a picture.
      const inOne = range && range.startContainer === range.endContainer && range.startContainer.nodeType === 3 && !marks.has(range.startContainer.parentNode!);
      if (s.empty && inOne && range.startOffset && range.startContainer.nodeValue![range.startOffset - 1] !== "\n") return native();
      e.preventDefault();
      if (!s.empty) return remove(s);
      if (from && to && order(from, to) && from.b === to.b && from.c === to.c) {
        // A word is not the picture beside it.
        const some = line.slice(from.o, to.o).split(PICTURE);
        return erase(some.at(back ? -1 : 0)!);
      }
      // The browser finds nothing to take away beside a letter that cannot be seen.
      const signs = [...new Intl.Segmenter().segment(back ? line.slice(0, s.f.o) : line.slice(s.f.o))];
      return erase(signs.at(back ? -1 : 0)!.segment);
    }
    e.preventDefault();
    if (type === "insertParagraph") enter();
    else if (type === "insertLineBreak") /^(table|code|raw|h)/m.test(`${blocks[s.from.b]!.type}\n${blocks[s.to.b]!.type}`) || s.picture ? enter() : insert([{ t: "\n" }], s);
    else if (type === "historyUndo") travel(true);
    else if (type === "historyRedo") travel(false);
    else if (type === "formatBold") mark("b");
    else if (type === "formatItalic") mark("i");
    else if (type === "insertReplacementText" && from && to) insert([{ t: e.dataTransfer?.getData("text/plain") ?? e.data ?? "" }], { a: from, f: to, from, to, empty: false });
    else if (/^insertFrom/.test(type) && e.dataTransfer) take(e.dataTransfer, s);
  });
  listen("input", (e) => {
    touched ??= els[selection()?.f.b ?? -1] ?? null; // some programs type without asking first
    sync();
    const { inputType, data } = e as InputEvent;
    // The browser may leave the caret where it was before the word got its place, and then forgets the word.
    if (composing && word && selection()?.f.b !== word.b) select({ ...word, o: word.o + (data ?? "").length });
    if (!composing && inputType === "insertText") meant(data);
  });
  listen("compositionstart", () => {
    sync();
    hold();
    let s = selection();
    if (s) s = beside(s);
    const last = past.at(-1);
    const { anchorNode, focusNode } = getSelection()!;
    // The browser replaces only letters in one place well. Beside a picture the new word would be lost.
    if (s && !s.empty && (anchorNode !== focusNode || anchorNode!.nodeType !== 3)) {
      remove(s);
      // What is left may be a picture, which is not written in.
      if (isPicture(blocks[s.from.b])) s.from.o ? beside(selection()!) : above(s.from.b);
    }
    composing = true;
    // What was taken away for it comes back with the same undo.
    composed = !!s && past.at(-1) !== last;
    if (composed) past.at(-1)!.typing = true;
    caretBefore = caret();
    word = caretBefore && selection()!.from;
  });
  listen("compositionend", (e) => {
    composing = false;
    touched = els[word?.b ?? selection()?.f.b ?? -1] ?? touched;
    // After the word, wherever the browser left the caret, unless a click ended it.
    if (word && held) {
      sync();
      select({ ...word, o: word.o + e.data.length });
    }
    // The last letters come after this in some browsers.
    setTimeout(() => {
      sync();
      if (!composing) on.onchange?.(); // others may have waited for this
    });
  });

  listen("keydown", (e) => {
    if (e.isComposing || e.defaultPrevented) return;
    const box = (e.target as Element).closest(".box");
    if (box && (e.key === " " || e.key === "Enter")) {
      e.preventDefault();
      const i = blockAt(box);
      tick(i);
      els[i]!.querySelector<HTMLElement>(".box")!.focus();
      return;
    }
    if (!root.isContentEditable) return;
    if (!points()) {
      // Chosen past the edge of the text, or nothing is.
      const { anchorNode, anchorOffset, focusNode } = getSelection()!;
      const from = anchorNode && place(anchorNode, anchorOffset);
      const end = from && root.compareDocumentPosition(focusNode!) & 2 ? { b: 0, c: 0, o: 0 } : endOf(blocks.length - 1);
      const [a, f] = from ? [from, end] : (seen ?? [end]);
      select(a, f);
    }
    saw();
    hold(); // where it cannot write, the browser does not even tell of a key
    const s = selection();
    if (!s) return;
    const b = blocks[s.f.b]!;
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    const act = (): boolean => {
      const did = (_: void) => true;
      if (ctrl && e.altKey) {
        if (/^[0-3]$/.test(key)) return did(turn(key === "0" ? { type: "p" } : { type: "h", level: Number(key) }));
        const to = ({ arrowdown: ["row", true], arrowup: ["row", false], arrowright: ["column", true], arrowleft: ["column", false] } as Record<string, ["row" | "column", boolean]>)[key];
        return !!to && b.type === "table" && did(table(...to));
      }
      if (ctrl && key === "z") return did(travel(!e.shiftKey));
      if (ctrl && key === "y") return did(travel(false));
      if (ctrl && /^[bie]$/.test(key)) return did(mark(key === "e" ? "c" : (key as Mark)));
      if (ctrl && key === "enter" && b.check !== undefined) return did(tick(s.f.b));
      if (key === "escape") {
        root.blur();
        return did(on.onleave?.());
      }
      // The browser may stop at another line, when the first begins with a break.
      if (ctrl && /^(home|end)$/.test(key)) {
        const to = key === "home" ? { b: 0, c: 0, o: 0 } : endOf(blocks.length - 1);
        return did(select(e.shiftKey ? s.a : to, to));
      }
      if (key === "tab" && b.type === "table") return did(tab(e.shiftKey ? -1 : 1));
      if (key === "tab" && blocks.slice(s.from.b, s.to.b + 1).some((x) => x.type === "li")) {
        // One step in from the item above, or the file would say something else.
        const above = blocks[s.from.b - 1];
        if (!e.shiftKey && b.type === "li" && !(above?.type === "li" && above.depth! >= b.depth!)) return true;
        const some: Block[] = [];
        for (const x of blocks.slice(s.from.b, s.to.b + 1)) some.push(x.type === "li" ? shifted(x, e.shiftKey ? -1 : 1, [...blocks.slice(0, s.from.b), ...some]) : x);
        change(s.from.b, some.length, some, s.f);
        return did(select(s.a, s.f));
      }
      // Below a table or some code that ends the note there is no line to go to, so one is made.
      const last = s.empty && s.f.b === blocks.length - 1;
      const lowest = b.type === "table" ? spot(s.f).row === b.rows!.length - 1 : isSource(b) && s.f.o === size(read(b));
      return key === "arrowdown" && last && lowest && !e.shiftKey && did(below(s.f.b));
    };
    if (/^(arrow|home|end|page)/.test(key)) next = cutAt = null;
    if (/^arrow/.test(key) && (!ctrl || s.picture) && !e.altKey && step(key, s, e.shiftKey)) return e.preventDefault();
    if (act()) return e.preventDefault();
    if (/^(arrow|home|end|page)/.test(key) || (ctrl && key === "a")) held = null;
  });

  listen("focus", () => {
    if (!adrift || !seen) return;
    select(...seen, false);
    held = null; // a press may move it
  });
  // The browser tells of a moved caret a little later, and by then a button may have written where it was before.
  listen("blur", () => points() && !composing && saw());
  listen("mousedown", (e) => {
    next = held = cutAt = null;
    const picture = (e.target as Element).closest(".picture");
    if (picture && root.isContentEditable && !e.button && !e.shiftKey) {
      // Alone it is chosen. Among words the caret is after it.
      e.preventDefault();
      root.focus({ preventScroll: true });
      const at = place(picture.parentNode!, [...picture.parentNode!.childNodes].indexOf(picture) + 1)!;
      return select(at, at, false);
    }
    if (!(e.target as Element).closest(".box")) return;
    e.preventDefault(); // the caret stays where it is
    tick(blockAt(e.target as Element));
  });
  // Beside a line only its break is chosen, and the next letter would join it with what comes below.
  listen("dblclick", () => {
    const s = getSelection()!;
    if (!/\S/.test(String(s)) && root.contains(s.anchorNode)) s.collapse(s.anchorNode, s.anchorOffset);
  });
  // A choice that ends in a picture has its end beside it, also for what comes without a key, such as dictation.
  listen("mouseup", () => void hold());
  const to = (el: Element) => {
    const link = el.closest("a");
    const m = link && marks.get(link);
    return m ? (m.mark === "w" ? linked(m.as) : link.href) || undefined : undefined;
  };
  const follows = (e: MouseEvent) => {
    const link = (e.target as Element).closest("a");
    if (!link || e.button === 2) return; // the right one is for a menu
    if (root.isContentEditable && !e.ctrlKey && !e.metaKey) return;
    e.preventDefault(); // never away from the app
    if (marks.get(link)!.mark === "w") on.onlink?.({ note: to(link)! });
    else if (link.href) on.onlink?.({ url: link.href });
  };
  listen("click", follows);
  listen("auxclick", follows);

  /** A table of the cells that are chosen in one. Over several rows it is as wide as the whole. */
  function chosenCells(s: Selected) {
    const [x, y] = [spot(s.from), spot(s.to)];
    const [left, right] = x.row === y.row ? [x.column, y.column] : [0, x.rows[0]!.cells.length - 1];
    const some = x.rows.slice(x.row, y.row + 1).map((_, i) =>
      Array.from({ length: right - left + 1 }, (_, j) => {
        const { c } = cellAt(s.from.b, x.row + i, left + j);
        return c < s.from.c || c > s.to.c ? [] : cut(read(blocks[s.from.b]!, c), c === s.from.c ? s.from.o : 0, c === s.to.c ? s.to.o : END);
      }),
    );
    return make({ type: "table", cells: some, eol: file.eol });
  }
  /**
   * Cells go into cells, from where the caret is. What there is no room for makes the table larger. A plugin fills only those
   * that are empty or wholly chosen: if there are others in the way, nothing is done.
   */
  function fillCells(s: Selected, [first, ...rest]: Block[]) {
    if (rest.length || !first?.rows) return false;
    const { from } = s;
    let b = writing ? without(s)[0] : blocks[from.b]!;
    const { row, column: at } = spot(from);
    const column = writing && spot(s.to).row > row ? 0 : at; // as it was given, see `chosenCells`
    const wide = first.rows[0]!.cells.length;
    while (b.rows!.length < row + first.rows.length) b = reshape(b, "row", b.rows!.length, true)!;
    while (b.rows![0]!.cells.length < column + wide) b = reshape(b, "column", b.rows![0]!.cells.length, true)!;
    const all = b.rows![0]!.cells.length;
    let c = 0;
    for (const i of cells(first).keys()) {
      c = (row + Math.floor(i / wide)) * all + column + (i % wide);
      const some = read(first, i);
      if (writing && size(read(b, c))) {
        if (size(some)) return false;
      } else b = put(b, c, some);
    }
    change(from.b, 1, [b], { b: from.b, c, o: size(read(b, c)) });
    return true;
  }
  /** What is chosen, as blocks of its own. */
  function chosenBlocks(s: Selected) {
    const one = s.from.b === s.to.b && s.from.c === s.to.c;
    const some = blocks.slice(s.from.b, s.to.b + 1).map((b, i, all) => (b.rows || b.type === "hr" ? b : put(b, 0, cut(read(b), i ? 0 : s.from.o, i === all.length - 1 ? s.to.o : END))));
    return one ? [paragraph(cut(read(blocks[s.from.b]!, s.from.c), s.from.o, s.to.o))] : s.from.b === s.to.b ? [chosenCells(s)] : some;
  }
  /** For a plugin. In code the letters are what they are, and mean nothing else. */
  const wordsOf = (s: Selected) => (s.from.b === s.to.b && isSource(blocks[s.from.b]!) ? letters(cut(read(blocks[s.from.b]!), s.from.o, s.to.o)) : markdown(chosenBlocks(s)));
  const markdown = (some: Block[]) => stringify({ front: "", blocks: some, end: "", eol: file.eol });
  function copy(e: ClipboardEvent) {
    sync();
    hold();
    const s = selection();
    if (!s || s.empty) return;
    e.preventDefault();
    const mine = chosenBlocks(s);
    const data = e.clipboardData!;
    data.setData("text/plain", mine.map((b) => {
      const said = cells(b).map((_, c) => flat(read(b, c))[0]!.t);
      return b.rows ? b.rows.map((r) => said.splice(0, r.cells.length).join("\t")).join("\n") : said.join();
    }).join("\n"));
    const page = el("div", {}, getSelection()!.getRangeAt(0).cloneContents());
    for (const e of page.querySelectorAll(".inline, .covered")) e.replaceWith(...(e.className === "covered" ? e.childNodes : []));
    data.setData("text/html", page.innerHTML.replaceAll(HOLD, ""));
    data.setData("text/x-minna", markdown(mine));
    if (e.type !== "cut" || !root.isContentEditable) return;
    remove(s);
    cutAt = s.from;
  }
  listen("copy", copy);
  listen("cut", copy);
  listen("dragstart", (e) => e.preventDefault());
  listen("dragover", (e) => root.isContentEditable && e.dataTransfer?.types.some((t) => /^(Files|text\/)/.test(t)) && e.preventDefault());
  listen("drop", (e) => {
    if (!root.isContentEditable || !e.dataTransfer) return; // what lies around it may want it
    e.preventDefault();
    sync();
    const at = document.caretPositionFromPoint(e.clientX, e.clientY);
    const to = at && place(at.offsetNode, at.offset);
    root.focus({ preventScroll: true });
    select(to ?? selection()?.to ?? endOf(blocks.length - 1)); // never instead of what is chosen
    take(e.dataTransfer);
  });
  listen("paste", (e) => {
    e.preventDefault();
    sync();
    hold();
    take(e.clipboardData!);
  });

  /** Pictures go where they were pasted, also when somebody writes on, or has left, before they are saved. */
  async function show(files: File[], s: Selected) {
    const chosen = JSON.stringify(caret(s));
    const at = { ...(s.picture ? s.to : s.from) };
    kept.add(at);
    for (const file of files) {
      const e = await on.onpicture!(file);
      while (composing && root.isConnected) await new Promise((go) => setTimeout(go, 50));
      if (!e) continue;
      sync();
      const now = selection();
      // What was chosen gives way, if nothing else has happened.
      const same = now && JSON.stringify(caret(now)) === chosen;
      const mine = now && !same ? ([{ ...(now.picture ? now.f : now.a) }, { ...now.f }] as const) : [];
      mine.forEach((p) => kept.add(p));
      const after = [...kept].filter((p) => !order(p, at));
      const to = insert([{ t: PICTURE, e }], beside(same ? now : only({ ...at })))!;
      for (const p of after) Object.assign(p, to);
      if (mine[0]) select(mine[0], mine[1]);
      mine.forEach((p) => kept.delete(p));
    }
    kept.delete(at);
  }
  function bring(pictures: File[], s: Selected) {
    const all: Promise<unknown> = Promise.all([arriving, show(pictures, s)]).then(() => {
      if (arriving === all) arriving = undefined;
    });
    arriving = all;
  }
  /** Text and pictures from the clipboard, or that were dropped here. `links`: an address makes a link of the chosen words. */
  function take(data: DataTransfer, s = selection(), links = true) {
    if (!s) return;
    const text = data.getData("text/plain").replace(/\r\n?/g, "\n");
    const pictures = [...data.files].filter((f) => f.type.startsWith("image/"));
    if (pictures.length && !text.trim() && on.onpicture) return bring(pictures, s);
    const now = blocks[s.from.b]!;
    const own = data.getData("text/x-minna");
    const html = data.getData("text/html");
    const parts = () => (own ? parse(own).blocks : html ? fromHtml(html, text) : foreign(text)).filter((b) => !isEmpty(b) || b.rows);
    if (now.type === "table" && s.from.b === s.to.b && fillCells(s, parts())) return;
    if (now.type === "table" && own) {
      const some = parts();
      checked(some, file.eol);
      if (writing && some.some((b) => b.rows)) {
        const [b, ...rest] = without(s);
        const last = some.at(-1)!;
        const c = Math.max(0, cells(last).length - 1);
        return change(s.from.b, s.to.b - s.from.b + 1, [b, ...some, ...rest], { b: s.from.b + some.length, c, o: size(read(last, c)) }, s);
      }
      const rs = some.flatMap((b, i) => [...(i ? [{ t: " " }] : []), ...cells(b).flatMap((_, c) => read(b, c))]);
      return void insert(letters(rs).trim() ? rs : [{ t: text.replace(/\s*\n\s*/g, " ") }], s); // signs alone, such as "*", are only signs here
    }
    if (now.type === "table" || isSource(now)) return text ? insert([{ t: now.type === "table" ? text.replace(/\s*\n\s*/g, " ") : text }], s) : undefined;
    const url = safe(text.trim());
    if (links && url && !s.empty && !/\s/.test(text.trim())) return mark("a", address(url)); // the chosen words become a link
    const some = parts().filter((b) => !isEmpty(b));
    const back = cutAt;
    s = back && s.picture && back.b === s.from.b ? only(back) : beside(s);
    if (!some.length) return text ? void insert([{ t: text }], s) : undefined;
    checked(some, file.eol);

    const [b, ...rest] = without(s);
    const rs = read(b);
    const [head, tail] = [cut(rs, 0, s.from.o), cut(rs, s.from.o)];
    // A break or a space at the edge of what was copied keeps its words apart from those here.
    const t = html ? " " : "\n";
    const edge = (space: string, near = t) => (own || near === t || !space || space.includes("\n") === !!html ? [] : [{ t }]);
    const [first, end] = [edge(/^\s*/.exec(text)![0], letters(head).at(-1)), edge(/\s*$/.exec(text)![0], letters(tail)[0])];
    if (some.length === 1 && some[0]!.type === "p") return void insert([...first, ...read(some[0]!), ...end], s);
    if (size(head)) {
      if (some[0]!.type === "p") some[0] = put(b, 0, [...head, ...first, ...read(some[0]!)]);
      else some.unshift(put(b, 0, head));
    }
    const last = some.at(-1)!;
    const c = Math.max(0, cells(last).length - 1);
    const at = { b: s.from.b + some.length - 1, c, o: size(read(last, c)) };
    if (last.type === "p") some[some.length - 1] = put(last, 0, [...read(last), ...end, ...tail]);
    else if (size(tail)) some.push(paragraph(tail));
    some[some.length - 1] = { ...some.at(-1)!, sep: b.sep };
    change(s.from.b, s.to.b - s.from.b + 1, [...some, ...rest], at, s);
  }
  /** Plain text may be Markdown, but a sign that would only hide itself, as in C:\_old, is meant to be seen. */
  function foreign(text: string) {
    if (!text.includes("`")) text = text.replace(/\\(?=[!-/:-@[-`{-~])|&(?=(amp|lt|gt|quot|nbsp|#32|#9);)/g, "\\$&");
    const { front, blocks } = parse(text.replace(/\n/g, file.eol));
    return front.trim() ? [paragraph([{ t: front.trim().replace(/\r/g, "") }]), ...blocks] : blocks;
  }

  // ---------------------------------------------------------------- what others do

  function outside(text: string, step = false) {
    sync();
    step &&= root.isContentEditable;
    const [all, before] = [[...blocks], caret()];
    let [top, end] = [Infinity, 0];
    const theirs = parse(text);
    checked(theirs.blocks, theirs.eol);
    const now = theirs.blocks.filter((b) => !isEmpty(b));
    // An empty paragraph is only here, so nobody else has changed it.
    const own = blocks.flatMap((b, i) => (isEmpty(b) ? [] : [i]));
    const s = document.activeElement === root || points() ? selection() : null;
    let moved = false;
    const [old, others] = [own.map((i) => source(blocks[i]!)), now.map(source)];
    if (spots.size) {
      const doubt = new Set(doubtful(old, others).map((n) => own[n]));
      for (const ref of spots) {
        const at = ref.deref();
        if (at && (doubt.has(at.from.b) || doubt.has(at.to.b))) at.gone = true;
      }
    }
    for (const h of differences(old, others).reverse()) {
      const some = now.slice(h.at, h.at + h.put.length);
      const from = own.length ? (own[h.from] ?? blocks.length) : 0;
      const to = own.length ? (h.to > h.from ? own[h.to - 1]! + 1 : from) : blocks.length;
      if (blocks.length - (to - from) + some.length === 0) some.push(paragraph([]));
      const was = blocks.slice(from, to);
      swap(from, to - from, some);
      moved = true;
      [top, end] = [from, Math.max(end, to)]; // they come from the last to the first
      if (s) [s.a, s.f] = [s.a, s.f].map((p) => carrier(from, was, some)(p).at) as [Place, Place];
      if (!step) rebase(past, true, from, to, was, some);
      rebase(future, false, from, to, was, some);
    }
    let i = 0;
    blocks.forEach((b, k) => {
      if (isEmpty(b)) return;
      const { sep } = now[i++]!;
      if (!blocks[k + 1] || !isEmpty(blocks[k + 1]!)) b.sep = sep;
    });
    Object.assign(file, { front: theirs.front, end: theirs.end, eol: theirs.eol });
    if (s && moved) stay(s.a, s.f);
    if (!step || !moved) return;
    const [redo, typed] = [future, lastTyped];
    record({ i: top, old: all.slice(top, end), put: blocks.slice(top, blocks.length - all.length + end), before, after: caret(), typing: false, places: new WeakMap() });
    [future, lastTyped] = [redo, typed]; // it is no doing of the person's
  }
  /**
   * Steps are numbered as the text was when they were made. So the way back goes from the newest, and each step in front of
   * the change moves it. A step that touched the same blocks can no longer be undone, nor any before it.
   */
  function rebase(steps: Step[], back: boolean, from: number, to: number, was: Block[], some: Block[]) {
    for (let k = steps.length - 1; k >= 0; k--) {
      const step = steps[k]!;
      const [near, far] = back ? [step.put, step.old] : [step.old, step.put];
      const move = carrier(from, was, some);
      const follow = (c: Caret): Caret => c && [move(c[0]).at, move(c[1]).at];
      const here = follow(back ? step.after : step.before);
      if (to <= step.i) step.i += some.length - (to - from);
      else if (from >= step.i + near.length) [from, to] = [from + far.length - near.length, to + far.length - near.length];
      else return void steps.splice(0, k + 1);
      [step.before, step.after] = back ? [follow(step.before), here] : [here, follow(step.after)];
    }
  }
  /** A block that could not be written back exactly is shown as its source instead of being guessed at. */
  function checked(some: Block[], eol: string) {
    for (const b of some) {
      if (b.rows || cells(b).every((c) => inline(runs(c.text, kind(b), eol, farIn(b)), kind(b), eol, farIn(b)) === c.text)) continue;
      b.type = "raw";
    }
  }

  /**
   * Tables and code that a choice of more than them covers from beginning to end go as a whole, and then the place where they were
   * is what is left. If it covers only a part of one there is no telling what was meant.
   */
  function cleared(s: Selected): Selected {
    const { from, to } = s;
    const [x, y] = [blocks[from.b]!, blocks[to.b]!];
    const own = (b: Block) => !!b.rows || isSource(b);
    if (from.b === to.b || !(own(x) || own(y))) return s;
    if ((own(x) && (from.c || from.o)) || (own(y) && order(to, endOf(to.b)))) throw new Error("put: what is chosen begins or ends inside a table or code, so nothing was written");
    const all = (b: Block) => own(b) || b.type === "hr";
    const at = { b: from.b, c: 0, o: all(x) ? 0 : from.o };
    const rest = !all(x) ? { ...put(x, 0, cut(read(x), 0, from.o)), sep: y.sep } : all(y) ? paragraph([], y.sep) : put(y, 0, cut(read(y), to.o));
    change(from.b, to.b - from.b + 1, [rest], at, s);
    return only(at);
  }
  /** The letters before a place, in its paragraph. */
  const ahead = ({ b, c, o }: Place) => letters(cut(read(blocks[b]!, c), 0, o));
  /** What was chosen is not there any more, or is something else. */
  const lost = ({ from, to, empty, words, gone }: Spot) => !!gone || (!empty && (order(from, to) >= 0 || wordsOf({ a: from, f: to, from, to, empty }) !== words));
  /** Writes at a place, or instead of the words there, as one step to undo. */
  function write(at: Spot, text: string, inside = false, group?: object) {
    if (!root.isConnected || !(inside || root.isContentEditable)) throw new Error("put: the note is not open for writing any more, so nothing was written");
    sync();
    const [from, to] = [{ ...at.from }, { ...at.to }];
    let s: Selected = at.empty ? only(from) : { a: from, f: to, from, to, empty: false };
    if (lost(at)) throw new Error("put: the words it was to write at are gone or changed, so nothing was written");
    if (!text && at.empty) return;
    const own = caret() ?? seen;
    const [x, y] = [...(own ?? [])].sort(order);
    const here = !own || (order(x!, from) >= 0 && order(y!, to) <= 0);
    const mine = here ? [] : own.map((p) => ({ ...p }));
    const [last, was, look] = [past.at(-1), [...blocks], next];
    const { b, i, s: struck } = cut(read(blocks[from.b]!, from.c), from.o - 1, from.o)[0] ?? {};
    at.next = (here ? next : null) ?? at.next ?? { b, i, s: struck }; // what is written after it looks like what is before it
    next = at.empty ? at.next : inside ? null : {}; // what is chosen has told its marks, so that they can be written again, or not
    cutAt = null;
    mine.forEach((p) => kept.add(p));
    const now: NonNullable<typeof writing> = (writing = { group });
    try {
      s = cleared(s);
      if (!text) s.empty || remove(s);
      else {
        const data = new DataTransfer();
        data.setData("text/plain", text);
        const end = parse(text).blocks.at(-1)!;
        const fence = end.post ? "" : (/^[ \t]*(`{3,}|~{3,})(?=[^`]*$)/m.exec(end.type === "code" ? end.pre : end.text)?.[0] ?? ""); // left open, it would take in all that comes after it
        data.setData("text/x-minna", `\n${text}${fence && `\n${fence}`}`.replace(/\r?\n/g, file.eol)); // after an empty line nothing is front matter
        take(data, s, false);
      }
    } finally {
      writing = null;
      mine.forEach((p) => kept.delete(p));
      next = here ? at.next : look;
    }
    const steps = past.length - past.lastIndexOf(last!) - 1;
    const end = now.to;
    if (!steps || !end) return;
    let [front, back] = [0, 0];
    while (was[front] && was[front] === blocks[front]) front++;
    while (back < Math.min(was.length, blocks.length) - front && was.at(-1 - back) === blocks.at(-1 - back)) back++;
    const [a, f] = (mine.length ? mine : [end, end]) as [Place, Place];
    const [old, some] = [was.slice(front, was.length - back), blocks.slice(front, blocks.length - back)];
    const how = instead(front, old, some, from, to);
    const places = keepSpots(front, old, some, how);
    const before = { ...stands(at, front), over: true };
    Object.assign(at, { from: { ...end }, to: { ...end }, empty: true, words: "", gone: false });
    places.set(at, [before, stands(at, front)]);
    past.splice(-steps, steps);
    const step: Step = { i: front, old, put: some, before: own, after: [{ ...a }, { ...f }], typing: false, how, places, group };
    const above_ = past.at(-1);
    if (group && above_?.group === group && above_.i === front && above_.put.length === old.length && old.every((b, k) => b === above_.put[k])) merge(above_, step);
    else past.push(step);
    trim();
    if (own || root.isContentEditable) stay(a, f);
    if (here && document.activeElement === root) reveal();
    on.onchange?.();
  }
  /** A place as others count: which of `lines`, and how far into it. A rule is no line, so it is where the next one begins. */
  function where({ b, c, o }: Place): Where {
    const count = (some: Block[]) => some.reduce((n, x) => n + cells(x).length, 0);
    const line = count(blocks.slice(0, b)) + c;
    return line < count(blocks) ? { line, at: Math.min(o, size(read(blocks[b]!, c))) } : { line: Math.max(0, line - 1), at: 0 };
  }
  function placeOf({ line, at }: Where): Place {
    let [b, c] = [0, line];
    while (b < blocks.length && c >= cells(blocks[b]!).length) c -= cells(blocks[b++]!).length;
    if (!(line >= 0) || line % 1 || !blocks[b] || typeof at !== "number" || isNaN(at)) throw new TypeError(`at: there is no place { line: ${line}, at: ${at} }. Count in \`lines\`, as it is now`);
    return { b, c, o: Math.max(0, Math.min(Math.trunc(at), size(read(blocks[b]!, c)))) };
  }
  /** Where it is in the window. */
  function boxOf({ from, to }: Spot) {
    const range = new Range();
    range.setStart(...point(from));
    range.setEnd(...point(to));
    let { x, y, width, height } = range.getBoundingClientRect();
    if (!height) {
      // An empty line has no letters to measure.
      const line = linesOf(els[from.b]!)[from.c] ?? els[from.b]!;
      const [at, css] = [line.getBoundingClientRect(), getComputedStyle(line)];
      [x, y, width, height] = [at.x + parseFloat(css.paddingLeft), at.y + parseFloat(css.paddingTop), 0, parseFloat(css.lineHeight) || at.height];
    }
    return { x, y, width, height };
  }
  /** What stands between two places, for somebody who writes there, now or later. */
  function told(from: Place, to: Place): Said {
    // Never inside a sign, such as a flag, wherever a script has put the caret.
    const sign = (p: Place, early: boolean) => ({ ...p, o: wholeSign(letters(read(blocks[p.b]!, p.c)), p.o, early) });
    const none = !order(from, to);
    [from, to] = [sign(from, !none), sign(to, false)];
    const empty = !order(from, to);
    const at: Spot = { from: { ...from }, to: { ...to }, empty, words: empty ? "" : wordsOf({ a: from, f: to, from, to, empty }) };
    spots.add(new WeakRef(at));
    return {
      before: ahead(from),
      chosen: at.words,
      get from() { return lost(at) ? null : where(at.from); },
      get to() { return lost(at) ? null : where(at.to); },
      get box() { return lost(at) || !root.isConnected ? null : boxOf(at); },
      at: (from, to = from) => told(...([placeOf(from), placeOf(to)].sort(order) as [Place, Place])),
      put: (text, inside, group) => soon(() => write(at, text, inside, group)),
      go: () => soon(() => {
        if (!root.isConnected || !root.isContentEditable) throw new Error("go: the note is not open for writing any more");
        sync();
        if (lost(at)) throw new Error("go: the words that were there are gone or changed");
        next = cutAt = null;
        focus([at.from, at.to]);
      }),
    };
  }
  /** What waits for a word that is being composed, in order. */
  let queue: Promise<unknown> | undefined;
  function soon(run: () => void): void | Promise<void> {
    if (!composing && !queue) return run();
    const before = queue;
    const wait = async () => {
      await before?.catch(() => {});
      while (composing && root.isConnected) await new Promise((go) => setTimeout(go, 50));
    };
    const mine = wait().then(() => {
      if (queue === mine) queue = undefined;
      run();
    });
    queue = mine;
    return mine;
  }
  function focus(at?: Caret, follow = true) {
    root.focus({ preventScroll: true });
    const end = endOf(blocks.length - 1);
    const [a, f] = at ?? [end, end];
    select(a, f, follow);
  }

  function edit(yes: boolean) {
    if (!yes) sync();
    root.contentEditable = yes ? "true" : "inherit"; // "false" would still look like a field to those who ask
    root.spellcheck = yes;
    for (const [name, value] of [["role", "textbox"], ["aria-multiline", "true"], ["aria-label", "Text"]] as const) yes ? root.setAttribute(name, value) : root.removeAttribute(name);
  }

  document.addEventListener("selectionchange", function look() {
    if (!root.isConnected) return document.removeEventListener("selectionchange", look);
    if (points() && !composing) saw();
  });
  root.classList.add("ed");
  root.replaceChildren();
  checked(blocks, file.eol);
  if (on.titled) blocks[0] = titled(blocks[0]!);
  // A title alone has an empty line below it, or what comes next would be written in the title.
  if (on.below || (blocks.length === 1 && blocks[0]!.type === "h" && !on.titled)) blocks.push(paragraph([]));
  els.push(...blocks.map(draw));
  root.append(together());
  number(0, els.length);
  edit(true);

  /** Everything at once, which is much faster than one by one. */
  function together() {
    const page = document.createDocumentFragment();
    let list: HTMLElement | undefined;
    els.forEach((e, i) => {
      const b = blocks[i]!;
      if (b.type !== "li") list = undefined;
      else if (!list || (!b.depth && b.ordered !== (list.tagName === "OL"))) {
        list = el(b.ordered ? "ol" : "ul");
        lists.add(list);
        page.append(list);
      }
      (list ?? page).append(e);
    });
    return page;
  }

  return {
    text: () => (sync(), stringify(file)),
    outside,
    composing: () => composing,
    arriving: () => arriving,
    undo: () => travel(true),
    redo: () => travel(false),
    edit,
    focus,
    top() {
      const at = { b: Number(blocks[0]!.type === "h" && blocks.length > 1), c: 0, o: 0 };
      return [at, at];
    },
    type: (keys) =>
      keys.split("\n").forEach((t, i) => {
        if (i) enter();
        if (t) insert([{ t }], selection(), true);
      }),
    caret: () => caret() ?? seen,
    about() {
      const s = root.isContentEditable ? selection() : null;
      if (!s) return null;
      const { type, level, check } = blocks[s.f.b]!;
      const all = within(s);
      const before = s.empty && !isSource(blocks[s.f.b]!) ? ahead(s.f) : undefined;
      return { type, level, check, before, blank: type === "p" && s.empty && !letters(read(blocks[s.f.b]!)), name: naming(s)?.words, empty: s.empty || !!s.picture, marks: MARKS.filter((k) => all.length && marked(all, k)) };
    },
    mark: (k) => mark(k),
    link,
    name,
    add,
    pictures(files) {
      root.focus({ preventScroll: true });
      const s = selection();
      if (s) bring(files, s);
    },
    turn,
    ask,
    table,
    shown(paragraph, at = -1) {
      const own = blocks.filter((b) => !isEmpty(b));
      const some = parse(paragraph).blocks.map(source); // a question and its answer are two
      const i = [at, ...own.keys()].find((i) => some.every((s, k) => own[i + k] && source(own[i + k]!) === s));
      return i === undefined ? i : els[blocks.indexOf(own[i + some.length - 1]!)];
    },
    to,
    find(place) {
      const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim(); // some signs cannot stand in a link
      const words = plain(place.split("#").pop()!);
      const name = /^\^\S+$/.test(place) && ` ${place}`;
      const b = blocks.findIndex((x) => (name ? x.type !== "table" && letters(read(x)).endsWith(name) : x.type === "h" && !!words && plain(letters(read(x))) === words));
      if (b < 0) return false;
      if (root.isContentEditable) focus([{ b, c: 0, o: 0 }, { b, c: 0, o: 0 }], false);
      follow(els[b]!.getBoundingClientRect(), true);
      return true;
    },
    lines: () =>
      blocks.flatMap((block, b) =>
        cells(block).map((_, c) => ({
          at: els[b]!,
          block,
          type: kind(block),
          get text() {
            return letters(read(block, c));
          },
          range(from: number, to: number) {
            const range = new Range();
            range.setStart(...point({ b, c, o: from }));
            range.setEnd(...point({ b, c, o: to }));
            return range;
          },
          beside: (some: Aside[]) => showBeside(linesOf(els[b]!)[c]!, c, b, some),
          free: (from: number, to: number) => free(read(block, c), from, to),
          inside: (some: Inside[]) => showInside(linesOf(els[b]!)[c]!, c, b, some),
        })),
      ),
    blocks: () =>
      blocks.flatMap((b, i) => {
        const type = b.type === "p" && isPicture(b) ? "embed" : b.type;
        if (type === "p" || type === "h" || type === "li" || type === "hr") return [];
        const name = type === "embed" ? read(b)[0]!.e! : type === "code" ? b.pre.replace(/^\s*[`~]+\s*/, "").split(/\s/)[0]! : "";
        return [{ at: els[i]!, type, name, text: type === "code" ? letters(read(b)) : source(b) }];
      }),
    here() {
      const now = document.activeElement === root && root.isContentEditable && points();
      return now ? els[place(now[2], now[3])?.b ?? -1] : undefined;
    },
    chosen() {
      const s = selection();
      if (!s || s.empty) return [];
      const { from, to } = s;
      return els.slice(from.b, to.b + 1).filter((_, i, { length }) => (i || (!from.c && !from.o)) && (i < length - 1 || !order(to, endOf(to.b))));
    },
    into(at) {
      const b = els.indexOf(at);
      if (b >= 0) focus([{ b, c: 0, o: 0 }, { b, c: 0, o: 0 }]);
    },
    said(instead = 0) {
      const s = document.activeElement === root ? selection() : null;
      const end = endOf(blocks.length - 1);
      let [from, to] = (s ? [s.from, s.to] : [...(seen ?? [end, end])].sort(order)) as [Place, Place];
      if (instead) from = { ...to, o: Math.max(0, to.o - instead) };
      return told(from, to);
    },
  };
}
