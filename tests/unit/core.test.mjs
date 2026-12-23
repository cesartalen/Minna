import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const sent = [];
let answer = () => ({});
globalThis.isTauri = true;
globalThis.window = { __TAURI_INTERNALS__: { transformCallback: () => 1, invoke: async (command, args) => (sent.push([command, args]), answer()) } };
const { core } = await load("core.ts");

test("half an emoji does not stop a text from being saved", async () => {
  const half = "😀".slice(0, 1);
  await core.write("a", 1, `one ${half} 😀`);
  await core.setSetting("app", "draft", { texts: [half, 1, null] });
  await core.search(half);
  assert.deepEqual(sent, [
    ["write", { id: "a", base: 1, text: "one \ufffd 😀" }],
    ["set_setting", { owner: "app", key: "draft", value: { texts: ["\ufffd", 1, null] } }],
    ["search", { query: "\ufffd" }],
  ]);
});

test("every error is a CoreError", async () => {
  answer = () => Promise.reject("invalid args");
  await assert.rejects(core.write("a", 1, ""), { code: "inside", message: "invalid args" });
  answer = () => Promise.reject({ code: "busy", message: "held", id: "a" });
  await assert.rejects(core.read(["a"]), { code: "busy", message: "held", id: "a" });
});
