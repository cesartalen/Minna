// Spaces: what is kept, what comes back, and where undo takes one.
import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

globalThis.addEventListener ??= () => {};
const { core } = await load("core.ts");
const { app, allPages, change, enter, FIRST, go, keep, open, redo, remember, turnTo, undo } = await load("state.svelte.ts");
const { looks, unlike, whole } = await load("shell/looks.ts");
const { removePart } = await load("shell/wishes.ts");

let kept = {};
core.settings = async () => structuredClone(kept);
core.setSetting = async (_, key, value) => void (kept = { ...kept, [key]: JSON.parse(JSON.stringify(value)) });
const leaf = (part) => ({ t: "leaf", id: part, on: 0, tabs: [{ id: part, part }] });
const page = (id, root = null) => ({ id, name: id, layout: "tidy", root });
const look = { id: "clear", mode: "auto", hue: 262, ink: false, face: "plain", read: "book", paint: false, size: 1, dense: 1 };
/** As it was saved before there were spaces, with a step that holds a whole one. */
const OLD = {
  arrangement: { pages: [page("today", leaf("diary")), page("lisbon")], look: { ...look, hue: 100 }, use: {}, plugins: { water: 6 }, column: true },
  remembered: { page: "lisbon", jot: "half a thought" },
  steps: [{ say: "Another hue", page: "today", was: { pages: [page("today", leaf("diary")), page("lisbon")], look, use: {}, plugins: { water: 6 }, column: true } }],
  undone: [],
};
const fresh = async () => { kept = structuredClone(OLD); await open([]); };
const make = (id) => change(`Making ${id}`, (draft) => {
  draft.space ??= FIRST;
  draft.spaces ??= [{ id: FIRST, name: "My notes", parts: ["diary"] }];
  draft.spaces.push({ id, name: id, parts: [], pages: [page(`today-${id}`, leaf("diary"))], look: { ...look, hue: 27 } });
  turnTo(draft, id);
});
const now = () => [app.arrangement.space, app.page, app.arrangement.look.hue];

test("what was saved before there were spaces opens unchanged, and its steps still work", async () => {
  await fresh();
  assert.deepEqual(app.arrangement, OLD.arrangement);
  assert.equal(app.page, "lisbon");
  make("work");
  assert.deepEqual(now(), ["work", "today-work", 27]);
  assert.equal(app.remembered.jot, "half a thought", "what is half written is not of any space");
  enter(FIRST);
  assert.deepEqual(now(), [FIRST, "lisbon", 100]);
  assert.deepEqual(app.arrangement.pages, OLD.arrangement.pages);
  await undo();
  assert.deepEqual(app.arrangement, OLD.arrangement);
  await undo();
  assert.deepEqual(now(), [undefined, "today", 262]);
  await redo();
  await redo();
  assert.deepEqual(app.arrangement.spaces.map((s) => s.id), [FIRST, "work"]);
});

test("switching is no step, keeps what can be done again, and undo goes to where it was done", async () => {
  await fresh();
  make("work");
  change("Work is green", (draft) => void (draft.look.hue = 150));
  enter(FIRST);
  change("Home is pink", (draft) => void (draft.look.hue = 350));
  const steps = app.steps.length;
  enter("work");
  assert.equal(app.steps.length, steps);
  await undo();
  assert.deepEqual(now(), [FIRST, "lisbon", 100], "seen where it was done");
  enter("work");
  assert.equal(app.undone.length, 1, "going elsewhere takes nothing from Redo");
  await redo();
  assert.deepEqual(now(), [FIRST, "lisbon", 350]);
  await undo();
  await undo();
  assert.deepEqual(now(), ["work", "today-work", 27]);
  await redo();
  assert.deepEqual(now(), ["work", "today-work", 150]);
});

test("a change to a file is undone in the space where it was made", async () => {
  await fresh();
  make("work");
  const saved = await core.create("inbox", "# From work");
  const { step } = await load("state.svelte.ts");
  step({ say: "Writing", page: app.page, changes: [saved.change] });
  enter(FIRST);
  await undo();
  assert.deepEqual(now(), ["work", "today-work", 27]);
});

test("making one is undone from inside it, and done again into it", async () => {
  await fresh();
  make("work");
  await undo();
  assert.deepEqual(now(), [undefined, "lisbon", 100]);
  await redo();
  assert.deepEqual(now(), ["work", "today-work", 27]);
});

test("a space that was removed comes back with its pages", async () => {
  await fresh();
  make("work");
  change("A page", (draft) => void draft.pages.push(page("plans")));
  go("plans");
  change("Removing work", (draft) => {
    turnTo(draft, FIRST);
    draft.spaces.pop();
  });
  assert.deepEqual(now(), [FIRST, "lisbon", 100]);
  await undo();
  assert.deepEqual(now(), ["work", "plans", 27]);
  assert.deepEqual(app.arrangement.pages.map((p) => p.id), ["today-work", "plans"]);
  await redo();
  assert.deepEqual(now(), [FIRST, "lisbon", 100]);
});

test("after a restart the same space is open, on the same page, and undo still finds its way", async () => {
  await fresh();
  make("work");
  change("A page", (draft) => void draft.pages.push(page("plans")));
  go("plans");
  remember("open", { page: "plans" });
  enter(FIRST);
  enter("work");
  assert.deepEqual(app.remembered.open, { page: "plans" });
  await keep();
  const was = structuredClone(app.arrangement);
  await open([]);
  assert.deepEqual(app.arrangement, was);
  assert.equal(app.page, "plans");
  enter(FIRST);
  assert.equal(app.page, "lisbon");
  await undo();
  assert.equal(app.arrangement.space, "work");
  assert.ok(!allPages(app.arrangement).some((p) => p.id === "plans"));
});

test("back from the first page of a space stays in it", async () => {
  await fresh();
  make("work");
  go("form:index");
  go(null);
  go(null);
  assert.equal(app.page, "today-work");
});

test("a part that is removed leaves the pages of every space", async () => {
  await fresh();
  make("work");
  const part = { id: "diary", title: "Diary", about: "diary", folders: [] };
  change("Removing", removePart(part, { page: app.arrangement.pages[0], pages: app.arrangement.pages, parts: [part, { ...part, id: "rest" }] }).edit);
  assert.deepEqual(allPages(app.arrangement).map((p) => p.root), [null, null, null]);
});

test("every new look is unlike those there are, for many spaces", () => {
  const had = [look];
  for (let i = 0; i < 6; i++) had.push(unlike(had));
  assert.deepEqual(had.slice(1, 6).map((l) => l.id), looks.slice(1).map((l) => l.id));
  assert.equal(new Set(had.map((l) => JSON.stringify([l.hue, l.mode === "dark", l.ink]))).size, had.length);
  assert.notEqual(unlike([{ ...look, hue: whole(looks[1]).hue }]).id, looks[1].id);
  for (let i = 0; i < 40; i++) had.push(unlike(had));
  // On a computer that is dark there is no light to tell them apart.
  globalThis.matchMedia = () => ({ matches: true });
  const dark = [look];
  for (let i = 0; i < 4; i++) dark.push(unlike(dark));
  delete globalThis.matchMedia;
  const hues = dark.filter((l) => !l.ink).map((l) => l.hue);
  for (const a of hues) for (const b of hues) assert.ok(a === b || Math.abs(((a - b + 540) % 360) - 180) >= 50, `${a} ${b}`);
});

test("a space that is made again is where one comes to, from wherever it was undone", async () => {
  await fresh();
  make("work");
  make("italian");
  enter(FIRST);
  await undo();
  assert.deepEqual(now(), ["work", "today-work", 27]);
  enter(FIRST);
  await undo();
  assert.equal(app.arrangement.spaces, undefined);
  await redo();
  assert.equal(app.arrangement.space, "work");
  await redo();
  assert.deepEqual(now(), ["italian", "today-italian", 27]);
});
