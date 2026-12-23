import {
  address, cells, cut, DEEPEST, differences, END, follow, fromHtml, inline, isEmpty, kind, letters, make, MARKS, parse, PICTURE, reshape, runs, safe, source, stringify, textOf, withText,
  type Block, type Mark, type Plan, type Run, type Type,
} from "./md.ts";

/**
 * The editor: one `contenteditable` page over a list of blocks. The blocks decide what the text is, and the page shows
 * them. The browser does only plain typing, simple deletion and composition inside one line. Of that the letters are
 * compared with those in the block, never the HTML. Everything else is stopped in `beforeinput`. Undo is a list of changes.
 */
export interface Options {
  /** A short first line is the title. For a note that is being begun. */
  titled?: boolean;
  /** The person changed the text. */
  onchange?(): void;
  /** Escape: the way out for those who use the keyboard. */
  onleave?(): void;
  onlink?(to: { note: string } | { url: string }): void;
  /** The id of the note a [[link]] leads to. */
  find?(link: string): string | undefined;
  /** Shows the picture that is written so, if there is one. */
  picture?(written: string, img: HTMLImageElement): void;
  /** Keeps a pasted or dropped picture, and gives how it is written. */
  onpicture?(picture: File): Promise<string | undefined>;
}
/** What is selected, for a bar with tools. */
export interface About { type: Type; level?: number; check?: boolean; empty: boolean; marks: Mark[] }
export interface Editor {
  text(): string;
  /** The text is another one now. The caret stays with its words, and what the person did can still be undone. */
  outside(text: string): void;
  /** In the middle of a composed word, when nobody else may change the text. */
  composing(): boolean;
  undo(): void;
  redo(): void;
  /** Off: the same page, only to read. Boxes can still be ticked. */
  edit(on: boolean): void;
  focusEnd(): void;
  about(): About | null;
  mark(kind: Mark): void;
  turn(to: Pick<Plan, "type" | "level" | "check">): void;
  table(what: "row" | "column", add: boolean): void;
  /** The element that shows this paragraph now. `at` tells which, if there are more like it. */
  shown(paragraph: string, at?: number): HTMLElement | undefined;
}

/** A place in the text: block, cell, letter. */
interface Place { b: number; c: number; o: number }
interface Selected { a: Place; f: Place; from: Place; to: Place; empty: boolean }
type Caret = [anchor: Place, focus: Place] | null;
interface Step { i: number; old: Block[]; put: Block[]; before: Caret; after: Caret; typing: boolean }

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
const size = (rs: Run[]) => letters(rs).length;
/** As source: for code, where a picture is what is written. */
const flat = (rs: Run[]): Run[] => [{ t: rs.map((r) => (r.t === PICTURE && r.e) || r.t).join("") }];
const isSource = (b: Block) => b.type === "code" || b.type === "raw";
const order = (x: Place, y: Place) => x.b - y.b || x.c - y.c || x.o - y.o;
const shifted = (b: Block, by: number): Block => {
  const depth = Math.max(0, Math.min(DEEPEST, b.depth! + by));
  return { ...b, depth, pre: "  ".repeat(depth) + b.pre.trimStart() };
};
const ticked = (b: Block, check: boolean): Block => ({ ...b, check, pre: b.pre.replace(/\[[ xX]\]/, check ? "[x]" : "[ ]") });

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
  /** This composition has made a step to undo. */
  let composed = false;
  /** Begins with a letter that is not in the text, to hold a caret between a line break and a picture. */
  let holder: Text | null = null;
  /** The block the browser is typing in, and the caret before it did. */
  let touched: HTMLElement | null = null;
  let caretBefore: Caret = null;

  // What an element stands for.
  const lines = new WeakSet<Node>(); // elements that hold the text of a block or a cell
  const pictures = new WeakMap<Node, Run>();
  const marks = new WeakMap<Node, { mark: Mark | "e"; as: string }>();
  const lists = new WeakSet<Node>();

  const read = (b: Block, c = 0) => textOf(b, c, file.eol);
  const put = (b: Block, c: number, rs: Run[]) => withText(b, c, rs, file.eol);
  const paragraph = (rs: Run[], sep = ""): Block => ({ ...make({ type: "p", rs, eol: file.eol }), sep });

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
        const id = on.find?.(as);
        e.setAttribute("href", "#");
        if (id) e.dataset.note = id;
        else e.className = "nowhere";
      }
      const url = mark === "a" ? safe(/^\((\S*?)(\s.*)?\)$/.exec(as)?.[1] ?? "") : "";
      if (url) Object.assign(e, { href: url, title: url });
      marks.set(e, { mark, as });
      n = e;
    }
    return n;
  }
  function fill<E extends HTMLElement>(line: E, rs: Run[]): E {
    line.replaceChildren(...rs.map(drawRun));
    if (rs.length === 1 && rs[0]!.t === PICTURE) (line.firstChild as HTMLElement).classList?.add("alone");
    if (!rs.length || rs.at(-1)!.t.endsWith("\n")) line.append(el("br")); // or the last line has no height
    lines.add(line);
    return line;
  }
  /** The letters and the pictures in a line, each with the marks it is shown with, as `drawRun` would make them. */
  function leaves(line: Node, marked = "") {
    const out: { t: string; as: string }[] = [];
    for (const n of line.childNodes) {
      const [picture, mark] = [pictures.get(n), marks.get(n)];
      if (picture) out.push({ t: PICTURE, as: `${marked}e${picture.e}` });
      else if (n.nodeType === 3) out.push({ t: n === holder ? n.nodeValue!.replace(HOLD, "") : n.nodeValue!, as: marked });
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
      const li = el("li", { "aria-level": String(b.depth! + 1) });
      if (b.check !== undefined) li.append(el("span", { class: "box", role: "checkbox", tabindex: "0", "aria-checked": String(b.check), "aria-label": letters(rs) || "Done", contenteditable: "false" }));
      li.append(fill(el("div"), rs));
      li.style.setProperty("--d", String(b.depth));
      return li;
    }
    if (b.type === "code") return el("pre", { spellcheck: "false" }, fill(el("code"), rs));
    if (b.type === "raw") return fill(el("div", { class: "raw", spellcheck: "false" }), rs);
    if (b.type === "h") return fill(el(`h${b.level}` as "h1"), rs);
    const e = fill(el(b.type === "quote" ? "blockquote" : "p"), rs);
    if (b.depth !== undefined) {
      e.className = "in";
      e.style.setProperty("--d", String(b.depth));
    }
    return e;
  }
  const linesOf = (e: Element): HTMLElement[] => (lines.has(e) ? [e as HTMLElement] : [...e.querySelectorAll<HTMLElement>("td, th, li > div, pre > code")]);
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
    number(from);
    number(to);
  }
  /** Numbers as every reader of Markdown shows them: the first as written, then one more each time. */
  function number(i: number) {
    const list = els[Math.min(i, els.length - 1)]?.parentNode;
    if (!list || !lists.has(list)) return;
    const at: number[] = [];
    for (let k = els.indexOf(list.firstChild as HTMLElement); els[k]?.parentNode === list; k++) {
      const { depth, ordered, pre } = blocks[k]!;
      at.length = Math.min(at.length, depth! + 1);
      if (ordered) els[k]!.dataset.n = String((at[depth!] = at[depth!] === undefined ? Number(/\d+/.exec(pre)![0]) : at[depth!]! + 1));
      else delete at[depth!];
    }
  }
  function swap(i: number, count: number, some: Block[]) {
    const here = root.contains(document.activeElement);
    for (const e of els.splice(i, count, ...some.map(draw))) {
      const whole = outer(e);
      e.remove();
      if (whole !== e && !whole.firstChild) whole.remove();
    }
    blocks.splice(i, count, ...some);
    attach(i, i + some.length + 1);
    // A box that had focus may be gone, and the next keys are for this text.
    if (here && !root.contains(document.activeElement)) root.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------- places

  /** How many letters there are in `line` before a place in the page. */
  function measure(line: Node, node: Node, off: number) {
    let n = 0;
    const found = (x: Node): boolean => {
      if (x === holder && holder.data.startsWith(HOLD) && (x !== node || off)) n--;
      if (x === node && x.nodeType === 3) {
        n += off;
        return true;
      }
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
  function selection(): Selected | null {
    const s = getSelection();
    if (!s?.rangeCount) return null;
    const a = place(s.anchorNode!, s.anchorOffset);
    const f = place(s.focusNode!, s.focusOffset);
    if (!a || !f) return null;
    let [from, to] = order(a, f) <= 0 ? [a, f] : [f, a];
    // Three clicks choose a paragraph and go on to the first place in the next one, which is not meant.
    if (!to.o && (to.b > from.b || to.c > from.c)) {
      const end = to.c ? { ...to, c: to.c - 1, o: size(read(blocks[to.b]!, to.c - 1)) } : endOf(to.b - 1);
      if (order(from, end) < 0) to = end;
    }
    return order(a, f) <= 0 ? { a: from, f: to, from, to, empty: !order(from, to) } : { a: to, f: from, from, to, empty: false };
  }
  const caret = (s = selection()): Caret => s && [s.a, s.f];
  /** The other way: where in the page a place is. */
  function point({ b, c, o }: Place): [Node, number] {
    const e = els[Math.min(b, els.length - 1)]!;
    const line = linesOf(e)[c];
    if (!line) return [e.parentNode!, [...e.parentNode!.childNodes].indexOf(e)];
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (n) =>
      pictures.has(n) || n.nodeType === 3 ? NodeFilter.FILTER_ACCEPT : pictures.has(n.parentNode!) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP,
    );
    let left = o;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const parent = n.parentNode!;
      if (!pictures.has(n)) {
        if (left <= n.nodeValue!.length) return [n, left];
        left -= n.nodeValue!.length;
      } else if (pictures.has(parent)) continue;
      else if (left < 1) return [parent, [...parent.childNodes].indexOf(n as ChildNode)];
      else left--;
    }
    return [line, line.childNodes.length - (line.lastChild?.nodeName === "BR" ? 1 : 0)];
  }
  function select(a: Place, f = a, follow = true) {
    getSelection()!.setBaseAndExtent(...point(a), ...point(f));
    if (follow && document.activeElement === root) reveal();
  }
  /** The browser follows the caret only when it types itself. */
  function reveal() {
    const s = getSelection()!;
    const range = document.createRange();
    range.setStart(s.focusNode!, s.focusOffset);
    const at = range.getClientRects()[0] ?? els[selection()?.f.b ?? 0]?.getBoundingClientRect();
    let box = root.parentElement;
    while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
    if (!at || !box) return;
    const { top, bottom } = box.getBoundingClientRect();
    if (at.top < top + 8) box.scrollTop -= top + 24 - at.top;
    else if (at.bottom > bottom - 8) box.scrollTop += at.bottom - bottom + 24;
  }

  // ---------------------------------------------------------------- changing and undoing

  /** While a note is begun its first line is a heading for as long as it is short. */
  function titled(b: Block): Block {
    const rs = read(b);
    const short = size(rs) <= TITLE && !letters(rs).includes("\n");
    if (b.type === "p" && short) return { ...make({ type: "h", rs, eol: file.eol }), sep: b.sep };
    return b.type === "h" && !short ? paragraph(rs, b.sep) : b;
  }
  /** The one way to change the text: `some` instead of `count` blocks at `i`. */
  function change(i: number, count: number, some: Block[], to: Place | null, typing = false) {
    const before = caret();
    const old = blocks.slice(i, i + count);
    if (blocks.length - count + some.length === 0) some = [paragraph([])];
    if (on.titled && !i && some[0]) some[0] = titled(some[0]);
    swap(i, count, some);
    record({ i, old, put: some, before, after: to && [to, to], typing });
    if (to) select(to);
    on.onchange?.();
  }
  function record(step: Step) {
    const last = past.at(-1);
    const now = Date.now();
    const goesOn = step.typing && last?.typing && last.i === step.i && last.put.length === 1 && step.old.length === 1 && step.put.length === 1;
    if (goesOn && (composing ? composed : now - lastTyped < PAUSE)) {
      Object.assign(last, { put: step.put, after: step.after });
      if (last.old.length === 1 && source(last.old[0]!) === source(last.put[0]!)) past.pop(); // typed and taken away again
    } else past.push(step);
    if (past.length > 500) past.shift();
    future = [];
    lastTyped = now;
    composed = composing;
  }
  function travel(back: boolean) {
    sync();
    if (composing) return;
    const [from, to] = back ? [past, future] : [future, past];
    const step = from.pop();
    if (!step) return;
    swap(step.i, (back ? step.put : step.old).length, back ? step.old : step.put);
    to.push(step);
    step.typing = false;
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
    const s = selection();
    let b = blocks[i]!;
    let all = linesOf(els[i]!);
    // The browser may take an emptied line out of the page. Then the whole block is read, and drawn again.
    const whole = all.length === cells(b).length;
    if (!whole && !b.rows) all = [els[i]!];
    all.forEach((line, c) => {
      const [was, now] = [letters(read(b, c)), said(line)];
      if (was === now) return;
      // The same letter may stand on both sides: what was typed ends at the caret.
      const after = whole && s?.f.b === i && s.f.c === c ? now.length - s.f.o : now.length;
      let [from, same] = [0, 0];
      while (same < Math.min(after, was.length) && was.at(-1 - same) === now.at(-1 - same)) same++;
      while (from < Math.min(was.length, now.length) - same && was[from] === now[from]) from++;
      b = put(b, c, over(read(b, c), from, was.length - same, [{ t: now.slice(from, now.length - same) }]));
    });
    const old = blocks[i]!;
    if (!composing) {
      holder = null;
      if (on.titled && !i && titled(b) !== b) return change(0, 1, [b], s?.f ?? null, true);
      const wrong = all.filter((line, c) => !whole || !isDrawn(line, read(b, c)));
      if (!whole) swap(i, 1, [b]);
      else all.forEach((line, c) => wrong.includes(line) && fill(line, read(b, c)));
      if (wrong.length && s) select(s.a, s.f);
    }
    if (b === old) return;
    blocks[i] = b;
    record({ i, old: [old], put: [b], before: caretBefore, after: caret(s), typing: true });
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
    if (y.type !== "hr") out.push(clear(y, { ...to, c: -1, o: 0 }, to));
    return [out[0] ?? paragraph([]), ...out.slice(1)];
  }
  const remove = (s: { from: Place; to: Place }) => change(s.from.b, s.to.b - s.from.b + 1, without(s), s.from);

  function insert(rs: Run[], s = selection(), typing = false) {
    if (!s) return;
    const [b, ...rest] = without(s);
    const all = read(b, s.from.c);
    const at = blocks[s.from.b]!.type === "hr" ? 0 : s.from.o;
    if (isSource(b)) rs = flat(rs);
    // What is chosen in one line gives its look to what is typed over it.
    const [x, old] = [blocks[s.from.b]!, s.from.b === s.to.b && s.from.c === s.to.c ? s.to.o : at];
    const text = old > at && x.type !== "hr" ? over(read(x, s.from.c), at, old, rs) : over(all, at, at, rs);
    change(s.from.b, s.to.b - s.from.b + 1, [put(b, s.from.c, text), ...rest], { ...s.from, o: at + size(rs) }, typing);
  }
  /** A new paragraph after block `b`, with the caret in it. */
  function below(b: number, instead: Block[] = [blocks[b]!]) {
    change(b, 1, [...instead, paragraph([], blocks[b]!.sep)], { b: b + 1, c: 0, o: 0 });
  }
  function enter() {
    const s = selection();
    if (!s) return;
    const now = blocks[s.from.b]!;
    const said = letters(read(now));
    if (isSource(now)) {
      // Enter once more after an empty last line is the way out.
      if (now.type === "code" && s.empty && s.f.o === said.length && said.endsWith("\n\n")) return below(s.f.b, [put(now, 0, cut(read(now), 0, said.length - 2))]);
      // The next line goes in as far as this one, or it would be something else.
      const indent = now.type === "raw" ? /[ \t]*(?=[^\n]*$)/.exec(said.slice(0, s.from.o))![0] : "";
      return insert([{ t: `\n${indent}` }], s);
    }
    if (now.type === "table") return down(s.from);
    if (s.empty && !said && (now.type === "li" || now.type === "quote")) return change(s.from.b, 1, [now.depth ? shifted(now, -1) : paragraph([], now.sep)], s.from);
    if (s.empty && now.type === "p" && /^```\w*$/.test(said)) return change(s.f.b, 1, [{ ...make({ type: "code", eol: file.eol }), pre: said + file.eol, sep: now.sep }], { ...s.f, o: 0 });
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
    change(s.from.b, s.to.b - s.from.b + 1, [head, after, ...rest], { b: s.from.b + 1, c: 0, o: 0 });
  }
  /** Backspace at the start of a block. */
  function join(i: number) {
    const [b, before] = [blocks[i]!, blocks[i - 1]];
    if (b.type !== "p" && cells(b).length === 1 && !(on.titled && !i)) return change(i, 1, [b.depth ? shifted(b, -1) : paragraph(read(b), b.sep)], { b: i, c: 0, o: 0 });
    if (!before) return;
    if (before.type === "hr") return change(i - 1, 1, [], { b: i - 1, c: 0, o: 0 });
    const end = endOf(i - 1);
    if (before.type === "table" || b.type === "table") return select(end);
    remove({ from: end, to: { b: i, c: 0, o: 0 } });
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
  function mark(k: Mark, as = AS[k]) {
    const s = selection();
    if (!s) return;
    if (s.empty) {
      const { t: _, e: __, ...near } = next ? { t: "", ...next } : (cut(read(blocks[s.f.b]!, s.f.c), s.f.o - 1, s.f.o)[0] ?? { t: "" });
      next = { ...near, [k]: near[k] ? undefined : as };
      return;
    }
    const some = blocks.slice(s.from.b, s.to.b + 1);
    const all = within(s);
    const already = marked(all, k);
    for (const { b, c, from, to } of all) {
      const i = b - s.from.b;
      const rs = read(some[i]!, c);
      some[i] = put(some[i]!, c, [...cut(rs, 0, from), ...cut(rs, from, to).map((r) => ({ ...r, [k]: already ? undefined : (r[k] ?? as) })), ...cut(rs, to)]);
    }
    change(s.from.b, some.length, some, s.from);
    select(s.a, s.f);
  }
  /** The chosen blocks as another kind, or as paragraphs if they already are that. */
  function turn(to: Pick<Plan, "type" | "level" | "check">) {
    const s = selection();
    if (!s) return;
    const some = blocks.slice(s.from.b, s.to.b + 1);
    const is = (b: Block) => b.type === to.type && (b.type !== "h" || b.level === to.level) && (b.type !== "li" || (b.check === undefined) === (to.check === undefined));
    const text = (b: Block) => /^(p|h|li|quote)$/.test(b.type);
    const back = some.filter(text).every(is);
    change(s.from.b, some.length, some.map((b) => (!text(b) ? b : back ? paragraph(read(b), b.sep) : is(b) ? b : { ...make({ ...to, depth: b.depth, rs: read(b), eol: file.eol }), sep: b.sep })), s.f);
    select(s.a, s.f);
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
    const made = reshape(blocks[f.b]!, what, (what === "row" ? row : column) + (add ? 1 : 0), add);
    if (!made) return;
    change(f.b, 1, [made], null);
    const step = add ? 1 : 0;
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
    const free = b.type === "p" || (on.titled && !s.f.b && b.type === "h");
    if (typed === " " && (free || (b.type === "li" && before[0] === "[")))
      for (const [begins, plan] of BEGINNINGS) {
        const m = begins.exec(before);
        if (!m) continue;
        lastTyped = 0;
        return change(s.f.b, 1, [{ ...make({ depth: b.depth, ...plan(m), rs: cut(rs, before.length), eol: file.eol }), sep: b.sep }], { ...s.f, o: 0 });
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
    change(s.f.b, 1, [put(b, s.f.c, [...cut(rs, 0, start), ...cut(rs, start + as.length, end - as.length).map((r) => ({ ...r, [k]: as })), ...cut(rs, end)])], { ...s.f, o: end - 2 * as.length });
    next = {};
  }

  // ---------------------------------------------------------------- what the browser tells

  const listen = <K extends keyof HTMLElementEventMap>(name: K, run: (e: HTMLElementEventMap[K]) => void) => root.addEventListener(name, run);

  listen("beforeinput", (e) => {
    const type = e.inputType;
    if (/Composition/.test(type) || composing) {
      const s = selection();
      if (s) touched = els[s.f.b]!;
      if (/^insert(Paragraph|LineBreak)$/.test(type)) e.preventDefault();
      return;
    }
    sync();
    const s = selection();
    if (!s) return e.preventDefault();
    caretBefore = caret(s);
    const native = () => void (touched = els[s.f.b]!);
    if (type === "insertText") {
      const { anchorNode: n, anchorOffset } = getSelection()!;
      const parent = n!.parentNode!;
      // After a line break the browser may write in the line above.
      const easy = n!.nodeType === 3 && anchorOffset > 0 && n!.nodeValue![anchorOffset - 1] !== "\n" && (lines.has(parent) || /^[bis]$/.test(marks.get(parent)?.mark ?? ""));
      if (s.empty && easy && !next) return native();
      e.preventDefault();
      insert([{ t: e.data ?? e.dataTransfer?.getData("text/plain") ?? "" }], s, true);
      return meant(e.data);
    }
    const range = e.getTargetRanges()[0];
    const from = range && place(range.startContainer, range.startOffset);
    const to = range && place(range.endContainer, range.endOffset);
    if (/^delete/.test(type) && !/Drag/.test(type)) {
      if (s.empty && /Backward/.test(type) && !s.f.o && (!s.f.c || blocks[s.f.b]!.type !== "table")) {
        e.preventDefault();
        return join(s.f.b);
      }
      // Beside a line break only the break goes. With a picture after it the browser would take something else, or both.
      const o = s.f.o - Number(/Backward/.test(type));
      if (s.empty && letters(cut(read(blocks[s.f.b]!, s.f.c), o, o + 1)) === "\n") {
        e.preventDefault();
        return remove({ from: { ...s.f, o }, to: { ...s.f, o: o + 1 } });
      }
      const inOne = range && range.startContainer === range.endContainer && range.startContainer.nodeType === 3 && !marks.has(range.startContainer.parentNode!);
      if (s.empty && inOne && range.endOffset - range.startOffset < range.startContainer.nodeValue!.length) return native();
      e.preventDefault();
      if (!s.empty) return remove(s);
      if (!from || !to || !order(from, to)) {
        // The browser finds nothing to take away beside a letter that cannot be seen.
        const by = /Backward/.test(type) ? -1 : 1;
        const [x, y] = [s.f, { ...s.f, o: s.f.o + by }].sort(order) as [Place, Place];
        return y.o <= size(read(blocks[s.f.b]!, s.f.c)) ? remove({ from: x, to: y }) : undefined;
      }
      const overTable = from.b === to.b ? from.c !== to.c : blocks[from.b]!.type === "table" || blocks[to.b]!.type === "table";
      // At the end of a paragraph only the break goes, not also the first word or picture of the next.
      if (!overTable) remove({ from, to: from.b === to.b ? to : { b: from.b + 1, c: 0, o: 0 } });
      return;
    }
    e.preventDefault();
    if (type === "insertParagraph") enter();
    else if (type === "insertLineBreak") /^(table|code|raw|h)/m.test(`${blocks[s.from.b]!.type}\n${blocks[s.to.b]!.type}`) ? enter() : insert([{ t: "\n" }], s);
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
    if (!composing && (e as InputEvent).inputType === "insertText") meant((e as InputEvent).data);
  });
  listen("compositionstart", () => {
    sync();
    const s = selection();
    const last = past.at(-1);
    const { anchorNode, focusNode } = getSelection()!;
    // The browser replaces only letters in one place well. Beside a picture the new word would be lost.
    if (s && (blocks[s.f.b]!.type === "hr" || (!s.empty && (anchorNode !== focusNode || anchorNode!.nodeType !== 3)))) remove(s);
    composing = true;
    // What was taken away for it comes back with the same undo.
    composed = !!s && past.at(-1) !== last;
    if (composed) past.at(-1)!.typing = true;
    caretBefore = caret();
    // Before a picture that begins a line the browser would write at the end of the line above.
    const at = selection()?.f;
    if (!at || !/\n$/.test(letters(cut(read(blocks[at.b]!, at.c), 0, at.o))) || letters(cut(read(blocks[at.b]!, at.c), at.o, at.o + 1)) !== PICTURE) return;
    const [n, off] = point({ ...at, o: at.o + 1 });
    const picture = n.nodeType === 3 ? n.previousSibling : n.childNodes[off - 1];
    if (!picture || !pictures.has(picture)) return;
    holder = document.createTextNode(HOLD);
    picture.before(holder);
    getSelection()!.collapse(holder, 1);
  });
  listen("compositionend", () => {
    composing = false;
    touched = els[selection()?.f.b ?? -1] ?? touched;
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
    const s = root.isContentEditable && selection();
    if (!s) return;
    // In the name of a picture no key would do anything.
    if (s.empty && getSelection()!.anchorNode!.parentElement!.closest(".picture")) select(s.f);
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
      if (key === "tab" && b.type === "table") return did(tab(e.shiftKey ? -1 : 1));
      if (key === "tab" && blocks.slice(s.from.b, s.to.b + 1).some((x) => x.type === "li")) {
        const some = blocks.slice(s.from.b, s.to.b + 1).map((x) => (x.type === "li" ? shifted(x, e.shiftKey ? -1 : 1) : x));
        change(s.from.b, some.length, some, s.f);
        return did(select(s.a, s.f));
      }
      // Below a table or some code that ends the note there is no line to go to, so one is made.
      const last = s.empty && s.f.b === blocks.length - 1;
      const lowest = b.type === "table" ? spot(s.f).row === b.rows!.length - 1 : isSource(b) && s.f.o === size(read(b));
      return key === "arrowdown" && last && lowest && !e.shiftKey && did(below(s.f.b));
    };
    if (/^(arrow|home|end|page)/.test(key)) next = null;
    if (act()) e.preventDefault();
  });

  listen("mousedown", (e) => {
    next = null;
    if (!(e.target as Element).closest(".box")) return;
    e.preventDefault(); // the caret stays where it is
    tick(blockAt(e.target as Element));
  });
  const follows = (e: MouseEvent) => {
    const link = (e.target as Element).closest("a");
    if (!link) return;
    const m = marks.get(link)!;
    if (root.isContentEditable && !e.ctrlKey && !e.metaKey) return;
    e.preventDefault(); // never away from the app
    if (m.mark === "w") on.onlink?.({ note: m.as });
    else if (link.href) on.onlink?.({ url: link.href });
  };
  listen("click", follows);
  listen("auxclick", follows);

  function copy(e: ClipboardEvent) {
    sync();
    const s = selection();
    if (!s || s.empty) return;
    e.preventDefault();
    const one = s.from.b === s.to.b && s.from.c === s.to.c;
    const some = blocks.slice(s.from.b, s.to.b + 1).map((b, i, all) => (b.rows || b.type === "hr" ? b : put(b, 0, cut(read(b), i ? 0 : s.from.o, i === all.length - 1 ? s.to.o : END))));
    const mine = one ? [paragraph(cut(read(blocks[s.from.b]!, s.from.c), s.from.o, s.to.o))] : some;
    const data = e.clipboardData!;
    data.setData("text/plain", mine.map((b) => cells(b).map((_, c) => flat(read(b, c))[0]!.t).join("\t")).join("\n"));
    data.setData("text/html", el("div", {}, getSelection()!.getRangeAt(0).cloneContents()).innerHTML);
    data.setData("text/x-minna", stringify({ front: "", blocks: mine, end: "", eol: file.eol }));
    if (e.type === "cut" && root.isContentEditable) remove(s);
  }
  listen("copy", copy);
  listen("cut", copy);
  listen("dragstart", (e) => e.preventDefault());
  listen("dragover", (e) => root.isContentEditable && e.dataTransfer?.types.some((t) => /^(Files|text\/)/.test(t)) && e.preventDefault());
  listen("drop", (e) => {
    e.preventDefault();
    if (!root.isContentEditable || !e.dataTransfer) return;
    sync();
    const at = document.caretPositionFromPoint(e.clientX, e.clientY);
    const to = at && place(at.offsetNode, at.offset);
    root.focus({ preventScroll: true });
    if (to) select(to);
    take(e.dataTransfer);
  });
  listen("paste", (e) => {
    e.preventDefault();
    sync();
    take(e.clipboardData!);
  });

  async function show(files: File[]) {
    for (const file of files) {
      const e = await on.onpicture!(file);
      if (!e || !root.isConnected) continue;
      sync();
      const end = endOf(blocks.length - 1);
      insert([{ t: PICTURE, e }], selection() ?? { a: end, f: end, from: end, to: end, empty: true });
    }
  }
  /** Text and pictures from the clipboard, or that were dropped here. */
  function take(data: DataTransfer, s = selection()) {
    if (!s) return;
    const text = data.getData("text/plain").replace(/\r\n?/g, "\n");
    const pictures = [...data.files].filter((f) => f.type.startsWith("image/"));
    if (pictures.length && !text.trim() && on.onpicture) return void show(pictures);
    const now = blocks[s.from.b]!;
    if (now.type === "table" || isSource(now)) return text ? insert([{ t: now.type === "table" ? text.replace(/\s*\n\s*/g, " ") : text }], s) : undefined;
    const url = safe(text.trim());
    if (url && !s.empty && !/\s/.test(text.trim())) return mark("a", address(url)); // the chosen words become a link
    const own = data.getData("text/x-minna");
    const html = data.getData("text/html");
    const some = (own ? parse(own).blocks : html ? fromHtml(html) : foreign(text)).filter((b) => !isEmpty(b));
    if (!some.length) return text ? insert([{ t: text }], s) : undefined;
    checked(some, file.eol);
    if (some.length === 1 && some[0]!.type === "p") return insert(read(some[0]!), s);

    const [b, ...rest] = without(s);
    const rs = read(b);
    const [head, tail] = [cut(rs, 0, s.from.o), cut(rs, s.from.o)];
    if (size(head)) {
      if (some[0]!.type === "p") some[0] = put(b, 0, [...head, ...read(some[0]!)]);
      else some.unshift(put(b, 0, head));
    }
    const last = some.at(-1)!;
    const c = Math.max(0, cells(last).length - 1);
    const at = { b: s.from.b + some.length - 1, c, o: size(read(last, c)) };
    if (last.type === "p") some[some.length - 1] = put(last, 0, [...read(last), ...tail]);
    else if (size(tail)) some.push(paragraph(tail));
    some[some.length - 1] = { ...some.at(-1)!, sep: b.sep };
    change(s.from.b, s.to.b - s.from.b + 1, [...some, ...rest], at);
  }
  /** Plain text may be Markdown, but a sign that would only hide itself, as in C:\_old, is meant to be seen. */
  function foreign(text: string) {
    if (!text.includes("`")) text = text.replace(/\\(?=[!-/:-@[-`{-~])|&(?=(amp|lt|gt|quot|nbsp|#32|#9);)/g, "\\$&");
    const { front, blocks } = parse(text.replace(/\n/g, file.eol));
    return front.trim() ? [paragraph([{ t: front.trim().replace(/\r/g, "") }]), ...blocks] : blocks;
  }

  // ---------------------------------------------------------------- what others do

  function outside(text: string) {
    sync();
    const theirs = parse(text);
    checked(theirs.blocks, theirs.eol);
    const now = theirs.blocks.filter((b) => !isEmpty(b));
    // An empty paragraph is only here, so nobody else has changed it.
    const own = blocks.flatMap((b, i) => (isEmpty(b) ? [] : [i]));
    const s = document.activeElement === root ? selection() : null;
    let moved = false;
    for (const h of differences(own.map((i) => source(blocks[i]!)), now.map(source)).reverse()) {
      const some = now.slice(h.at, h.at + h.put.length);
      const from = own.length ? (own[h.from] ?? blocks.length) : 0;
      const to = own.length ? (h.to > h.from ? own[h.to - 1]! + 1 : from) : blocks.length;
      if (blocks.length - (to - from) + some.length === 0) some.push(paragraph([]));
      const was = blocks.slice(from, to);
      swap(from, to - from, some);
      moved = true;
      if (s) [s.a, s.f] = [s.a, s.f].map((p) => carried(p, from, to, was, some)) as [Place, Place];
      rebase(past, true, from, to, was, some);
      rebase(future, false, from, to, was, some);
    }
    let i = 0;
    blocks.forEach((b, k) => {
      if (isEmpty(b)) return;
      const { sep } = now[i++]!;
      if (!blocks[k + 1] || !isEmpty(blocks[k + 1]!)) b.sep = sep;
    });
    Object.assign(file, { front: theirs.front, end: theirs.end, eol: theirs.eol });
    if (s && moved) select(s.a, s.f, false);
  }
  /** Where a place is, after `some` took the place of the blocks [from, to). */
  function carried(p: Place, from: number, to: number, was: Block[], some: Block[]): Place {
    if (p.b < from) return p;
    if (p.b >= to) return { ...p, b: p.b + some.length - (to - from) };
    const flat = (list: Block[]) => list.flatMap((b, i) => (cells(b).length ? cells(b).map((_, c) => ({ b: from + i, c, t: `${letters(read(b, c))}\n` })) : [{ b: from + i, c: 0, t: "\n" }]));
    const [old, now] = [flat(was), flat(some)];
    if (!now.length) return { b: Math.max(0, from - 1), c: 0, o: from ? END : 0 };
    const text = (list: typeof old) => list.map((x) => x.t).join("");
    const before = old.slice(0, old.findIndex((x) => x.b === p.b && x.c === p.c));
    let o = follow(text(old), text(now), text(before).length + p.o);
    for (const x of now) {
      if (o < x.t.length) return { b: x.b, c: x.c, o };
      o -= x.t.length;
    }
    return { b: now.at(-1)!.b, c: now.at(-1)!.c, o: now.at(-1)!.t.length - 1 };
  }
  /**
   * Steps are numbered as the text was when they were made. So the way back goes from the newest, and each step in front of
   * the change moves it. A step that touched the same blocks can no longer be undone, nor any before it.
   */
  function rebase(steps: Step[], back: boolean, from: number, to: number, was: Block[], some: Block[]) {
    for (let k = steps.length - 1; k >= 0; k--) {
      const step = steps[k]!;
      const [near, far] = back ? [step.put, step.old] : [step.old, step.put];
      const follow = (c: Caret): Caret => c && [carried(c[0], from, to, was, some), carried(c[1], from, to, was, some)];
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
      if (b.rows || cells(b).every((c) => inline(runs(c.text, kind(b), eol), kind(b), eol) === c.text)) continue;
      b.type = "raw";
    }
  }

  function edit(yes: boolean) {
    if (!yes) sync();
    root.contentEditable = yes ? "true" : "inherit"; // "false" would still look like a field to those who ask
    root.spellcheck = yes;
    for (const [name, value] of [["role", "textbox"], ["aria-multiline", "true"], ["aria-label", "Text"]] as const) yes ? root.setAttribute(name, value) : root.removeAttribute(name);
  }

  root.classList.add("ed");
  root.replaceChildren();
  checked(blocks, file.eol);
  if (on.titled) blocks[0] = titled(blocks[0]!);
  els.push(...blocks.map(draw));
  root.append(together());
  els.forEach((e, i) => lists.has(e.parentNode!) && !e.previousSibling && number(i));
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
    undo: () => travel(true),
    redo: () => travel(false),
    edit,
    focusEnd() {
      root.focus({ preventScroll: true });
      select(endOf(blocks.length - 1));
    },
    about() {
      const s = root.isContentEditable ? selection() : null;
      if (!s) return null;
      const { type, level, check } = blocks[s.f.b]!;
      const all = within(s);
      return { type, level, check, empty: s.empty, marks: MARKS.filter((k) => all.length && marked(all, k)) };
    },
    mark: (k) => mark(k),
    turn,
    table,
    shown(paragraph, at = -1) {
      const own = blocks.filter((b) => !isEmpty(b));
      const b = own[at] && source(own[at]) === paragraph ? own[at] : own.find((b) => source(b) === paragraph);
      return b && els[blocks.indexOf(b)];
    },
  };
}
