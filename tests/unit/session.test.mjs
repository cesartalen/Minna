import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { load } from "./load.mjs";

const { answer, deck, known, replay, wait } = await load("plugins/flashcards/session.ts");
const DAY = 864e5;
const T = new Date(2026, 11, 22, 21).getTime(); // late in the evening
const q = (id, note = id, kind = "asked") => ({ id, note, kind, front: id, back: "b" });
const log = (...entries) => entries.map(([q, ok, at], i) => ({ id: i + 1, at, data: { q, ok } }));
const ids = (list) => list.map((q) => q.id);

test("the same log gives the same cards", () => {
  const some = log(["a", true, T], ["b", false, T], ["a", true, T + 5 * DAY], ["a", false, T + 30 * DAY]);
  assert.deepEqual(replay(some), replay(structuredClone(some)));
  assert.deepEqual(replay(some).a, answer(answer(answer(undefined, true, T), true, T + 5 * DAY), false, T + 30 * DAY, 4));
});

test("an unknown or damaged entry is passed over", () => {
  const odd = [null, "x", 3, [], { q: "a" }, { q: 1, ok: true }, { q: "a", ok: "yes" }].map((data) => ({ id: 1, at: T, data }));
  assert.deepEqual(replay(odd), {});
});

test("what is known comes back later and later, what is missed comes back tomorrow", () => {
  let card, at = T;
  const days = [true, true, true, false, true].map((ok) => {
    card = answer(card, ok, at);
    at += card.days * DAY;
    return card.days;
  });
  assert.ok(days[0] < days[1] && days[1] < days[2], days.join());
  assert.equal(days[3], 1);
  assert.ok(days[4] >= 1);
});

test("at most five: the longest overdue first, then new ones, never one that rests", () => {
  const cards = replay(log(["late", false, T], ["later", false, T + DAY], ["resting", true, T + 9 * DAY]));
  const all = ["new1", "resting", "later", "new2", "late", "new3", "new4"].map((id) => q(id));
  assert.deepEqual(ids(deck(all, cards, T + 10 * DAY)), ["late", "later", "new1", "new2", "new3"]);
});

test("missed in the evening, asked in the morning", () => {
  const cards = replay(log(["a", false, T]));
  assert.deepEqual(deck([q("a")], cards, T + 2 * 36e5), []);
  assert.deepEqual(ids(deck([q("a")], cards, new Date(2026, 11, 23, 7).getTime())), ["a"]);
});

test("new ones come from as many notes as possible, and a note's own question gives way to written ones", () => {
  const all = [q("n own", "n", "note"), q("n1", "n"), q("n2", "n"), q("m own", "m", "note"), q("k1", "k")];
  assert.deepEqual(ids(deck(all, {}, T)), ["n1", "m own", "k1", "n2"]);
});

test("known grows with the answers, fades with time and stays from 0 to 1", () => {
  const once = answer(undefined, true, T);
  const twice = answer(once, true, T + 5 * DAY);
  assert.equal(known(answer(undefined, false, T), T), 0);
  assert.ok(known(once, T) > 0 && known(twice, T + 5 * DAY) > known(once, T));
  assert.ok(known(twice, T + 90 * DAY) < known(twice, T + 5 * DAY));
  let card = twice;
  for (let i = 0; i < 9; i++) card = answer(card, true, card.at + card.days * DAY);
  assert.ok(known(card, card.at) <= 1 && known(card, card.at) > 0.95);
});

test("a wait reads as a person would say it", () => {
  assert.deepEqual([1, 5, 44, 94, 298, 700].map(wait), ["Tomorrow", "In 5 days", "In 44 days", "In 3 months", "In 10 months", "In 2 years"]);
});

test("a corrected answer counts as if it had been right from the start, and nothing in the log is changed", () => {
  const more = (at, data) => ({ id: 9, at, data });
  const wrong = log(["a", true, T], ["b", true, T], ["a", false, T + 5 * DAY]);
  const right = log(["a", true, T], ["b", true, T], ["a", true, T + 5 * DAY]);
  assert.deepEqual(replay([...wrong, more(T + 6 * DAY, { q: "a", ok: true, instead: 3 })]), replay(right));
  assert.deepEqual(replay([...wrong, more(T, { q: "a", ok: true, instead: 3 }), more(T, { q: "a", ok: false, instead: 3 })]), replay(wrong), "the last word counts");
  assert.deepEqual(replay([...wrong, more(T, { q: "a", ok: false, instead: 2 }), more(T, { q: "a", ok: false, instead: 77 })]), replay(wrong), "of another question, or of nothing");
});

test("what was missed comes back the next day, however well it was known", () => {
  let card, at = T;
  for (let i = 0; i < 8; i++) at = (card = answer(card, true, at)).at + card.days * DAY;
  assert.equal(answer(card, false, at + 900 * DAY).days, 1);
});

test("what was answered while the clock was ahead is asked now, and not when that day comes", () => {
  const cards = replay(log(["a", true, T + 400 * DAY], ["b", true, T]));
  assert.deepEqual(ids(deck([q("a"), q("b")], cards, T + 36e5)), ["a"]);
  assert.ok(answer(cards.a, true, T + DAY).days >= 1);
});

test("the quiz uses nothing in the page but what any plugin is promised", () => {
  const promised = /What a plugin's views can count on[^]*?\*\//.exec(readFileSync("src/types.ts", "utf8"))[0];
  const quiz = readFileSync("src/plugins/flashcards/Quiz.svelte", "utf8");
  const [body, css] = [quiz.slice(0, quiz.indexOf("<style>")), quiz.slice(quiz.indexOf("<style>"))];
  for (const [, name] of css.matchAll(/var\((--[\w-]+)\)/g)) assert.ok(promised.includes(name) || body.includes(`style:${name}=`) || body.includes(`setProperty("${name}"`), name); // or its own
  for (const [, names] of body.matchAll(/class="([^"{]+)"/g))
    for (const name of names.split(" ")) assert.ok(new RegExp(`\\.${name}\\b`).test(css) || promised.includes(`.${name}`), name);
  assert.ok(!/Mona|Head\b|from "\.\.\/\.\.\/(?!types)/.test(quiz));
});

test("the example in types.ts is a plugin that runs in the browser's tests", () => {
  const example = readFileSync("src/types.ts", "utf8").replaceAll("\r\n", "\n").split("\n").map((line) => line.replace(/^ \*   /, "")).join("\n");
  assert.ok(example.includes(readFileSync("tests/plugins/hello/main.js", "utf8").replaceAll("\r\n", "\n").trim()));
});
