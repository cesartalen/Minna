import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const { core } = await load("core.ts");
const state = await load("state.svelte.ts");
const { app, change, changePage, go, redo, undo } = state;
const folder = await load("notes.svelte.ts");
const { notes } = folder;
await folder.open(() => {});
const settled = () => new Promise((ok) => setTimeout(ok, 20));
const boiler = "The house/Boiler service";

test("undo and redo the arrangement, and go back to the page it was on", async () => {
  const was = app.arrangement;
  change("nothing", () => {});
  assert.equal(app.steps.length, 0);
  change("Another hue", (draft) => void (draft.look.hue = 10));
  go("part:diary");
  await undo();
  assert.equal(app.arrangement, was);
  assert.equal(app.page, "today");
  await redo();
  assert.equal(app.arrangement.look.hue, 10);
  change("A third", (draft) => void (draft.look.hue = 20));
  assert.equal(app.undone.length, 0);
});

test("a part's own page is made when it is first changed", async () => {
  go("part:diary");
  assert.equal(state.openPage().root.tabs[0].part, "diary");
  assert.ok(!app.arrangement.pages.some((p) => p.id === "part:diary"));
  changePage("Closing", (page) => void (page.root = null));
  assert.equal(state.openPage().root, null);
  await undo();
  assert.equal(state.openPage().root.tabs[0].part, "diary");
});

test("texts asked for together are fetched together, and only once", async () => {
  const read = core.read;
  const calls = [];
  core.read = (ids) => (calls.push(ids), read(ids));
  const ids = notes.of("house").map((n) => n.id);
  assert.ok(ids.every((id) => notes.text(id) === undefined));
  await settled();
  assert.deepEqual(calls, [ids]);
  assert.match(notes.text(boiler), /E4/);
  assert.equal(notes.text("no/such note"), undefined);
  await settled();
  assert.equal(notes.text("no/such note"), "");
  assert.equal(calls.length, 2);
  core.read = read;
});

test("saves in a row are no conflict, and a step each", async () => {
  const was = notes.text(boiler);
  const steps = app.steps.length;
  const saved = await Promise.all(["one", "two", "three"].map((word) => notes.save(boiler, `${was}${word}\n`)));
  assert.ok(saved.every((s) => s.ok));
  assert.equal(app.steps.length, steps + 3);
  await Promise.all([undo(), undo(), undo()]);
  await settled();
  notes.text(boiler);
  await settled();
  assert.equal(notes.text(boiler), was);
});

test("undo of a removal, a new name and parts", async () => {
  await notes.remove(boiler);
  assert.equal(notes.get(boiler), undefined);
  await undo();
  assert.ok(notes.get(boiler));
  await notes.rename(boiler, "The house/Heating");
  assert.equal(notes.get(boiler).id, "The house/Heating", "found by its earlier name");
  await undo();
  assert.equal(notes.get(boiler).id, boiler);
  await notes.setParts("A new name", notes.parts.map((p) => ({ ...p, title: `${p.title}!` })));
  assert.equal(notes.parts[0].title, "News!");
  await undo();
  assert.equal(notes.parts[0].title, "News");
});

test("a new part and the page it is put on are one step", async () => {
  const steps = app.steps.length;
  const parts = notes.parts.length;
  await state.together("Making it", async () => {
    await notes.setParts("a part", [...notes.parts, { ...notes.parts[0], id: "new", title: "New" }]);
    change("a page", (draft) => void draft.pages.push({ id: "new", name: "New", layout: "tidy", root: null }));
  });
  assert.equal(app.steps.length, steps + 1);
  const all = () => [notes.parts.length - parts, app.arrangement.pages.some((p) => p.id === "new")];
  assert.deepEqual(all(), [1, true]);
  await undo();
  assert.deepEqual(all(), [0, false]);
  await redo();
  assert.deepEqual(all(), [1, true]);
  await undo();
});

test("a change made elsewhere is a conflict, not lost", async () => {
  notes.text(boiler);
  await settled();
  const { head, text } = (await core.read([boiler]))[0];
  await core.write(boiler, head, `${text}\nFrom elsewhere.\n`);
  const saved = await notes.save(boiler, "mine");
  assert.equal(saved.ok, false);
  assert.match(saved.text, /From elsewhere/);
});

test("what belongs, and what leads where", () => {
  assert.equal(notes.partOf(notes.get("Diary/2026-07-02")).id, "diary");
  assert.equal(notes.partOf(notes.get("The kitchen/When to salt")).id, "rest");
  assert.ok(notes.links("How things work/Why there are two tides").some((n) => n.id === "Diary/2026-07-02"));
  assert.deepEqual(notes.landmarks.map((n) => n.title), ["Kitchen renovation", "A week in Lisbon", "Started learning Italian"]);
});

test("back to the page before, however one came here, and what a page is about goes with it", () => {
  const sheet = () => state.openPage().root.tabs[0];
  go("today");
  go("part:diary");
  go("form:quiz", { part: "italian" });
  assert.deepEqual([sheet().data, app.opened], [{ part: "italian" }, "form:quiz"]);
  go("form:quiz");
  assert.equal(sheet().data, undefined, "asked for again, about nothing");
  go("form:quiz", { part: "italian" });
  go("part:news");
  go(null);
  assert.deepEqual([app.page, sheet().data], ["form:quiz", { part: "italian" }], "and back again with it");
  for (const trail of [["today"], "x", 3, [null, { page: "gone" }]]) {
    state.remember("trail", trail);
    go(null);
    assert.equal(app.page, "today");
    go("part:diary");
    go("form:quiz", { part: "italian" });
  }
  go("form:write");
  for (const page of ["form:quiz", "part:diary", "today", "today"]) {
    go(null);
    assert.equal(app.page, page);
  }
  go("note:Diary/2026-12-20"); // a page of a plugin that has the whole window
  go("form:quiz");
  go(null);
  assert.equal(app.page, "note:Diary/2026-12-20");
  for (let i = 0; i < 40; i++) go(i % 2 ? "today" : `part:${i}`);
  assert.ok((app.remembered.trail ?? []).length < 10);
});

test("what a plugin has told about questions goes when it goes", () => {
  const { questions } = folder;
  questions.know({ a: 0.5, b: 1 }, "one");
  questions.know({ b: 0.2, c: 0 }, "two");
  questions.know({ a: 0.7 }, "one");
  questions.know(null, "one");
  assert.deepEqual(questions.known, { b: 0.2, c: 0 });
  questions.know(null, "two");
});

test("undo says what was undone, unless something could not be", async () => {
  change("Another hue", (draft) => void (draft.look.hue = 77));
  app.message = null;
  await undo();
  assert.equal(app.message.text, "Undone: Another hue");
  await redo();
  assert.equal(app.message.text, "Done again: Another hue");
  await undo();
});

test("the notes of a part are those its folders hold, also a new one", async () => {
  const house = notes.of("house");
  assert.ok(house.length > 1);
  assert.deepEqual(house, notes.all.filter((n) => notes.partOf(n)?.id === "house"));
  const { id } = await notes.create("# A new hinge", "The house");
  assert.ok(notes.of("house").some((n) => n.id === id));
  await undo();
});

test("two notes that lead to each other are neighbours once, also when one was renamed", async () => {
  const [one, two] = notes.all.flatMap((a) => notes.all.filter((b) => a.near.includes(b.id) && b.near.includes(a.id)).map((b) => [a, b]))[0];
  await core.rename(two.id, `${two.id} again`);
  await settled();
  assert.equal(notes.links(one.id).filter((n) => n.title === two.title).length, 1);
});
