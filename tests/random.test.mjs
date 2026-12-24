// Random writing with real keys, mouse and composition, on every kind of text, while others change the file.
// After every action the page is compared with a plain model that knows only letters, and the note is opened again.
// SEED=5 ROUNDS=2000 node --test tests/random.test.mjs   runs longer than the minute it takes by itself.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { chromium } from "playwright-core";
import { build } from "vite";
import { serve } from "./look.mjs";

const SEED = Number(process.env.SEED ?? 1);
const ROUNDS = Number(process.env.ROUNDS ?? 60);
const ACTIONS = 25;

/** A key press waits for the screen, so several pages take turns. */
const PAGES = 4;

/** The lists in a text as another program reads them, each item with its depth and its first line. MDAST is a node_modules with mdast in it, which this project has no other use for. */
let elsewhere = null;
if (process.env.MDAST) {
  const [{ fromMarkdown }, { gfm }, { gfmFromMarkdown }] = await Promise.all(["mdast-util-from-markdown", "micromark-extension-gfm", "mdast-util-gfm"].map((x) => import(pathToFileURL(`${process.env.MDAST}/${x}/index.js`))));
  elsewhere = (text) => {
    const items = [];
    const words = (n) => (n.type === "image" ? "\ufffc" : n.type === "break" ? "\n" : (n.value ?? (n.children ?? []).map(words).join("")));
    const walk = (n, depth) => {
      if (n.type === "listItem") items.push(`${Math.min(depth, 5)} ${n.children[0]?.type === "paragraph" ? words(n.children[0]).replace(/^\[[ xX]\]$/, "").trimStart().split("\n")[0] : ""}`);
      for (const x of n.children ?? []) walk(x, depth + (n.type === "listItem"));
    };
    walk(fromMarkdown(text.replace(/^---\r?\n[^]*?\n---\r?\n/, "").replace(/\r\n/g, "\n"), { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }), 0);
    return items;
  };
}

let browser;
const pages = [];
before(async () => {
  const [{ output }] = [await build({ configFile: false, mode: "demo", logLevel: "warn", plugins: [svelte()], build: { target: "esnext", write: false, minify: false, rollupOptions: { input: "tests/random.ts", preserveEntrySignatures: "strict", output: { inlineDynamicImports: true } } } })].flat();
  browser = await chromium.connect(process.env.BROWSER, { timeout: 15_000 });
  for (let i = 0; i < PAGES; i++) pages.push(await fresh(output.find((o) => o.isEntry).code));
});
async function fresh(body) {
  const context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => errors.push(e.stack));
  await serve(page, "R", body);
  return { page, errors, cdp: await context.newCDPSession(page) };
}
after(() => browser?.close()); // only our connection to it

const BLOCKS = [
  "- a\n    - far in\n    - b\n        - c\n- d", "1. a\n   - b\n\n     more\n2. c", "Q: Why so?\nA: Because", "Q: one\n\nA: two", "Q: b\nA: c\nQ: d\nA: e\nmore",
  "Plain words here", "One **bold words** and *slanted* end", "Press `Ctrl C` now", "See [[Paint colours|the colours]] and [[Lena]] too", "A [link to it](https://example.com/a_(b)) in text",
  "Escaped \\*stars\\* and \\[x\\] a_b_c 2 * 3", "Line one\nline **two**\nline three", "Zero\u200bwidth\u200bแม่น้ำ\u200bhere", "Emoji 👩‍👩‍👧 and 👍🏽 and 🇸🇪 end", "a\u030angstro\u0308m and ångström",
  "***both*** ~~gone~~ __other__ _under_", "Word &amp; word &lt;b&gt;", "**[[Lena]] `code` x**", "# Heading *one*", "## Sharp C \\#", "Under\n===", "## Closed ##", "~~~\ntilde\n~~~", "* [X] star\n+ plus", "3) three\n4) four",
  "- one item\n- Buy **milk** today\n  - deep `x y` item\n- last", "1. first\n2. second", "- [ ] to do\n- [x] done **it**", "- item one\n  goes on here", "> quote **one**\n> quote two",
  "```js\nlet a = `x`;\n\n  b();\n```", "| a b | **c** |\n|---|---|\n| `1 2` | [[Lena|x y]] |\n| å | e\\|f |", "***", "Shopping:\n- milk", "![photo](pictures/a.png)", "Before ![photo](pictures/a.png) after",
  "![photo](pictures/a.png)", "![photo](pictures/a.png)", "- ![photo](pictures/a.png)\n- after it", "> ![photo](pictures/a.png)", "![photo](pictures/a.png)![photo](pictures/a.png)", "![photo](pictures/a.png)\nunder it", "over it\n![photo](pictures/a.png)",
  "over\n![photo](pictures/a.png)\nunder", "| ![photo](pictures/a.png) | x |\n|---|---|\n| y | ![photo](pictures/a.png) z |",
];
const PASTES = ["plain å", "two\r\nlines", "old\rmac", "one para\n\nnext para", "---\nMeeting notes\n---\nBuy tea", "a\u200bb 👩‍👩‍👧", "C:\\_old\\.git", "x &amp; y", " spaced "];
const TYPED = ["Q: a", "A: b", "a", "b", "word", "å", " ", " ", "x y", "*", "_", "`", "~", "[", "]", "|", "#", "&", "&amp;", "\\", "-", "- ", "1. ", ">", "<b>", "```", "---", "| b", "===", "+Shift", "\u200b", "👍🏽", "a\u030a", ":", "[x]: ", "[[Lena]]", "[y](https://a.se)"];

const none = (s) => s.replace(/\s+/g, "");
// In code a picture is what is written.
const letters = (lines) => lines.join("").replace(/\n/g, "").replaceAll("\ufffc", "![photo](pictures/a.png)");
const lastGrapheme = (s) => [...new Intl.Segmenter().segment(s)].at(-1)?.segment.length ?? 0;
const firstGrapheme = (s) => [...new Intl.Segmenter().segment(s)][0]?.segment.length ?? 0;
/** Everything before the caret. */
const upTo = ({ lines, from }) => letters([...lines.slice(0, from[0]), lines[from[0]].slice(0, from[1])]);
/**
 * The lines in front of the choice, what is before it in its line, what is after it, and the lines that follow. What is
 * written while a picture alone is chosen goes in a line of its own after it.
 */
function around({ lines, kinds, from, to, chosen }, writes = false) {
  if (chosen >= 0) return { a: from, b: to, before: lines.slice(0, chosen + writes), head: "", tail: "", after: lines.slice(chosen + 1), empty: false };
  let [a, b] = from[0] < to[0] || (from[0] === to[0] && from[1] <= to[1]) ? [from, to] : [to, from];
  // From after a picture that stands alone, which is where the next line begins.
  if (a[0] < b[0] && a[1] && lines[a[0]] === "\ufffc" && !/TABLE|PRE|RAW/.test(kinds[a[0]])) a = [a[0] + 1, 0];
  return { a, b, before: lines.slice(0, a[0]), head: lines[a[0]].slice(0, a[1]), tail: lines[b[0]].slice(b[1]), after: lines.slice(b[0] + 1), empty: a[0] === b[0] && a[1] === b[1] };
}
/** Signs that were typed to mean something: "- " begins a list, and the last star of *x* makes it slanted. */
function meant(head, typed) {
  const out = [];
  let s = "";
  let done = head;
  for (const c of typed) {
    s = done + c;
    const signs = /(?:^|[\s(])(\*\*|\*|`|~~|_)([^\s*`~_](?:[^*`~_]*[^\s*`~_])?)\1$/.exec(s);
    const link = c === "]" ? /\[\[([^[\]|\n]+)(?:\|([^[\]|\n]+))?\]\]$/.exec(s) : c === ")" ? /(?<!!)\[([^[\]\n]+)\]\(https:\/\/a\.se\)$/.exec(s) : null;
    if (link) done = s.slice(0, s.length - link[0].length) + (link[2] ?? link[1]);
    else if (c === " " && /^(#{1,3}|[-*+]|1[.)]|\[ ?\]|>) $/.test(s)) done = "";
    else if (signs) done = s.slice(0, s.length - signs[2].length - 2 * signs[1].length) + signs[2];
    else done = s;
    out.push(done);
  }
  return [head + typed, done];
}

let count = 0;
async function round(seed, { page, cdp, errors }) {
  let x = (seed * 7919 + 17) & 0x7fffffff;
  const random = (k) => ((x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff) >>> 8) % k;
  const some = (list) => list[random(list.length)];
  const eol = random(3) ? "\n" : "\r\n";
  const front = random(3) ? "" : "---\ndate: 2026-12-22\n---\n";
  const first = `${front}${Array.from({ length: 1 + random(6) }, () => some(BLOCKS)).join("\n\n")}${random(4) ? "\n" : ""}`.replace(/\n/g, eol);
  const titled = random(4) === 0; // a note that is being begun
  await page.evaluate(([text, titled]) => R.begin(text, titled), [first, titled]);
  const log = [];
  errors.length = 0;
  let now = await page.evaluate(() => R.state());
  const began = now.text;
  if (!titled) assert.equal(began, first, "opening changes nothing");
  let others = false;
  let words = 0;
  const moved = new Set();
  /** Something is undone already, so redo may lead further than where this undo began. */
  let behind = false;
  const tokens = () => new Set(now.lines.join(" ").match(/agent\d+x/g));
  const wrong = (why) => assert.fail(`round ${seed}, after ${log.length} actions: ${why}\n\nbegan as ${JSON.stringify(first)}\n${log.join("\n")}\n\nis ${JSON.stringify(now.text)}`);
  const look = async () => {
    now = await page.evaluate(() => R.state()).catch((e) => wrong(e.message));
    if (errors.length) wrong(errors.splice(0).join("\n"));
    if (now.problems.length) wrong(now.problems.join("\n"));
    // Only depth and the first letter: a mark beside a sign is read in different ways. An item that begins with two empty lines or a
    // space is odd to others, and what somebody else wrote in the middle may be too.
    const plain = (items) => items.map((item) => item.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1").replace(/[^\p{L}\p{N}]+/gu, " ").trim().slice(0, 3)).join("\n");
    if (elsewhere && !now.composing && !others && !/^[ \t]*([-*+]|\d+[.)]) (\[.\] )?([ \t]+\S|[ \t]*\r?\n[ \t]+\r?\n)/m.test(now.text) && plain(elsewhere(now.text)) !== plain(now.items)) wrong(`elsewhere the items are\n${plain(elsewhere(now.text))}\nand here\n${plain(now.items)}`);
  };
  /** What must be there, line by line outside of the choice, and letter by letter in it. `ways`: any of these will do. */
  const expect = (was, ways, loose = letters, writes = false) => {
    const { a, before, after: rest } = around(was, writes);
    if (/^H/.test(was.kinds[a[0]])) loose = (l) => none(letters(l)); // one line, so a break is a space
    const plain = (lines) => loose(lines);
    if (!ways.some((way) => plain(now.lines) === plain([...before, way, ...rest]))) wrong(`the letters are\n${JSON.stringify(now.lines)}\nand not\n${ways.map((way) => JSON.stringify([...before, way, ...rest])).join("\nor\n")}\nit was ${JSON.stringify(was.lines)} ${was.from} ${was.to}`);
    if (JSON.stringify(now.lines.slice(0, before.length)) !== JSON.stringify(before)) wrong("a line before was changed");
    if (rest.length && JSON.stringify(now.lines.slice(-rest.length)) !== JSON.stringify(rest)) wrong("a line after was changed");
  };
  /** Where the caret must be: after one of these beginnings of its line. */
  const caret = (was, heads, writes = false, line) => {
    if (!now.from || !now.to) wrong("there is no caret");
    if (String(now.from) !== String(now.to) && now.chosen < 0) wrong("something is chosen");
    const { before } = around(was, writes);
    const seen = none(upTo(now));
    const whole = now.chosen >= 0 ? [0, 1].map((o) => none(upTo({ lines: now.lines, from: [now.chosen, o] }))) : [seen]; // a chosen picture is on both sides
    if (!heads.some((h) => whole.includes(none(letters([...before, h]))))) wrong(`the caret is after ${JSON.stringify(seen.slice(-40))} and not ${JSON.stringify(heads)}`);
    if (line !== undefined && !was.drawn && now.from[0] !== before.length + line) wrong(`the caret is in line ${now.from[0]} and not ${before.length + line}, and was ${was.from} ${was.to} in ${JSON.stringify(was.lines)}`);
  };
  const unchanged = (was) => none(letters(now.lines)) === none(letters(was.lines)) || wrong(`letters are gone or new, it was ${JSON.stringify(was.lines)} and is ${JSON.stringify(now.lines)}`);
  const press = (key) => page.keyboard.press(key);

  const outside = async () => {
    const [edit, word, at] = [some(["top", "end", "middle", "inside"]), `agent${++words}x`, random(9)];
    log.push(`outside ${edit} ${word} ${at}`);
    others = true;
    await page.evaluate(([edit, word, at]) => R.outside(edit, word, at), [edit, word, at]);
    await page.evaluate(() => R.settled());
    return word;
  };
  const without = (lines, word) => letters(lines).replaceAll(word, "");

  const actions = {
    async type() {
      const typed = some(TYPED);
      const was = now;
      const { a, head, tail } = around(was, true);
      log.push(`type ${JSON.stringify(typed)}`);
      await page.keyboard.type(typed);
      await look();
      // At a drawn line it begins a paragraph, so there too "- " means a list.
      const heads = was.drawn ? meant("", typed).map((h) => head + h) : /PRE|RAW/.test(was.kinds[a[0]]) ? [head + typed] : meant(head, typed);
      expect(was, heads.map((h) => h + tail), letters, true);
      caret(was, heads, true, 0);
    },
    async erase() {
      const key = some(["Backspace", "Backspace", "Delete", "Control+Backspace", "Control+Delete"]);
      const was = now;
      const { head, tail, empty } = around(was);
      log.push(key);
      await press(key);
      await look();
      if ((was.drawn || was.fromDrawn) && empty) return unchanged(was); // only the drawn line itself goes
      if (!empty) return expect(was, [head + tail]), caret(was, [head], false, 0);
      const back = key.endsWith("Backspace");
      const side = back ? head : tail;
      if (!side) {
        // What joins a heading has its breaks as spaces.
        // A line with only spaces is nothing in the file, and goes when one leaves it so.
        const same = was.lines.some((l) => l && !none(l)) || /H\d/.test(was.kinds.join()) ? (l) => none(letters(l)) : letters;
        caret(was, [head]);
        return same(now.lines) === same(was.lines) || wrong(`letters are gone or new, it was ${JSON.stringify(was.lines)} and is ${JSON.stringify(now.lines)}`);
      }
      const most = /[\n\ufffc]/.test(back ? side.at(-1) : side[0]) ? 1 : key.startsWith("Control") ? side.split("\ufffc").at(back ? -1 : 0).length : back ? lastGrapheme(side) : firstGrapheme(side);
      expect(was, Array.from({ length: most }, (_, k) => (back ? head.slice(0, head.length - k - 1) + tail : head + tail.slice(k + 1))));
      caret(was, back ? Array.from({ length: most }, (_, k) => head.slice(0, head.length - k - 1)) : [head], false, 0);
    },
    async enter() {
      const key = some(["Enter", "Enter", "Shift+Enter"]);
      const was = now;
      const { a, head, tail } = around(was, true);
      log.push(key);
      await press(key);
      await look();
      if (/^```\w*$|^\|([^|]+\|)+$/.test(was.lines[a[0]])) return;
      if (was.kinds[a[0]] === "TABLE") return unchanged(was); // it goes to the cell below, and takes nothing
      expect(was, [head + tail], was.kinds[a[0]].endsWith("RAW") ? (l) => none(letters(l)) : letters, true);
      caret(was, now.chosen >= 0 ? [head, `${head}\ufffc`] : [head], true);
    },
    async paste() {
      const data = some(PASTES);
      const was = now;
      const { head, tail } = around(was, true);
      log.push(`paste ${JSON.stringify(data)}`);
      await page.evaluate((text) => R.clip("paste", text), data);
      await look();
      expect(was, [head + data + tail], (l) => none(letters(l)), true);
      caret(was, [head + data], true);
    },
    async picture() {
      const was = now;
      const { head, tail } = around(was, true);
      log.push("paste a picture");
      await page.evaluate(() => R.picture());
      await look();
      expect(was, [`${head}\ufffc${tail}`], letters, true);
      caret(was, [`${head}\ufffc`], true, 0);
    },
    /** Somebody writes on while it is being saved. */
    async late() {
      const was = now;
      const { head, tail, empty } = around(was, true);
      if (!empty && was.chosen < 0) return;
      log.push("paste a picture, and type abc before it is saved");
      await page.evaluate(() => R.picture(-1, 40));
      await page.keyboard.type("abc");
      await page.evaluate(() => R.arrived());
      await look();
      expect(was, [`${head}\ufffcabc${tail}`], letters, true);
      caret(was, [`${head}\ufffcabc`], true);
    },
    async drop() {
      const was = now;
      const line = random(now.lines.length);
      log.push(`drop a picture on ${line}`);
      await page.evaluate((line) => R.picture(line), line);
      await look();
      const without = (at) => { const all = letters(now.lines); return all.slice(0, at) + all.slice(at + "![photo](pictures/a.png)".length); };
      const end = letters([upTo(now)]).length + (now.chosen >= 0 && !now.from[1] ? "![photo](pictures/a.png)".length : 0);
      if (none(without(end - "![photo](pictures/a.png)".length)) !== none(letters(was.lines))) wrong(`a picture came, and it is\n${JSON.stringify(now.lines)}\nand was\n${JSON.stringify(was.lines)}`);
    },
    async correct() {
      const was = now;
      const { empty, head, tail } = around(was);
      if (empty || was.from[0] !== was.to[0] || was.chosen >= 0) return;
      const word = some(["right", "a\u030a", "it's"]);
      log.push(`correct to ${word}`);
      await page.evaluate((word) => R.correct(word), word);
      await look();
      expect(was, [head + word + tail]);
    },
    async cut() {
      const was = now;
      const { a, b, empty, head, tail } = around(was);
      if (empty) return;
      for (const word of tokens()) if (!(head + tail).includes(word)) moved.add(word); // pasted by the person, who may undo that
      log.push("cut");
      await page.evaluate(() => R.clip("cut"));
      await look();
      expect(was, [head + tail]);
      caret(was, [head], false, 0);
      if (a[0] !== b[0] && (was.kinds.includes("TABLE") || was.text.includes("***"))) return;
      log.push("and paste");
      await page.evaluate(() => R.clip("paste"));
      await look();
      if (none(letters(now.lines)) !== none(letters(was.lines))) wrong(`cut and pasted it is\n${JSON.stringify(now.lines)}\nand was\n${JSON.stringify(was.lines)}`);
    },
    async compose() {
      const was = now;
      const { head, tail } = around(was, true);
      const steps = some([["に", "にほ", "にほん"], ["h", "he", "hel"], ["´"], ["k", ""]]);
      const end = steps.at(-1) && some(["日本", "hello", "é"]);
      const during = seed % 2 === 0 && !random(3);
      log.push(`compose ${steps} ${end}${during ? ", and in the middle:" : ""}`);
      let word;
      for (const [i, text] of steps.entries()) {
        await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
        if (during && !i) word = await outside();
      }
      if (end) await cdp.send("Input.insertText", { text: end });
      await page.waitForTimeout(5);
      if (during) await page.evaluate(() => R.settled());
      await look();
      if (!during) return expect(was, [head + end + tail], letters, true), caret(was, [head + end], true, /^\ufffc?$/.test(head + tail) || head === "\ufffc" ? undefined : 0); // beside a picture that stands alone it gets a line
      const { before, after } = around(was, true);
      if (without(now.lines, word).replace(/ (?=[^ ]*$)/, "") !== letters([...before, head + end + tail, ...after]).replace(/ (?=[^ ]*$)/, "") && none(without(now.lines, word)) !== none(letters([...before, head + end + tail, ...after]))) wrong(`${word} came during a composition, and it is\n${JSON.stringify(now.lines)}\nand was\n${JSON.stringify(was.lines)}`);
      if (!now.lines.join("\n").includes(word) && !now.clashes.includes(word)) wrong(`${word} is gone`);
    },
    async outside() {
      const was = now;
      const word = await outside();
      await look();
      if (none(without(now.lines, word)) !== none(letters(was.lines))) wrong(`${word} came, and it is\n${JSON.stringify(now.lines)}\nand was\n${JSON.stringify(was.lines)}`);
      if (!now.lines.join("\n").includes(word) && !now.clashes.includes(word)) wrong(`${word} is gone`);
    },
    async undo() {
      const had = new Set([...tokens()].filter((word) => !moved.has(word)));
      const times = 1 + random(4);
      const was = now.text;
      log.push(`undo ${times}`);
      for (let i = 0; i < times; i++) await press("Control+z");
      await look();
      if (!(await page.evaluate(() => R.known()))) wrong("undo made a text that never was");
      for (const word of had) if (!tokens().has(word)) wrong(`undo took away ${word}`);
      log.push(`redo ${times}`);
      const before = now.text;
      for (let i = 0; i < times; i++) await press(random(2) ? "Control+y" : "Control+Shift+z");
      await look();
      // Empty lines between paragraphs may be fewer once others have written.
      const lines = (text) => (others ? text.replace(/(\r?\n)+/g, "\n") : text);
      if (before !== was && lines(now.text) !== lines(was) && !(behind && (await page.evaluate(() => R.known())))) wrong(`undo and redo made something else than\n${JSON.stringify(was)}`);
      if (behind || random(2)) return;
      behind = true;
      log.push(`undo ${times}`);
      for (let i = 0; i < times; i++) await press("Control+z");
      await look();
      if (now.text !== before) wrong("undo, redo and undo is not undo");
    },
    async look() {
      const key = some(["Control+b", "Control+i", "Control+e", "Tab", "Shift+Tab", "Control+Alt+1", "Control+Alt+0", "Control+Enter", "li", "check", "quote"]);
      const was = now;
      if (/Tab/.test(key) && !was.kinds[was.to[0]].match(/^LI/)) return;
      log.push(key);
      if (/^[a-z]/.test(key)) await page.evaluate((key) => R.act((ed) => ed.turn(key === "check" ? { type: "li", check: false } : { type: key })), key);
      else await press(key);
      if (/Tab/.test(key)) await page.focus(".ed"); // from the first letter of a list item it may lead out
      await look();
      const spaced = (l) => none(letters(l)); // a heading is one line
      if (spaced(now.lines) !== spaced(was.lines)) wrong(`only the look should change, but\n${JSON.stringify(was.lines)}\nis\n${JSON.stringify(now.lines)}`);
    },
    async save() {
      log.push("save");
      await page.evaluate(() => R.save());
    },
  };
  const move = async () => {
    if (!now.lines.length) return; // nothing but a line across the page
    const kind = random(10);
    if (kind < 4) {
      const at = [random(99), random(101) / 100];
      const to = kind < 2 ? at : random(2) ? [at[0], random(101) / 100] : [at[0] + random(3), random(101) / 100];
      const n = random(8) ? -1 : random(9);
      log.push(`choose ${at} ${n < 0 ? to : `picture ${n}`}`);
      await page.evaluate(([a, b, n]) => R.choose(a, b, n), [at, to, n]);
    } else if (kind < 5) {
      const line = random(99);
      const clicks = some([1, 2, 3, 3]);
      log.push(`${clicks} clicks on ${line}`);
      const [px, py] = await page.evaluate((line) => R.spot(line), line);
      await page.mouse.click(px, py, { clickCount: clicks });
    } else if (kind < 6) {
      const at = await page.evaluate((n) => R.pictureAt(n), random(9));
      if (!at) return;
      log.push(`click on the picture before ${at.after}`);
      await page.mouse.click(at.x, at.y);
      now = await page.evaluate(() => R.state());
      if (now.chosen >= 0 ? now.chosen !== at.after[0] : String(now.from) !== String(at.after) || String(now.to) !== String(at.after)) wrong(`the caret is at ${now.from} ${now.to}`);
    } else if (kind < 9) {
      const was = now;
      const key = some(["Home", "End", "ArrowLeft", "ArrowRight", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "ArrowUp", "ArrowDown", "Control+Home", "Control+End", "Shift+ArrowRight", "Shift+ArrowLeft", "Shift+ArrowDown", "Shift+End", "Shift+Home", "Control+Shift+ArrowRight", "Control+a"]);
      log.push(key);
      await press(key);
      now = await page.evaluate(() => R.state());
      if (now.problems.length) wrong(now.problems.join("\n"));
      const [at, before] = [now.from, was.chosen >= 0 ? [was.chosen, 0] : was.from]; // from a chosen picture it is one step
      const last = was.lines.length - 1;
      const single = String(was.from) === String(was.to) || was.chosen >= 0;
      const far = at && at[0] - before[0];
      if (key === "Control+Home" && (at[0] || (at[1] && now.chosen))) wrong(`the caret is at ${at}`);
      if (key === "Control+End" && (at[0] !== last || (at[1] !== now.lines[last].length && now.chosen < 0))) wrong(`the caret is at ${at} and not at the end`);
      if (single && now.lines.length === was.lines.length && ((key === "ArrowRight" && (far < 0 || far > 1)) || (key === "ArrowLeft" && (far > 0 || far < -1)))) wrong(`the caret went from ${before} to ${at}`);
      // Nobody can pass a picture without choosing it.
      const next = before[0] + (/Right|Down/.test(key) ? 1 : -1);
      const passed = Math.min(before[0], at[0]) < next && next < Math.max(before[0], at[0]) && was.lines[next] === "\ufffc" && !was.kinds[next].match(/TABLE|PRE/);
      if (single && /^Arrow/.test(key) && passed) wrong(`the caret went past a picture, from ${before} to ${at}`);
    } else return;
    now = await page.evaluate(() => R.state());
    if ((!now.from || !now.to) && now.lines.length) {
      log.push("choose the first line");
      await page.evaluate(() => R.choose([0, 0], [0, 0]));
      now = await page.evaluate(() => R.state());
    }
  };
  const often = ["type", "type", "type", "type", "type", "erase", "erase", "erase", "enter", "enter", "paste", "picture", "picture", "late", "drop", "cut", "correct", "compose", "outside", "undo", "look", "save"];
  for (let i = 0; i < ACTIONS; i++) {
    await move();
    if (!now.from || !now.to) break; // nothing but a line
    const act = some(often);
    if (act === "outside" && seed % 2) continue; // every other round nobody else is there, and everything can be undone
    const was = now.text;
    await actions[act]();
    if (act !== "undo" && act !== "outside" && now.text !== was) behind = false;
    count++;
    if ((!now.from || !now.to) && now.lines.length) {
      log.push("choose the first line");
      await page.evaluate(() => R.choose([0, 0], [0, 0]));
      now = await page.evaluate(() => R.state());
    }
  }
  const file = await page.evaluate(() => R.settled());
  await look();
  const lines = (t) => t.replace(/\r?\n(\s*\r?\n)*/g, "\n"); // empty lines are only here
  if (lines(file) !== lines(now.text)) wrong(`the file is ${JSON.stringify(file)}`);
  if (!others) assert.equal(await page.evaluate(() => R.undoAll()), began, `round ${seed}: undoing it all\n${log.join("\n")}`);
}

test(`${ROUNDS} rounds of random writing, seed ${SEED}`, async () => {
  const faults = [];
  let next = Number(process.env.FROM ?? 0);
  await Promise.all(
    pages.map(async (on) => {
      while (next < ROUNDS && faults.length <= Number(process.env.FAULTS ?? 0)) {
        try {
          await round(SEED * 100000 + next++, on);
        } catch (e) {
          faults.push(e.message);
          if (process.env.SHOW) console.log(e.code ? e.message : e.stack);
        }
      }
    }),
  );
  console.log(`${count} actions in ${ROUNDS} rounds`);
  assert.equal(faults.length, 0, faults.join("\n\n----------------\n\n"));
});
