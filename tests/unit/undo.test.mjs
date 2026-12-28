// Undo and redo of what is written and done in notes, through the page's own code: the texts are the same both ways.
import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

globalThis.addEventListener ??= () => {};
const { core } = await load("core.ts");
const state = await load("state.svelte.ts");
const { app, undo, redo } = state;
const folder = await load("notes.svelte.ts");
const { notes } = folder;
const { writing, jot } = await load("write/writing.svelte.ts");
await folder.open(() => {});

const until = async (test) => {
  for (let i = 0; i < 2000 && !test(); i++) await new Promise((ok) => setTimeout(ok, 1));
  assert.ok(test());
};
const THEIRS = "Diary/2026-12-20";
/** The whole folder, without the note that others change. */
const all = async () => Object.fromEntries((await core.read(notes.all.map((n) => n.id).filter((id) => id !== THEIRS).sort())).map((t) => [t.id, t.text]));
/** A note with an editor that has no page. */
async function edit(id) {
  const w = writing(id);
  await until(() => w.text !== undefined);
  let text = w.text;
  const f = { text: () => text, composing: () => false, arriving: () => undefined, editing: () => true, outside: (t) => void (text = t) };
  w.enter(f);
  return { w, id: () => w.id, more: (some) => ((text += some), w.typed(f)), done: () => w.leave(f) };
}
async function write(id, some) {
  const e = await edit(id);
  e.more(some);
  await e.done();
}
const text = async (id) => (await core.read([id]))[0].text;
const boiler = "The house/Boiler service";

test("redo ends where undo began, when a note was written in again", async () => {
  const was = await text(boiler);
  await write(boiler, "ONE");
  await jot("A quick note");
  await write(boiler, "TWO");
  await undo();
  assert.equal(await text(boiler), `${was}ONE`, "only what was written after the quick note");
  await write(boiler, "THREE");
  for (let i = 0; i < 3; i++) await undo();
  assert.equal(await text(boiler), was);
  for (let i = 0; i < 3; i++) await redo();
  assert.equal(await text(boiler), `${was}ONETHREE`);
  for (let i = 0; i < 3; i++) await undo();
});

test("undo takes what was just typed first, and presses in a row are taken in turn", async () => {
  const was = await text(boiler);
  await write(boiler, "one");
  const e = await edit(boiler);
  e.more(" two");
  await Promise.all([undo(), undo(), redo()]);
  assert.equal(await text(boiler), `${was}one`);
  await redo();
  assert.equal(await text(boiler), `${was}one two`);
  await e.done();
  await Promise.all([undo(), undo()]);
});

/** Undone in the core, and the page does not know. */
const unknown = {
  /** The program died before the steps were kept. */
  async killed() {
    const { steps, undone } = app;
    await undo();
    Object.assign(app, { steps, undone });
  },
  /** It was answered with busy, and done later. */
  async late() {
    const real = core.undo;
    core.undo = async (ids) => {
      const { seq, done } = await real(ids);
      return { seq, done: [], refused: done.map((d) => ({ change: d.change, note: d.note, why: "busy", before: null, now: null })) };
    };
    await undo();
    core.undo = real;
  },
};
for (const [how, lost] of Object.entries(unknown)) {
  test(`what was undone without the page knowing comes back only as long as nothing else was written: ${how}`, async () => {
    const was = await text(boiler);
    await write(boiler, "ONE");
    await write(boiler, "TWO");
    await lost();
    assert.equal(await text(boiler), `${was}ONE`);
    await undo();
    await redo();
    assert.equal(await text(boiler), `${was}ONETWO`);
    await lost();
    await write(boiler, "THREE");
    await undo();
    await undo();
    assert.equal(await text(boiler), was, "a press that finds nothing to undo goes on");
    await redo();
    await redo();
    assert.equal(await text(boiler), `${was}ONETHREE`);
    await undo();
    await undo();
  });

  test(`what was undone earlier is no reason to forget it: ${how}`, async () => {
    const was = await text(boiler);
    await write(boiler, "ONE");
    await jot(`A thought, ${how}`);
    await write(boiler, "TWO");
    await undo();
    await lost();
    const before = notes.all.length;
    await redo(); // TWO, before the page has found out about the thought
    await undo();
    await undo();
    await undo();
    assert.equal(await text(boiler), was);
    for (let i = 0; i < 3; i++) await redo();
    assert.equal(await text(boiler), `${was}ONETWO`);
    assert.equal(notes.all.length, before + 1);
    for (let i = 0; i < 3; i++) await undo();
  });
}

test("what cannot be done again now stays, behind the others", async () => {
  const was = await text(boiler);
  await jot("Before it");
  await write(boiler, "ONE");
  await undo();
  await undo();
  await redo();
  const count = notes.all.length;
  await undo();
  await write(boiler, "MINE");
  await jot("After it");
  await undo();
  await undo();
  // Somebody else in the same paragraph.
  const [{ head }] = await core.read([boiler]);
  const theirs = await core.write(boiler, head, `${was}THEIRS`);
  await redo();
  assert.match(app.message.text, /Redo still has it/);
  await redo();
  assert.equal(notes.all.length, count, "the thought is back all the same");
  await core.undo([theirs.change]);
  await redo();
  assert.equal(await text(boiler), `${was}MINE`);
  assert.equal(app.undone.length, 0);
  while (app.steps.length) await undo();
});

test("a tick made while reading is a step of its own", async () => {
  const was = await text(boiler);
  const w = writing(boiler);
  await until(() => w.text !== undefined);
  let now = w.text;
  const f = { text: () => now, composing: () => false, arriving: () => undefined, editing: () => false, outside: (t) => void (now = t) };
  w.enter(f);
  for (const tick of ["1", "2"]) {
    now += tick;
    w.typed(f);
    await w.save();
  }
  await undo();
  assert.equal(await text(boiler), `${was}1`);
  await undo();
  await w.leave(f);
});

test("nobody who writes waits for an undo of many, and one of a single change keeps its place", async () => {
  const was = await text(boiler);
  const real = core.undo;
  let go;
  const calls = [];
  core.undo = async (ids) => {
    calls.push(ids);
    await new Promise((ok) => (go = ok));
    return real(ids);
  };
  const theirs = (await core.changes(0, "outside")).list.filter((c) => !c.undone).slice(0, 2).map((c) => c.id);
  assert.equal(theirs.length, 2);
  const many = folder.changes.undo(theirs);
  await until(() => calls.length === 1);
  await write(boiler, "ONE");
  assert.equal(await text(boiler), `${was}ONE`, "written while the undo is not done");
  const next = undo();
  go();
  const { done } = await many;
  await until(() => calls.length === 2);
  assert.deepEqual(calls[1], done.map((d) => d.by), "the one that is pressed for meanwhile takes back all of it");
  go();
  await next;
  const one = undo();
  await until(() => calls.length === 3);
  let saved = false;
  const save = jot("Behind it").then(() => (saved = true));
  await new Promise((ok) => setTimeout(ok, 20));
  assert.equal(saved, false);
  go();
  await Promise.all([one, save]);
  core.undo = real;
  assert.equal(await text(boiler), was);
  while (app.steps.length) await undo();
});

for (let seed = 1; seed <= 12; seed++)
  test(`any order of things is undone and done again through the same texts, ${seed}`, async () => {
    let x = seed * 7919;
    const below = (n) => (x = (x * 48271) % 2147483647) % n;
    while (app.steps.length) await undo();
    app.undone = [];
    // What the folder was after each step.
    const states = [await all()];
    let at = 0;
    /** The note that is open, and whether nothing else has been done since it was last written in. */
    let open;
    let goes = false;
    /** Steps that are undone in the core and still on the page: on top, or under what was written since. */
    let top = 0;
    let under = 0;
    const did = async (joins = false) => {
      if (!joins) [top, under] = [0, under + top];
      if (joins) states[at] = await all();
      else states.splice(++at, Infinity, await all());
      assert.ok(app.steps.length >= at && app.steps.length <= at + under, "a step for each");
    };
    const close = async () => {
      await open?.done();
      open = undefined;
      goes = false;
    };
    for (let i = 0; i < 60 && at < 90; i++) {
      const some = notes.all.filter((n) => n.id !== THEIRS && n.id !== open?.id()).slice(0, 5);
      const { id } = some[below(some.length)];
      switch (below(10)) {
        case 0: case 1: case 2: case 3:
          if (!open) open = await edit(id);
          open.more(` ${i}`);
          await open.w.save();
          await did(goes);
          goes = true;
          break;
        case 4:
          await close();
          break;
        case 5:
          await jot(`Quick ${seed} ${i}`);
          await did();
          goes = false;
          break;
        case 6:
          if (below(3)) await notes.rename(id, `x/${seed} ${i}`);
          else await notes.remove(id);
          await did();
          goes = false;
          break;
        case 7: {
          const [{ head, text }] = await core.read([THEIRS]);
          await core.write(THEIRS, head, `${text}Theirs.`);
          break;
        }
        case 8:
          if (!at || top) break;
          await unknown[below(2) ? "killed" : "late"]();
          assert.deepEqual(await all(), states[--at], `${i}, unknown`);
          top = 1;
          goes = false;
          if (open && !notes.get(open.id())) await close();
          break;
        default: {
          const back = below(2);
          // The page finds out by a press that changes nothing.
          for (; top; top--) {
            await undo();
            assert.deepEqual(await all(), states[at], `${i}, found out`);
          }
          for (let n = below(7); n && (back ? at : app.undone.length); n--) {
            await (back ? undo : redo)();
            at += back ? -1 : 1;
            assert.deepEqual(await all(), states[at], `${i}, step ${at}`);
            goes = false;
          }
          if (open && !notes.get(open.id())) await close();
        }
      }
    }
    await close();
    const end = await all();
    const n = at;
    for (let i = 0; i < n + top; i++) await undo();
    assert.deepEqual(await all(), states[0]);
    for (let i = 0; i < n; i++) await redo();
    assert.deepEqual(await all(), end, "nothing that was written is out of reach");
  });
