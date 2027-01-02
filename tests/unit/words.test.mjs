import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const w = await load("forms/words.ts");
const note = (more) => ({ title: "A title", date: "2026-03-01", gist: "", start: "", words: 0, picture: null, ...more });

test("what is said about a note never ends in the middle of a sentence", () => {
  const cut = "First things first. Then more. " + "And so on ".repeat(17);
  assert.equal(w.said(note({ start: cut })), "First things first.");
  assert.equal(w.said(note({ start: cut, gist: "In short" })), "In short");
  assert.equal(w.more(note({ start: cut })), "Then more.");
  assert.equal(w.more(note({ start: cut, gist: "In short" })), "First things first. Then more.");
  assert.equal(w.more(note({ start: "Only this" })), "");
});

test("prose has the text and none of the marks", () => {
  const text = `---\ndate: 2026-03-01\n---\n# A title\n\nOne **bold** line\nand [[Food/When to salt]] or [this](http://x.y).\n\n![](a.svg)\n\nQ: Why?\nA: Because.\n\nil pane :: the bread\n\n- [ ] milk\n- _eggs_\n\n> 2 * 3 * 4`;
  assert.deepEqual(w.prose(text), ["One bold line and When to salt or this.", "milk", "eggs", "2 * 3 * 4"]);
  assert.deepEqual(w.prose(""), []);
});

test("inline pictures keep their labels without an exclamation mark", () => {
  assert.deepEqual(w.prose("Look ![a cat](cat.png) here."), ["Look a cat here."]);
  assert.deepEqual(w.prose("Look ![[Animals/Cat|a cat]] here."), ["Look a cat here."]);
  assert.deepEqual(w.prose("Look [a cat](cat.md) here."), ["Look a cat here."]);
});

test("a title that is the first line is not told again", () => {
  const line = note({ title: "Walked in the snow", untitled: true });
  assert.deepEqual(w.told(line, "Walked in the snow"), []);
  assert.deepEqual(w.told(line, "Walked in the **snow**\nto the lake.\n\nCold."), ["to the lake.", "Cold."]);
  assert.deepEqual(w.told(note({ title: "Snow" }), "# Snow\n\nSnow again."), ["Snow again."]);
});

test("an opening is whole paragraphs, and at least one", () => {
  assert.deepEqual(w.opening(["a b c", "d e", "f"], 5), { some: ["a b c", "d e"], all: false });
  assert.deepEqual(w.opening(["a b c"], 1), { some: ["a b c"], all: true });
});

test("conversations belong to the heading above them", () => {
  const talk = w.talks("## At the café\n\n> **Anna:** Ciao.\n> **You:** Buongiorno.\n\n> only a quotation\n");
  assert.deepEqual(talk, { "At the café": [{ who: "Anna", text: "Ciao.", me: false }, { who: "You", text: "Buongiorno.", me: true }] });
});

test("the lead is the newest with enough to say", () => {
  const short = note({ words: 5 });
  const long = note({ words: 90, date: "2026-02-01" });
  const drawn = note({ words: 60, date: "2026-02-01", picture: {} });
  assert.equal(w.lead([short, long, drawn]), drawn);
  assert.equal(w.lead([short, note({ words: 4 })]), short);
  assert.equal(w.lead([]), undefined);
});

test("landmarks lie in their year, and their names never on each other", () => {
  const lands = [["Moving house", "2025-11-01", "2026-02-01"], ["Kitchen", "2026-02-02", "2026-03-01"], ["Italian", "2026-11-28", null]].map(([title, from, to]) => note({ title, span: { from, to } }));
  const all = w.marks(lands, "2026", "2026-12-22", 1000);
  assert.deepEqual(all.map((m) => m.label), ["start", "", "start"]);
  assert.ok(all.every((m) => m.left >= 0 && m.left + m.width <= 100));
  assert.deepEqual(w.marks(lands, "2024", "2026-12-22", 1000), []);
  assert.equal(w.marks(lands, "2026", "2026-12-22", 300).at(-1).label, "end");
});

test("a long word is broken between syllables, never with fewer than three letters alone", () => {
  const parts = (word, letters) => w.soft(word, letters).split("\u00AD");
  assert.deepEqual(parts("Donaudampfschifffahrt"), ["Donau", "dampf", "schiff", "fahrt"]);
  for (const word of ["Vaccinationsbescheinigungen", "Bostadsrättsföreningens", "incomprehensibilities", "Straßenbahnhaltestelle"]) assert.ok(parts(word).length > 3 && parts(word).every((p) => p.length > 2), parts(word).join("-"));
  assert.deepEqual(parts("responsibility"), ["responsibility"]);
  assert.deepEqual(parts("A sentence of many short words stays"), ["A sentence of many short words stays"]);
});

test("the index uses one whole letter even when a capital expands", () => {
  assert.equal(w.letter("ßeta"), "S");
  assert.equal(w.letter("𠮷野家"), "𠮷");
  assert.equal(w.letter("Åre"), "A");
  assert.equal(w.letter("한국"), "ㅎ");
});

test("the index is in order, whatever a title begins with", () => {
  assert.deepEqual(w.alphabetical(["Tram", "🏡 Tea house", "Bee", "Åre", "“Apple”", "한국"], (x) => x), [["A", ["“Apple”", "Åre"]], ["B", ["Bee"]], ["T", ["🏡 Tea house", "Tram"]], ["ㅎ", ["한국"]]]);
});

test("headlines get room for what reaches above our letters", () => {
  assert.deepEqual(["Åre", "Rain in Österlen", "東京", "كيف", "Café", "Rain"].map(w.reach), ["high", "high", "tall", "tall", undefined, undefined]);
});

test("letters, groups and pieces", () => {
  assert.deepEqual(["Årsta", "¿Qué?", "7 up", "…"].map(w.letter), ["A", "Q", "7", "#"]);
  assert.deepEqual(w.group([1, 2, 3], (n) => (n % 2 ? "odd" : "even")), [["odd", [1, 3]], ["even", [2]]]);
  assert.deepEqual(w.pieces([1, 2, 3], 2), [[1, 2], [3]]);
  assert.equal(w.soft("Donaudampfschiffahrt").replaceAll("\u00AD", ""), "Donaudampfschiffahrt");
  assert.equal(w.daysBetween("2026-03-01", "2026-02-27"), 2);
});
