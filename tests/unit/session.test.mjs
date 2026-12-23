import assert from "node:assert/strict";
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
  assert.deepEqual(replay(some).a, answer(answer(answer(undefined, true, T), true, T + 5 * DAY), false, T + 30 * DAY));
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
