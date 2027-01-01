import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { load } from "./load.mjs";

const { parse, stringify, runs, inline, farIn, make, reshape, source, textOf: read, withText: put } = await load("write/md.ts");
const { merge } = await load("write/versions.ts");
const odd = readFileSync("tests/odd.txt", "utf8").replace(/\r\n/g, "\n");

test("italic beside bold in the middle of a word is written and read, and as others read it", () => {
  for (const [some, want] of [
    [[{ t: "x" }, { t: "a", i: "*" }, { t: "b", b: "**" }, { t: "y" }], "x*a***b**y"],
    [[{ t: "x" }, { t: "a", b: "**" }, { t: "b", i: "*" }, { t: "y" }], "x**a***b*y"],
    [[{ t: "x" }, { t: "a", b: "**", i: "*" }, { t: " b", i: "*" }, { t: "y" }], "x***a** b*y"],
    [[{ t: "a ", b: "**" }, { t: "b", b: "**", i: "*" }], "**a *b***"],
  ]) {
    assert.equal(inline(some, "p"), want);
    assert.deepEqual(runs(want, "p").map(({ t, b, i }) => [t, !!b, !!i]), some.map(({ t, b, i }) => [t, !!b, !!i]));
  }
});

/** How many texts in it cannot be written back exactly, and are shown as their source. */
function lossy(src) {
  const d = parse(src);
  assert.equal(stringify(d), src);
  const texts = d.blocks.flatMap((b) => (b.type === "hr" ? [] : b.rows ? b.rows.flatMap((r) => r.cells.map((c) => [c.text, "cell"])) : [[b.text, b.type]]));
  return texts.filter(([t, kind]) => inline(runs(t, kind, d.eol), kind, d.eol) !== t).length;
}

test("odd files are split and joined without a changed byte", () => {
  const mixed = odd.replace(/\n/g, (_, i) => (i % 3 ? "\n" : "\r\n"));
  for (const src of [odd, odd.replace(/\n/g, "\r\n"), `\uFEFF${odd}`, mixed]) assert.equal(lossy(src), 0);
  const small = ["", "\n", "\n\n", "a", "a\n", "---\nx: 1\n---", "---\nx: 1\n---\n", "---\n", "# ", "#", "```", "```\n", "```\n```", "```\na", "- ", "-", "|", "|a|\n|-|", "> ", "\t", "a\n---", "a\n===\n", "* * *\n", "***bold***", "a **b", "[[x]]\n\n\n\n"];
  small.forEach(lossy);
});

test("20,000 random mixtures come back as they were", () => {
  let seed = 7;
  const random = (k) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >>> 8) % k;
  const bits = ["\n", "\n\n", "\r\n", "- ", "* ", "1. ", "  ", "    ", "\t", "# ", "> ", "|", "---", "```", "**", "*", "_", "__", "~~", "`", "[[a]]", "[x](y)", "\\", "&amp;", "å", "word", " ", "::", "<b>", "===", "[ ] ", "![a](b)"];
  for (let k = 0; k < 20000; k++) {
    let s = "";
    for (let j = random(24); j >= 0; j--) s += bits[random(bits.length)];
    assert.equal(stringify(parse(s)), s, JSON.stringify(s));
  }
});

const words = (rs) => rs.map((r) => r.t).join("");
test("20,000 random texts with any marks, in every kind of block, are read back with every letter", () => {
  let seed = 5;
  const random = (k) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >>> 8) % k;
  const bits = ["a", "b", "å", "a\u030a", "👩‍👩‍👧", "\u200b", "\ufeff", " ", " ", "  ", "    ", "\t", "\n", "\n", "*", "**", "_", "`", "``", "```", "~~", "~~~", "[", "]", "]]", "[[", "|", "\\", "&amp;", "&", "<b>", "#", " #", "---", "- ", "1. ", "[ ] ", "[x]: ", "> ", "$", "===", "--- | ---", "a | b", "\u00a0", "(", ")", "!"];
  const lines = (s) => s.split("\n").map((l) => l.trim()).filter(Boolean).join("\n");
  for (let k = 0; k < 20000; k++) {
    const eol = random(3) ? "\n" : "\r\n";
    const type = ["p", "p", "h", "li", "li", "quote", "code", "cell"][random(8)];
    const rs = Array.from({ length: 1 + random(7) }, () => ({
      t: Array.from({ length: 1 + random(4) }, () => bits[random(bits.length)]).join(""),
      ...(!random(4) && { b: "**" }), ...(!random(5) && { i: "*" }), ...(!random(8) && { s: "~~" }), ...(!random(5) && { c: "`" }), ...(!random(8) && { a: "(https://a.b)" }), ...(!random(8) && { w: "Note" }),
    }));
    const as = type === "code" ? [{ t: words(rs) }] : rs;
    // As others may write it, or as Minna does.
    const other = { cell: ["|a|b|\n|-|-|"], h: ["a\n===", "a b\n---", "## a ##"], li: ["3) a", "* [X] a", "+   a"], code: ["~~~js\na\n~~~", "````\na\n````"], quote: [">a"] }[type];
    const old = other && (type === "cell" || !random(3)) ? parse(other[random(other.length)].replace(/\n/g, eol)).blocks[0] : make({ type, check: random(2) ? undefined : false, eol });
    const b = put(old, 0, as, eol);
    const say = JSON.stringify({ type, eol, rs, file: source(b) });
    const want = type === "h" || type === "cell" ? words(rs).replace(/\n/g, " ") : words(rs);
    assert.equal(words(read(b, 0, eol)), want, say);
    const text = b.rows ? b.rows[0].cells[0].text : b.text;
    assert.equal(inline(runs(text, type, eol, farIn(b)), type, eol, farIn(b)), text, say);
    const beside = [make({ type: "p", rs: [{ t: "x | y" }] }), make({ type: "li", rs: [{ t: "- | -" }] })];
    const file = stringify({ front: "", blocks: [beside[0], b, beside[1]], end: "", eol });
    const back = parse(file);
    assert.equal(stringify(back), file);
    assert.equal(words(read(back.blocks[0])), "x | y", say);
    assert.equal(words(read(back.blocks.at(-1))), "- | -", say);
    const now = back.blocks.slice(1, -1);
    if (!lines(want) && type === "p") continue;
    assert.equal(now[0].type, old.type, say);
    if (type === "cell") assert.equal(words(read(now[0], 1)), "b", say);
    if (type === "cell") assert.equal(words(read(now[0], 0)).trim(), want.trim(), say);
    else if (type === "code") assert.equal(words(read(now[0], 0, eol)), want, say);
    else {
      assert.equal(now[0].check, b.check, say);
      assert.equal(lines(now.map((x) => words(read(x, 0, eol))).join("\n")), lines(want), say);
    }
  }
});

const text = (...p) => `${p.join("\n\n")}\n`;
test("both sides' paragraphs are kept", () => {
  assert.deepEqual(merge(text("a", "b", "c"), text("a", "B", "c"), text("a", "b", "c", "d")), { text: text("a", "B", "c", "d"), clashes: [] });
  assert.deepEqual(merge(text("a", "b", "c"), text("a", "b", "x", "c"), text("z", "a", "b", "c")), { text: text("z", "a", "b", "x", "c"), clashes: [] });
  assert.equal(merge("---\na: 1\n---\nx\n", "---\na: 1\n---\nx y\n", "---\na: 2\n---\nx\n").text, "---\na: 2\n---\nx y\n");
  assert.deepEqual(merge("a", "a", "b"), { text: "b", clashes: [] });
});
test("the same paragraph changed twice: mine stays, theirs is told, and what was beside it is taken in", () => {
  const { text: out, clashes } = merge(text("a", "b", "c"), text("a", "mine", "c"), text("A", "theirs", "C"));
  assert.equal(out, text("A", "mine", "C"));
  assert.deepEqual(clashes, [{ mine: "mine", theirs: "theirs", at: 1 }]);
  assert.deepEqual(merge(text("a", "b"), text("a", "mine"), text("a")).clashes, [{ mine: "mine", theirs: "", at: 1 }]);
});
test("nothing that either side wrote is lost, in 3,000 random merges", () => {
  let seed = 3;
  const random = (k) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >>> 8) % k;
  for (let k = 0; k < 3000; k++) {
    let n = 0;
    const edit = (who, p) => p.flatMap((x) => [[x], [x], [x], [`${who}${n++}`], [], [x, `${who}${n++}`]][random(6)]);
    const base = Array.from({ length: 1 + random(7) }, (_, i) => `p${i}`);
    const [mine, theirs] = [edit("m", base), edit("t", base)];
    const r = merge(text(...base), text(...mine), text(...theirs));
    const all = r.text + r.clashes.map((c) => c.theirs).join("\n");
    for (const p of [...mine, ...theirs]) if (/^[mt]/.test(p)) assert.ok(all.split(/\n+/).includes(p), `${p} of ${JSON.stringify({ base, mine, theirs, r })}`);
  }
});

test("rows and columns of a table", () => {
  const table = parse("a | b\n:--|--:\n1 | 2").blocks[0];
  const next = (...args) => source(reshape(table, ...args));
  assert.equal(next("row", 1, true), "a | b\n:--|--:\n|  |  |\n1 | 2");
  assert.equal(next("row", 1, false), "a | b\n:--|--:");
  assert.equal(next("column", 1, true), "| a |  | b |\n| :-- | --- | --: |\n| 1 |  | 2 |");
  assert.equal(next("column", 0, false), "| b |\n| --: |\n| 2 |");
  assert.equal(reshape(table, "row", 0, false), null);
  const piped = parse("| a | b |\n|---|---|\n| 1 | 2 |").blocks[0];
  assert.equal(source(reshape(piped, "row", 2, true)), "| a | b |\n|---|---|\n| 1 | 2 |\n|  |  |");
});

test("a link shows its other name, or without one the name of the note without its folders, and is written as it was", () => {
  for (const [file, shown] of [
    ["[[Lena]]", "Lena"],
    ["[[Lena|her]]", "her"],
    ["[[The house/Boiler service]]", "Boiler service"],
    ["[[The house/Boiler service|Boiler service]]", "Boiler service"],
    ["[[The house/Boiler service|The house/Boiler service]]", "The house/Boiler service"],
    ["[[Lena|Lena]]", "Lena"],
    ["[[a/b#one/two]]", "b#one/two"],
    ["[[a/]]", "a/"],
    ["[[https://a.se/b]]", "https://a.se/b"],
  ])
    for (const kind of ["p", "h", "li", "cell"]) {
      assert.equal(words(runs(file, kind)), shown, file);
      assert.equal(inline(runs(file, kind), kind), file);
    }
  // Another name is written as soon as it is another, and what somebody chose to call it is kept.
  const typed = (file, t) => inline(runs(file, "p").map((r) => ({ ...r, t })), "p");
  assert.equal(typed("[[a/b]]", "bc"), "[[a/b|bc]]");
  assert.equal(typed("[[b|b]]", "bc"), "[[b|bc]]");
  assert.equal(inline([{ t: "b", w: "a/b" }], "p"), "[[a/b|b]]");
  assert.equal(inline([{ t: "a/b", w: "a/b" }], "p"), "[[a/b|a/b]]");
});

test("hostile text takes no time: nothing in it is looked for again from each place where it could begin", () => {
  const long = (some) => (size) => some.repeat(Math.ceil(size / some.length));
  const ticks = (size) => {
    let s = "";
    for (let i = 1; s.length < size; i++) s += "`".repeat(i) + " x ";
    return s;
  };
  // Marks that never end show in a short text. What only looks for a bracket is quick, and shows in a long one.
  const texts = { 10_000: {}, 100_000: { ticks, spaces: (size) => `**a${" ".repeat(size)}b**` } };
  for (const bit of ["*a ", "**a ", "`x` **y ", "_a ", "**a *b _c `", "\\*\\", "*a **b ", "x ***a "]) texts[10_000][bit] = long(bit);
  for (const bit of ["`a ", "[a", "[[a", "[a](b", "` x", "`", "[[", "[[a|", "![", "![](", "*", "#"]) texts[100_000][bit] = long(bit);
  const time = (text) => {
    const from = performance.now();
    assert.ok(runs(text, "p").length);
    assert.ok(inline([{ t: text }], "p").length >= text.length);
    parse(`|${text}\\\n|--|\n|${text}\\`);
    return performance.now() - from;
  };
  // Compared with plain words, since the computer may be slow or busy. What looks through the rest from each place takes hundreds of times as long.
  for (const size of [10_000, 100_000]) {
    const words = Math.min(...Array.from({ length: 9 }, () => time(long("a ")(size))));
    for (const [name, of] of Object.entries(texts[size])) {
      let least = time(of(size));
      for (let i = 0; i < 4 && least > 60 * words && least < 2000 * words; i++) least = Math.min(least, time(of(size)));
      assert.ok(least < 60 * words, `${name}: ${least.toFixed()} ms, and plain words ${words.toFixed(1)} ms`);
    }
  }
});

test("code ends at as many ticks as it began with, in the same line", () => {
  const code = (text) => runs(text, "p").filter((r) => r.c).map((r) => [r.c, r.t]);
  assert.deepEqual(code("`a` ``b`c`` `d\n` ```e``"), [["`", "a"], ["``", "b`c"], ["``", "e"]]);
  assert.deepEqual(code("\\`a` b"), []);
});
