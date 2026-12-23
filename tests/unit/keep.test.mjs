// What must hold when the folder is away, a file is busy, or the core fails once.
import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const { core } = await load("core.ts");
const state = await load("state.svelte.ts");
const { app, change, go, keep, redo, undo } = state;
const { notes, open } = await load("notes.svelte.ts");
await open(() => {});
globalThis.addEventListener ??= () => {}; // the page's own, when it is left
const error = console.error;
test.beforeEach(() => (console.error = () => {}));
test.afterEach(() => (console.error = error));

const until = async (is) => {
  for (let i = 0; i < 300 && !is(); i++) await new Promise((ok) => setTimeout(ok, 10));
  assert.ok(is());
};
/** Runs with something of the core replaced. */
async function having(name, instead, run) {
  const was = core[name];
  core[name] = instead(was);
  try {
    await run();
  } finally {
    core[name] = was;
  }
}
const busy = () => async () => { throw { code: "busy", message: "" }; };
const hue = (n) => change(`Hue ${n}`, (draft) => void (draft.look.hue = n));

test("settings that were not read are never written", async () => {
  const written = [];
  await having("setSetting", () => async (_, key) => void written.push(key), async () => {
    hue(1);
    await keep();
    await having("settings", busy, () => assert.rejects(state.open(notes.parts)));
    hue(2);
    await keep();
    assert.deepEqual(written, []);
    await state.open(notes.parts);
    hue(3);
    await keep();
    assert.ok(written.includes("arrangement"));
  });
});

test("what could not be written is written next time", async () => {
  hue(4);
  await having("setSetting", busy, keep);
  const written = [];
  await having("setSetting", () => async (_, key) => void written.push(key), keep);
  assert.ok(written.includes("arrangement"));
});

test("an undo that fails changes nothing, and works the next time", async () => {
  await state.together("A page and a part", async () => {
    await notes.setParts("a part", [...notes.parts, { ...notes.parts[0], id: "bread", title: "Bread", about: "bread" }]);
    change("a page", (draft) => void draft.pages.push({ id: "bread", name: "Bread", layout: "tidy", root: null }));
  });
  go("bread");
  const all = () => [app.arrangement.pages.some((p) => p.id === "bread"), !!notes.part("bread"), app.page, app.steps.at(-1)?.say === "A page and a part"];
  const refused = () => async (ids) => ({ seq: 0, done: [], refused: ids.map((change) => ({ change, note: ".minna/parts", why: "busy", before: null, now: null })) });
  for (const failing of [busy, refused]) {
    await having("undo", failing, undo);
    assert.deepEqual(all(), [true, true, "bread", true]);
    assert.equal(app.undone.length, 0);
    assert.ok(app.message);
  }
  await undo();
  assert.deepEqual(all().slice(0, 3), [false, false, "today"]);
  await having("undo", busy, redo);
  assert.deepEqual(all().slice(0, 2), [false, false]);
  await redo();
  assert.deepEqual(all().slice(0, 3), [true, true, "bread"]);
  await undo();
});

test("undoing a new part goes back to the page it was made from", async () => {
  await notes.setParts("a part", [...notes.parts, { ...notes.parts[0], id: "kites", title: "Kites", about: "kites" }]);
  go("part:kites");
  await undo();
  assert.equal(app.page, "today");
  await redo();
  assert.equal(app.page, "part:kites");
  // Taken away by somebody else.
  await core.setParts(1e9, []).catch(() => {});
  await undo();
});

test("one failed answer is asked for again, by itself", async () => {
  await having("gather", busy, async () => {
    assert.equal(notes.gather("kite"), undefined);
    await until(() => app.message);
  });
  // Whoever shows it reads it again when told, which a component does by itself.
  await until(() => notes.gather("kite"));
});

test("any word can be asked about", async () => {
  for (const word of ["constructor", "toString", "__proto__"]) {
    assert.equal(notes.gather(word), undefined);
    await until(() => notes.gather(word)?.core);
  }
});

test("nothing of one folder is written into the next", async () => {
  const written = [];
  await having("setSetting", () => async (_, key) => void written.push(key), async () => {
    await assert.rejects(state.leaving(busy()));
    hue(5);
    await keep();
    assert.ok(written.includes("arrangement")); // it was not opened, so everything goes on
    hue(6);
    await state.leaving(async () => {});
    written.length = 0;
    hue(7);
    await keep();
    assert.deepEqual(written, []);
  });
});
