import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

globalThis.addEventListener ??= () => {};
const { core } = await load("core.ts");
const { app, change, first, follow, keep, open } = await load("state.svelte.ts");
const part = (id) => ({ id, title: id, folders: [id], about: "", form: "", why: "", lang: "" });
const shown = () => JSON.stringify(app.arrangement.pages[0].root).match(/"part":"\w+"/g).map((p) => p.slice(8, -1));

test("the first day's page follows the parts until somebody has arranged something", async () => {
  const written = [];
  core.settings = async () => ({});
  core.setSetting = async (_, key) => void written.push(key);
  await open([part("rest")]);
  follow([part("garden"), part("work"), part("rest")]);
  assert.deepEqual(shown(), ["garden", "work", "rest"]);
  await keep();
  assert.deepEqual(written, [], "it is made again at the next start");
  assert.deepEqual(first([part("a")]).pages, first([part("a")]).pages, "with the same names");
  change("Another hue", (draft) => void (draft.look.hue = 10));
  follow([part("garden")]);
  assert.deepEqual(shown(), ["garden", "work", "rest"]);
  await keep();
  assert.deepEqual(written.sort(), ["arrangement", "steps", "undone"]);
});
