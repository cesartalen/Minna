import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const { demo } = await load("core-demo.ts");
const boiler = "The house/Boiler service";
const one = async (id) => (await demo.read([id]))[0];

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

test("undoes what others did beside one's own words, and refuses in the same paragraph", async () => {
  const change = (await demo.changes(0, "outside")).list.find((c) => c.id === "2"); // the boiler
  const was = await one(boiler);
  const text = `${was.text}\nMore.\n`;
  await demo.write(boiler, was.head, text);
  const { done } = await demo.undo(["2"]);
  const after = (await one(boiler)).text;
  assert.match(after, /More\.\n$/);
  assert.ok(text.includes(change.pieces[0].after) && !after.includes(change.pieces[0].after));
  await demo.undo([done[0].by]);
  const now = await one(boiler);
  assert.equal(now.text, text);
  const saved = await demo.write(boiler, now.head, text.replace(change.pieces[0].after, `${change.pieces[0].after} Mine.`));
  const { refused, done: none } = await demo.undo(["2"]);
  assert.deepEqual([none.length, refused[0].why], [0, "touched"]);
  await demo.undo([saved.change]);
});

test("links in front matter are given to plugins as the core gives them", async () => {
  const { id } = await demo.create("", "---\na: [[X/Y]]\nb: ['[[X/Y]]', \"[[Z|z]]\", B]\nc:\n  - \"[[Y]]\"\n  - [[Z]]\nd: \"[[Y]]\"\n---\n# Links\n");
  const { meta } = (await demo.start()).notes.find((n) => n.id === id);
  assert.deepEqual([meta.a, meta.b, meta.c, meta.d], ["[[X/Y]]", ["X/Y", "Z", "B"], ["Y", "Z"], "Y"]);
});
