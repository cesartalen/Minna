import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const sent = [];
let answer = () => ({});
globalThis.isTauri = true;
globalThis.window = { __TAURI_INTERNALS__: { transformCallback: () => 1, invoke: async (command, args, options) => (sent.push(options ? [command, args, options] : [command, args]), answer()) } };
const { core } = await load("core.ts");

test("half an emoji does not stop a text from being saved", async () => {
  const half = "😀".slice(0, 1);
  await core.write("a", 1, `one ${half} 😀`, "7");
  await core.setSetting("app", "draft", { texts: [half, 1, null] });
  await core.search(half);
  assert.deepEqual(sent, [
    ["write", { id: "a", base: 1, text: "one \ufffd 😀", on: "7", by: undefined }],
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

test("a picture is sent as it is, with its note beside it", async () => {
  sent.length = 0;
  answer = () => "pictures/2026-12-23.png";
  const bytes = new Uint8Array([0x89, 0x50]);
  assert.equal(await core.savePicture("Diary/Café", bytes), "pictures/2026-12-23.png");
  assert.equal(sent[0][1], bytes);
  assert.deepEqual(sent[0][2], { headers: { note: "Diary%2FCaf%C3%A9" } });
});
