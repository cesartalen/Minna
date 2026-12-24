import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

globalThis.addEventListener ??= () => {};
const { core } = await load("core.ts");
const { app, change, first, follow, keep, open } = await load("state.svelte.ts");
const part = (id) => ({ id, title: id, folders: [id], about: "", form: "", why: "", lang: "" });
const rest = { ...part("rest"), folders: ["*"] };
const shown = () => JSON.stringify(app.arrangement.pages[0].root).match(/"part":"\w+"/g).map((p) => p.slice(8, -1));

test("the first day's page follows the parts until somebody has arranged something", async () => {
  const written = [];
  core.settings = async () => ({});
  core.setSetting = async (_, key) => void written.push(key);
  await open([rest]);
  follow([part("garden"), part("work"), rest]);
  assert.deepEqual(shown(), ["garden", "work", "rest"]);
  await keep();
  assert.deepEqual([...new Set(written)], ["remembered"], "it is made again at the next start");
  assert.deepEqual(first([part("a")]).pages, first([part("a")]).pages, "with the same names");
  change("Another hue", (draft) => void (draft.look.hue = 10));
  follow([part("garden")]);
  assert.deepEqual(shown(), ["garden", "work", "rest"]);
  await keep();
  assert.deepEqual([...new Set(written)].sort(), ["arrangement", "remembered", "steps", "undone"]);
});

test("a new part comes last on the first day's page, and never pushes one away, also after a new start", async () => {
  let kept = {};
  core.settings = async () => structuredClone(kept);
  core.setSetting = async (_, key, value) => void (kept = { ...kept, [key]: structuredClone(value) });
  const two = [part("house"), part("work"), rest];
  await open(two);
  assert.deepEqual(shown(), ["house", "work", "rest"]);
  await keep();
  await open([part("garden"), ...two]); // made while Minna was closed
  assert.deepEqual(shown(), ["house", "work", "garden", "rest"]);
  follow([part("apples"), part("garden"), ...two]);
  assert.deepEqual(shown(), ["house", "work", "garden", "apples", "rest"]);
  follow([part("aaa"), part("apples"), part("garden"), ...two]);
  assert.deepEqual(shown(), ["house", "work", "garden", "apples", "rest"]);
  follow([part("aaa"), part("apples"), part("garden"), part("work"), rest]);
  assert.deepEqual(shown(), ["work", "garden", "apples", "aaa", "rest"]);
});
