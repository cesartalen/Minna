import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const sent = [];
let answer = () => ({});
globalThis.isTauri = true;
globalThis.window = { __TAURI_INTERNALS__: { transformCallback: () => 1, invoke: async (command, args, options) => (sent.push(options ? [command, args, options] : [command, args]), answer()) } };
const { core } = await load("core.ts");

test("what one plugin asks for in a flood, to read or to write, does not reach the core all at once", async () => {
  const { as } = await load("who.ts");
  const was = answer;
  const ends = [];
  answer = () => new Promise((ok) => ends.push(ok));
  const before = sent.length;
  const all = [];
  as({ id: "a", listed: false }, () => { for (let i = 0; i < 300; i++) all.push(core.read(["a"])); });
  assert.equal(sent.length - before, 128);
  void core.read(["mine"]);
  assert.deepEqual(sent.at(-1), ["read", { ids: ["mine"] }], "Minna itself does not wait");
  answer = was;
  for (const end of ends) end({});
  await Promise.all(all);
  assert.equal(sent.length - before, 301);
  // Of what changes something one goes at a time, so what a person writes waits only for those that are let in.
  as({ id: "a", listed: false }, () => { for (let i = 0; i < 100; i++) all.push(core.write("a", 0, `${i}`)); });
  const mine = core.write("mine", 0, "typed");
  await mine;
  assert.ok(sent.filter(([, args]) => args.text && args.id === "a").length < 5);
  await Promise.all(all);
  sent.length = 0;
});

test("half an emoji does not stop a text from being saved", async () => {
  const half = "😀".slice(0, 1);
  await core.write("a", 1, `one ${half} 😀`, "7");
  await core.setSetting("app", "draft", { texts: [half, 1, null] });
  await core.search(half);
  assert.deepEqual(sent, [
    ["write", { id: "a", base: 1, text: "one \ufffd 😀", on: "7", by: undefined, draft: undefined }],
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

test("the page keeps its newest number when it is asked for many times at once", async () => {
  const answers = [];
  answer = () => new Promise((ok) => answers.push(ok));
  const all = [core.start(), core.start(), core.start()];
  for (const n of [1, 0, 2]) answers[n]({ page: n + 4, seq: 0 });
  await Promise.all(all);
  sent.length = 0;
  answer = () => 1;
  await core.program("lamp", "run/1", {});
  await core.socket({ id: "run/2" });
  await core.http({ id: "run/3" }, new Uint8Array());
  assert.deepEqual([sent[0][1].page, sent[1][1].page, JSON.parse(decodeURIComponent(sent[2][2].headers.ask)).page], [6, 6, 6]);
  // The last to be answered is an older one.
  answer = () => ({ page: 5, seq: 0 });
  await core.start();
  answer = () => 1;
  await core.socket({ id: "run/4" });
  assert.equal(sent.at(-1)[1].page, 6);
});

test("a save goes first, whatever else Minna is asked for", async () => {
  sent.length = 0;
  const ends = [];
  answer = () => (sent.at(-1)[0] === "write" ? { ok: true, head: 2, seq: 0 } : new Promise((ok) => ends.push(ok)));
  const flood = Array.from({ length: 500 }, (_, n) => core.search(`${n}`));
  // What is typed is kept first of all, also while a plugin asks for the same without end.
  const { as } = await load("who.ts");
  as({ id: "a", listed: false }, () => { for (let i = 0; i < 300; i++) flood.push(core.draft("a", null)); });
  const under = sent.length;
  void core.draft("mine", null);
  assert.deepEqual([under, sent.at(-1)], [256, ["draft", { key: "mine", draft: null }]]);
  assert.ok((await core.write("a", 1, "mine")).ok);
  assert.equal(sent.length, 258, "the rest have not been sent, and wait here");
  for (let n = 0; n < 801; n++) {
    ends[n]({});
    await new Promise((ok) => setImmediate(ok));
  }
  await Promise.all(flood);
});

test("what knows how it is written is written so, as a rectangle of the browser", async () => {
  sent.length = 0;
  answer = () => ({});
  class Rect { get x() { return 1; } toJSON() { return { x: 1 }; } }
  await core.webPlace([["a", { x: 0, cut: new Rect() }]]);
  assert.deepEqual(sent[0], ["web_place", { spots: [["a", { x: 0, cut: { x: 1 } }]] }]);
});
