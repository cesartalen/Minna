import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const { demo } = await load("core-demo.ts");
const boiler = "The house/Boiler service";
const one = async (id) => (await demo.read([id]))[0];

test("has everything prototype 32 shows", async () => {
  const { notes, parts } = await demo.start();
  assert.equal(notes.filter((n) => n.kind === "news").length, 6);
  assert.equal(notes.filter((n) => n.kind === "day").length, 15);
  assert.equal(notes.filter((n) => n.span).length, 3);
  assert.deepEqual(parts.list.map((p) => `${p.id} ${p.form}`), ["news newspaper", "italian phrasebook", "diary year", "house list", "rest list", "lisbon year"]);
  const questions = await demo.questions();
  assert.equal(questions.filter((q) => q.kind === "pair").length, 20);
  assert.equal(questions.filter((q) => q.kind === "asked").length, 14);
  assert.equal((await demo.index()).list.length, 66);
  const { list } = await demo.changes(0, "outside");
  assert.deepEqual(list.map((c) => c.kind), ["edited", "new", "edited", "removed"]);
  for (const c of list) for (const p of c.pieces) assert.equal((await one(c.note)).text.slice(...p.at), p.after);
});

test("finds by words, by the index and with a typing error", async () => {
  assert.equal((await demo.search("boiler")).hits[0].note, boiler);
  const heating = await demo.search("heating man");
  assert.deepEqual(heating.via.see, ["Lena", "Boiler"]);
  assert.ok(heating.hits.some((h) => h.note === boiler));
  const walks = await demo.search("walk"); // both in the text: the newest first
  assert.deepEqual([walks.total, ...walks.hits.map((h) => h.note)], [2, "Sleep and health/Exercises for my back", "Diary/2026-01-11"]);
  const typo = await demo.search("biler");
  assert.equal(typo.loose, true);
  assert.equal(typo.hits[0].note, boiler);
  for (const h of heating.hits) for (const [from, to] of h.marks) assert.match(h.text.slice(from, to), /lena|boiler/i);
  const [lisbon] = await demo.gather(["Lisbon"]);
  assert.deepEqual(lisbon.core, ["People and places/A week in Lisbon"]);
  assert.ok(lisbon.rest.includes("Diary/2026-07-05"));
});

test("finds by sentences and times, and says why, as the core does", async () => {
  const notes = async (q) => (await demo.search(q)).hits.map((h) => h.note);
  const found = await notes("boiler");
  for (const q of ["what did I write about the boiler", "find boiler", "about the boiler"]) assert.deepEqual(await notes(q), found);
  assert.ok(!found.includes("People and places/Books people recommended"));
  const { hits } = await demo.search("july");
  assert.deepEqual(hits.slice(0, 2).map((h) => h.note), ["Diary/2026-07-05", "Diary/2026-07-02"]);
  assert.match(hits[1].text, /^2 July 2026: Took the ferry/);
  assert.equal((await notes("14 october"))[0], "Diary/2026-10-14");
  const [note] = (await demo.start()).notes.filter((n) => n.kind === "note" && !("date" in n.meta) && !/^\d{4}-/.test(n.id.split("/").pop()));
  assert.equal((await notes(note.date.slice(0, 7).replace(/(.*)-(.*)/, (_, y, m) => `${new Date(`${y}-${m}-01`).toLocaleDateString("en", { month: "long" })} ${y}`))).includes(note.id), true, "by the day it shows");
  for (const q of ["boiler", "tides", "river", "coffee"]) for (const h of (await demo.search(q)).hits) assert.doesNotMatch(h.text, /\]\(|\[\[|\*\*/);
});

test("tells before it answers, and refuses a stale base", async () => {
  const seen = [];
  const off = demo.on("changed", (c) => seen.push(c.seq));
  const { head, text } = await one(boiler);
  const saved = await demo.write(boiler, head, `${text}\nMore.\n`);
  assert.equal(seen.at(-1), saved.seq);
  const late = await demo.write(boiler, head, "lost?");
  assert.deepEqual([late.ok, late.text], [false, `${text}\nMore.\n`]);
  const again = await demo.write(boiler, saved.head, `${text}\nMore again.\n`, saved.change);
  assert.equal(again.change, saved.change, "one sitting is one change");
  const undone = await demo.undo([saved.change]);
  assert.equal((await one(boiler)).text, text);
  await demo.undo([undone.done[0].by]);
  assert.equal((await one(boiler)).text, `${text}\nMore again.\n`);
  off();
});

test("undoes each kind of change, both ways", async () => {
  const { note, before } = { note: "Learning Italian/False friends", before: (await one("Learning Italian/False friends")).text };
  const list = (await demo.changes(0, "outside")).list.filter((c) => c.note !== boiler);
  const undone = await demo.undo(list.map((c) => c.id));
  assert.equal(undone.refused.length, 0);
  assert.doesNotMatch((await one(note)).text, /Burro/);
  assert.match((await one("inbox/Burro")).text, /Burro/);
  assert.equal(await one("People and places/Books people recommended"), null);
  await demo.undo(undone.done.map((d) => d.by));
  assert.equal((await one(note)).text, before);
  assert.equal(await one("inbox/Burro"), null);
  assert.ok(await one("People and places/Books people recommended"));
  assert.ok((await demo.changes(0, "outside")).list.every((c) => !c.undone));
});

test("undoes what others did beside one's own words, and refuses in the same paragraph", async () => {
  const change = (await demo.changes(0, "outside")).list.find((c) => c.id === "2"); // the boiler, written in above
  const { text } = await one(boiler);
  const { done } = await demo.undo(["2"]);
  const after = (await one(boiler)).text;
  assert.match(after, /More again\.\n$/);
  assert.ok(text.includes(change.pieces[0].after) && !after.includes(change.pieces[0].after));
  await demo.undo([done[0].by]);
  const now = await one(boiler);
  assert.equal(now.text, text);
  const saved = await demo.write(boiler, now.head, text.replace(change.pieces[0].after, `${change.pieces[0].after} Mine.`));
  const { refused, done: none } = await demo.undo(["2"]);
  assert.deepEqual([none.length, refused[0].why], [0, "touched"]);
  await demo.undo([saved.change]);
});

test("creates, renames, removes and brings back", async () => {
  const made = await demo.create("inbox", "A new thing\n\nWith text.");
  assert.equal(made.id, "inbox/A new thing");
  const moved = await demo.rename(made.id, "The house/A new thing");
  const { head } = await one(moved.id);
  const gone = await demo.remove(moved.id, head);
  assert.equal(await one(moved.id), null);
  await demo.undo([gone.change]);
  assert.match((await one(moved.id)).text, /With text/);
  await demo.undo([moved.change]);
  assert.ok(await one(made.id));
});
