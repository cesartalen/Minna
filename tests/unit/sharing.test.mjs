import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const { sharing } = await load("state.svelte.ts");

test("what has not changed is the same object, also when it has moved", () => {
  const was = { look: { hue: 1 }, pages: [{ id: "p", list: [{ id: "a", n: 1 }, { id: "b", n: 1 }] }, { id: "q", root: null }] };
  const draft = structuredClone(was);
  const p = draft.pages[0];
  p.list.reverse();
  p.list[1].n = 2;
  const wanted = structuredClone(draft);
  const now = sharing(was, draft);
  assert.deepEqual(now, wanted);
  assert.equal(now.look, was.look);
  assert.equal(now.pages[1], was.pages[1]);
  assert.equal(now.pages[0].list[0], was.pages[0].list[1]);
  assert.notEqual(now.pages[0].list[1], was.pages[0].list[0]);
  assert.equal(was.pages[0].list[0].n, 1, "the old one is untouched");
  assert.equal(sharing(was, structuredClone(was)), was);
});
