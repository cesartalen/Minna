import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const { core } = await load("core.ts");
const folder = await load("notes.svelte.ts");

test("what is told while the start is on its way is newer than the start", async () => {
  const run = {};
  const answer = await core.start();
  core.on = (event, then) => void (run[event] = then);
  core.start = async () => {
    run.status({ phase: "ready", done: 5000, total: 5000 });
    return { ...answer, status: { phase: "reading", done: 10, total: 5000 } };
  };
  await folder.open(() => {});
  assert.equal(folder.notes.status.phase, "ready");
});
