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

test("that something was undone is kept at once", async () => {
  hue(6);
  await keep();
  const kept = {};
  await having("setSetting", () => async (_, key, value) => void (kept[key] = value.length), undo);
  assert.deepEqual([kept.steps, kept.undone], [app.steps.length, app.undone.length]);
});

test("of several changes, those that were busy can be undone again, and each says why", async () => {
  const [a, b, c] = notes.all.slice(0, 3).map((n) => n.id);
  await state.together("Three notes", async () => {
    for (const id of [a, b, c]) await notes.save(id, `${notes.text(id) ?? ""}More.`, notes.get(id).head);
    change("a page", (draft) => void draft.pages.push({ id: "three", name: "Three", layout: "tidy", root: null }));
  });
  const { changes } = app.steps.at(-1);
  const refuse = (id, why) => ({ change: id, note: `x/${why}`, why, before: null, now: null });
  await having("undo", (was) => async ([first]) => ({ ...(await was([first])), refused: [refuse(changes[1], "busy"), refuse(changes[2], "touched")] }), undo);
  assert.match(app.message.text, /“busy” is used by another program.*“touched” has been changed since/);
  assert.deepEqual(app.steps.at(-1).changes, [changes[1]]);
  assert.equal(app.steps.at(-1).was, undefined);
  assert.equal(app.arrangement.pages.some((p) => p.id === "three"), false);
  await undo();
  assert.equal(app.undone.length, 2);
  await redo();
  await redo();
  assert.ok(app.arrangement.pages.some((p) => p.id === "three"));
});

test("what could not be written is written when the folder is back, or a little later", async () => {
  let status;
  await having("on", () => (event, run) => { if (event === "status") status = run; }, () => open(() => {}));
  status({ phase: "away", done: 0, total: 0 });
  hue(8);
  await having("setSetting", busy, keep);
  const written = [];
  await having("setSetting", () => async (_, key) => void written.push(key), async () => {
    status({ phase: "ready", done: 0, total: 0 });
    await until(() => written.includes("arrangement"));
  });
  written.length = 0;
  hue(9);
  await having("setSetting", busy, keep);
  await having("setSetting", () => async (_, key) => void written.push(key), async () => {
    for (let i = 0; i < 70 && !written.length; i++) await new Promise((ok) => setTimeout(ok, 100));
    assert.ok(written.includes("arrangement"));
  });
});

test("a folder that comes back just as the page starts is opened", async () => {
  let status;
  let reloads = 0;
  globalThis.location = { reload: () => reloads++ };
  await having("on", () => (event, run) => { if (event === "status") status = run; }, () =>
    having("start", (was) => async () => {
      const start = await was();
      status(start.status);
      return { ...start, status: { phase: "away", done: 0, total: 0 } };
    }, () => open(() => {})));
  delete globalThis.location;
  await open(() => {});
  assert.equal(reloads, 1);
});

test("while the same thing keeps failing it is said once", async () => {
  await until(() => notes.gather("constructor"));
  let said = 0;
  await having("gather", busy, async () => {
    for (let i = 0; i < 180; i++) {
      notes.gather("sails");
      if (app.message) said++;
      app.message = null;
      await new Promise((ok) => setTimeout(ok, 10));
    }
  });
  assert.equal(said, 1);
  await until(() => notes.gather("sails"));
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

test("the window closes after what is on its way, and it lands in order", async () => {
  await state.open(notes.parts);
  hue(20);
  await keep();
  const landed = [];
  let wait = 60; // the first takes the longest
  const slow = () => async (_, key, value) => {
    const ms = (wait -= 25);
    await new Promise((ok) => setTimeout(ok, ms));
    if (key === "arrangement") landed.push(value.look.hue);
  };
  await having("setSetting", slow, async () => {
    hue(21);
    void keep();
    await new Promise((ok) => setTimeout(ok));
    hue(22);
    void keep();
    await state.end();
    assert.deepEqual(landed, [21, 22]);
  });
});
