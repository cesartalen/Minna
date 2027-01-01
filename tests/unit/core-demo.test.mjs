import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const { demo } = await load("core-demo.ts");
const boiler = "The house/Boiler service";
const one = async (id) => (await demo.read([id]))[0];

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
