// Pages that an agent suggests: how the file is read, and what a yes, a no and a change do to the arrangement.
import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

globalThis.addEventListener ??= () => {};
const { read, hash, written } = await load("page/offers.ts");
const { core } = await load("core.ts");
const { leaves } = await load("page/tree.ts");
const state = await load("state.svelte.ts");
const { app, undo, redo, change, changePage, go, openPage } = state;
const folder = await load("notes.svelte.ts");
const { add } = await load("registry.svelte.ts");
const { offers } = await load("page/offers.svelte.ts");

test("a page is read, and a line that is wrong affects only itself", () => {
  const { list, faults } = read("\uFEFF# Pages\r\n\r\n## Going to  Lisbon\u202E\r\nwhy: You leave on Friday.\r\nlay: Wall\r\n- [[A as b]] at 0 -10, 460 520\r\n* part:italian as phrasebook\r\nhello\r\n- form:night at 1 2\r\nlay: round\r\n## \r\nwhy: lost\r\n## going to lisbon\r\n- x\r\n");
  assert.deepEqual(list, [{
    name: "Going to Lisbon", why: "You leave on Friday.", lay: "wall",
    things: [{ line: 6, what: "[[A as b]]", form: undefined, at: [0, -10, 460, 520] }, { line: 7, what: "part:italian", form: "phrasebook" }, { line: 9, what: "form:night at 1 2", form: undefined }],
  }]);
  assert.deepEqual(faults.map((f) => f.line), [8, 10, 11, 13]);
  assert.match(faults[1].why, /side by side, one large, large on top, even grid, wall/);
});

test("nothing that is written there is too much", () => {
  assert.deepEqual(read(""), { list: [], faults: [] });
  assert.equal(read("## a\n".repeat(100_000)).list.length, 0);
  const many = read(Array.from({ length: 60 }, (_, i) => `## p${i}\n${"- form:night\n".repeat(40)}`).join(""));
  assert.equal(many.list.length, 12);
  assert.ok(many.list.every((s) => s.things.length === 24));
  const start = performance.now();
  for (const evil of ["- " + " as".repeat(33_000), "- [[" + "[".repeat(90_000), `## a\n${`- a${" ".repeat(490)}b\n`.repeat(190)}`, "\n".repeat(99_000), "{".repeat(99_000)]) read(`## x\n${evil}`);
  assert.ok(performance.now() - start < 20_000, `${performance.now() - start} ms`);
  for (const name of ["__proto__", "constructor", "toString"]) assert.match(read(`## a\nlay: ${name}`).faults[0].why, /^lay is one of/);
  assert.equal(read("## a\n- form:night at 999999 0 100 100").faults.length, 1);
  assert.equal(read(`## ${"\u{1F600}".repeat(50)}`).list[0].name.isWellFormed(), true);
  assert.notEqual(hash("a"), hash("b"));
});

for (const id of ["night", "list", "phrasebook"]) add("form", { id, title: id, mount() {} });
await state.open((await folder.open(() => {})).parts.list);
const until = async (test, what) => {
  for (let i = 0; i < 3000 && !test(); i++) await new Promise((ok) => setTimeout(ok, 1));
  assert.ok(test(), what);
};
const FILE = ".minna/pages";
async function suggest(text) {
  const [now] = await core.read([FILE]);
  await core.write(FILE, now?.head ?? 0, text);
  await until(() => folder.notes.text(FILE) === text);
}
const shape = () => JSON.stringify(app.arrangement);
const names = () => offers.list.map((o) => o.page.name);
const LISBON = "## Lisbon\nwhy: Friday.\n- part:diary\n- form:night\n- [[People and places/A week in Lisbon]]\n- [[Nowhere]]\n";

test("it is seen without touching anything, and yes is one step", async () => {
  const was = shape();
  await suggest(LISBON);
  assert.deepEqual(names(), ["Lisbon"]);
  assert.equal(shape(), was);
  const { id } = offers.list[0].page;
  go(id);
  assert.equal(openPage().name, "Lisbon");
  // What has nothing to do with it, and what the page does by itself, is no answer.
  change("Another colour", (draft) => void (draft.look.hue = 27));
  assert.deepEqual([app.arrangement.pages.length, names()], [JSON.parse(was).pages.length, ["Lisbon"]]);
  await undo();
  assert.equal(shape(), was);
  const steps = app.steps.length;
  offers.keep();
  assert.equal(app.steps.length, steps + 1);
  assert.deepEqual([app.arrangement.pages.at(-1).name, app.page, names()], ["Lisbon", id, []]);
  await undo();
  assert.deepEqual([shape(), app.page, names()], [was, id, ["Lisbon"]]);
  await redo();
  assert.deepEqual([app.arrangement.pages.at(-1).name, names()], ["Lisbon", []]);
});

test("what is kept is never touched by the file again, and what comes later is a page of its own", async () => {
  const kept = JSON.stringify(app.arrangement.pages.at(-1));
  await suggest("");
  assert.equal(JSON.stringify(app.arrangement.pages.at(-1)), kept);
  await suggest(`${LISBON}- part:italian\n`);
  assert.deepEqual(names(), ["Lisbon"]);
  const { id } = offers.list[0].page;
  assert.ok(app.arrangement.pages.every((p) => p.id !== id));
  // Lines above it do not make it another.
  go(id);
  offers.decline();
  assert.deepEqual([names(), app.page === id], [[], false]);
  await suggest(`# Pages\n\n## Other\n- form:night\n\n${LISBON}- part:italian\n`);
  assert.deepEqual(names(), ["Other"]);
  await undo();
  assert.deepEqual([names(), app.page], [["Other", "Lisbon"], id]);
  assert.equal(JSON.stringify(app.arrangement.pages.at(-1)), kept);
  await redo();
  assert.deepEqual(names(), ["Other"]);
  // The first one again: that has been answered.
  await suggest(LISBON);
  assert.deepEqual(names(), []);
});

test("a change is a yes, in one step, and one that is taken back while it is looked at stays", async () => {
  await suggest("## Work\nlay: wall\n- part:diary at 0 0 500 400\n- part:italian\n- form:nothing\n");
  const [{ page }] = offers.list;
  assert.equal(page.layout, "free");
  assert.deepEqual(Object.keys(page.data.free.at).length, 2);
  go(page.id);
  assert.equal(openPage().name, "Work"); // as the window asks for it
  await suggest("");
  assert.deepEqual([names(), openPage().name], [["Work"], "Work"]);
  const was = shape();
  changePage("The name", (p) => void (p.name = "My work"));
  assert.deepEqual([app.arrangement.pages.at(-1).name, openPage().name], ["My work", "My work"]);
  await undo();
  assert.deepEqual([shape(), openPage().name], [was, "Work"]);
  go("today");
  assert.notEqual(openPage().name, "Work");
  await suggest("## Empty\nwhy: x\n- form:nothing\n");
  assert.deepEqual(names(), []);
});

test("a no is for what is on the page, whatever the reason given, and every no lasts", async () => {
  const trip = (why, ...things) => `## Trip\nwhy: ${why}\n${things.map((t) => `- ${t}\n`).join("")}`;
  const A = ["form:night", "part:diary"];
  const no = async (text) => {
    await suggest(text);
    go(offers.list[0].page.id);
    offers.decline();
    assert.deepEqual(names(), []);
  };
  await no(trip("one", ...A));
  await suggest(trip("two", ...A));
  assert.deepEqual(names(), [], "other words are no other page");
  await no(trip("two", "form:night"));
  await no(trip("three", ...A, "part:italian"));
  for (const things of [A, ["form:night"], [...A, "part:italian"]]) {
    await suggest(trip("again", ...things));
    assert.deepEqual(names(), [], `${things}`);
  }
  for (const other of [trip("x", ...A.toReversed()), `${trip("x", ...A)}lay: even grid\n`, trip("x", "part:italian")]) {
    await suggest(other);
    assert.deepEqual(names(), ["Trip"], other);
  }
  await suggest("");
});

test("a no is for the sheets that were shown, however the page was written", async () => {
  const answer = async (text, how = "decline") => {
    await suggest(text);
    go(offers.list[0].page.id);
    offers[how]();
    assert.deepEqual(names(), []);
  };
  const back = async (text) => (await suggest(text), names().length > 0);
  const trip = "## Voyage\n- part:diary\n- form:night\n- [[Not yet]]\n- form:later\n";
  await answer(trip);
  for (const [what, same] of Object.entries({
    "a space": trip.replace("part:diary", "part: diary"), "its title": trip.replace("part:diary", "part:Diary"), "a line twice": `${trip}- form:night\n`,
    "a line that is nothing": `${trip}- hello\nwhat?\n`, "another that is missing": `${trip}- [[Nor this]]\n`, "without them": trip.replace(/- \[\[Not yet[^]*/, ""), "the usual lay": `${trip}lay: one large\n`,
  })) assert.equal(await back(same), false, what);
  // What was missing has come, so there is more to see than what was refused.
  await suggest(trip);
  const gone = add("form", { id: "later", title: "Later", mount() {} });
  assert.deepEqual(names(), ["Voyage"]);
  await answer(trip);
  // And what is taken away again, such as with a plugin that is turned off, makes no new page.
  gone();
  assert.deepEqual(names(), []);
  await undo();
  await undo();
  assert.deepEqual(names(), ["Voyage"], "each no can be undone");

  // What was kept is kept, also when more of it exists.
  const kept = trip.replace("Voyage", "Journey");
  await answer(kept, "keep");
  const end = add("form", { id: "later", title: "Later", mount() {} });
  assert.deepEqual(names(), []);
  end();

  // One that was saved before this: a hash of how it was written. It still counts for that, and for nothing else.
  const old = [hash("early"), hash(JSON.stringify(["one large", [["part:diary", undefined], ["[[Not yet]]", undefined]]]).toLowerCase())];
  change("Before", (draft) => void (draft.answered = { ...draft.answered, [old[0]]: [old[1]] }));
  assert.equal(await back("## Early\nwhy: new\n- part:diary\n- [[Not yet]]\n"), false);
  assert.equal(await back("## Early\n- part:diary\n- form:night\n"), true);
  await suggest("");
  go("today");
});

test("what cannot be undone is no yes, and what is looked at stays as it is until it is left", async () => {
  await suggest("## Wall\nlay: wall\n- part:diary at 0 0 500 400\n- form:night at 100 100 500 400\n");
  const { id } = offers.list[0].page;
  go(id);
  assert.equal(openPage().name, "Wall");
  const [was, steps] = [shape(), app.steps.length];
  changePage("", (p) => void (p.data.free.at[Object.keys(p.data.free.at)[0]].z = 9)); // as a click on a sheet does
  assert.deepEqual([shape(), app.steps.length, names()], [was, steps, ["Wall"]]);
  assert.equal(Object.values(openPage().data.free.at)[0].z, 9, "but it is seen");
  // The file has another now.
  const page = JSON.stringify(openPage());
  await suggest("## Wall\n- part:italian\n");
  assert.deepEqual([JSON.stringify(openPage()), names(), offers.list[0].page.id], [page, ["Wall"], id]);
  assert.equal(offers.newer.page.layout, "tidy");
  offers.keep();
  assert.equal(app.steps.length, steps + 1);
  assert.equal(JSON.stringify(app.arrangement.pages.at(-1)), page, "yes is for what was seen");
  assert.deepEqual([names(), offers.newer], [["Wall"], undefined]);
  await undo();
  assert.deepEqual([shape(), JSON.stringify(openPage())], [was, page]);
  go(offers.newer.page.id);
  assert.equal(openPage().layout, "tidy");
  await suggest("");
  go("today");
});

test("addresses, pictures and frames are read, and only the lines that are wrong are told of", async () => {
  await suggest("## Trip\nlay: wall\n- [Tram [28]](https://example.org/a_(b)) at 40 40 300 150\n- http://example.org\n- ![[pictures/tram.png]] at 360 40 300 150\n- ![A tram](pictures/two.png)\n- frame Same as before at 0 0 700 300\n- frame Nowhere\n- [x](javascript:alert(1))\n- https://a@evil.test\n- ![[Diary/Note]]\n- ![x](https://example.org/x.png)\n- form:web\n");
  const { page } = offers.list[0];
  const { free: { at, areas } } = page.data;
  const sheets = leaves(page.root).map((l) => [l.id, l.tabs[0]]);
  assert.deepEqual(sheets.map(([, { form, data }]) => [form, data]), [
    ["web", { address: "https://example.org/a_(b)", title: "Tram [28]" }], ["web", { address: "http://example.org/" }],
    ["picture", { picture: "pictures/tram.png" }], ["picture", { picture: "pictures/two.png", title: "A tram" }],
  ]);
  assert.deepEqual([areas.map((a) => [a.name, a.has]), Object.keys(at).length], [[["Same as before", [sheets[0][0], sheets[2][0]]]], 4]);
  // As it lies, it can be read again, and is the same wall.
  const lines = written(page);
  assert.deepEqual(read(lines).faults, []);
  await suggest(lines);
  const same = offers.list[0].page;
  assert.deepEqual(leaves(same.root).map((l) => l.tabs[0].data?.address), leaves(page.root).map((l) => l.tabs[0].data?.address));
  assert.deepEqual(same.data.free.areas.map(({ name, x, y, w, h }) => [name, x, y, w, h]), areas.map(({ name, x, y, w, h }) => [name, x, y, w, h]));
  assert.deepEqual(Object.values(same.data.free.at).map(({ x, y, w, h }) => [x, y, w, h]).toSorted(), Object.values(at).map(({ x, y, w, h }) => [x, y, w, h]).toSorted());
  await suggest("");
});

test("titles, names and cards that are alike come back as they were", async () => {
  const web = { form: "web", data: { address: "https://example.org/", title: "[28] a](b] tram" } };
  const picture = { form: "picture", data: { picture: "pictures/a]b (1) 50%.png", title: "[Tram] 28" } };
  const all = [web, web, picture, { form: "picture", data: { picture: "pictures/x.png" } }];
  const kids = all.map((s, i) => ({ t: "leaf", id: `l${i}`, on: 0, tabs: [{ id: `s${i}`, ...s }] }));
  const at = Object.fromEntries(kids.map((k, i) => [k.id, { x: 16 + i * 400, y: 16, w: 300, h: 150, z: i }]));
  await suggest(written({ id: "w", name: "Same", layout: "free", root: { t: "row", size: [0.25, 0.25, 0.25, 0.25], kids }, data: { free: { at, areas: [] } } }));
  const { page } = offers.list[0];
  assert.deepEqual(leaves(page.root).map(({ tabs: [{ form, data }] }) => ({ form, data })), all);
  assert.deepEqual(Object.values(page.data.free.at).map((r) => r.x), [16, 416, 816, 1216]);
  await suggest("");
});

test("a wall holds a hundred things, and other pages what they did", () => {
  const some = "- form:night\n".repeat(120);
  const { list, faults } = read(`## A\nlay: wall\n${some}## B\n${some}`);
  assert.deepEqual(list.map((s) => s.things.length), [100, 24]);
  assert.match(faults[0].why, /at most 24 things on a page, and 100/);
});

test("an agent adds to a wall of the person's: it is seen first, and is one step", async () => {
  await suggest("## Trip\nlay: wall\n- form:night at 0 0 400 300\n- [Tram](https://example.org/tram) at 420 0 300 300\n");
  go(offers.list[0].page.id);
  offers.keep();
  const trip = () => app.arrangement.pages.find((p) => p.name === "Trip");
  const id = trip().id;
  const was = shape();
  const MORE = "## Two hotels\nwhy: You asked.\nadd to: trip\n- frame Hotels at 800 0 700 420\n- [Tejo](https://example.org/tejo) at 820 60 320 320\n- https://example.org/alta\n- https://example.org/tram\n";
  await suggest(MORE);
  const { page, onto } = offers.list[0];
  assert.deepEqual([names(), onto.id, shape() === was], [["Two hotels"], id, true]);
  const { free } = page.data;
  assert.deepEqual([leaves(page.root).length, Object.keys(free.at).length, free.areas.map((a) => [a.name, a.has.length])], [4, 4, [["Hotels", 1]]]);
  for (const [l, r] of Object.entries(trip().data.free.at)) assert.deepEqual([free.at[l].x, free.at[l].y], [r.x, r.y], "what lies there stays");
  // The wall changes while the suggestion is looked at.
  go(page.id);
  change("Moving", (d) => void (d.pages.find((p) => p.id === id).data.free.at[leaves(trip().root)[0].id].x = -500));
  assert.equal(offers.list[0].page.data.free.at[leaves(trip().root)[0].id].x, -500);
  const steps = app.steps.length, before = shape(), many = app.arrangement.pages.length;
  offers.keep();
  assert.deepEqual([app.page, app.steps.length - steps, app.arrangement.pages.length], [id, 1, many]);
  assert.deepEqual([trip().name, leaves(trip().root).length, trip().data.free.areas.length], ["Trip", 4, 1]);
  assert.equal(offers.list.length, 0);
  await undo();
  assert.deepEqual([shape() === before, names()], [true, ["Two hotels"]]);
  // To change something on it is a yes as well, and that is on the wall too.
  go(offers.list[0].page.id);
  changePage("Pulling", (p) => void (p.data.free.areas[0].name = "Beds"));
  assert.deepEqual([app.page, trip().data.free.areas.map((a) => a.name), leaves(trip().root).length], [id, ["Beds"], 4]);
  await undo();
  go(offers.list[0].page.id);
  offers.decline();
  assert.deepEqual([leaves(trip().root).length, offers.list.length], [2, 0]);
  // A wall that is not there, and a line that does not belong.
  await suggest("## More\nadd to: Nowhere\nlay: even grid\n- https://example.org/x\n");
  assert.equal(offers.list.length, 0);
  assert.equal(read("## a\nadd to: b\nlay: even grid").faults.length, 1);
  await suggest("");
});

test("an agent's frame takes nothing out of the person's, and comes once", async () => {
  await suggest("## Mine\nlay: wall\n- https://example.org/a at 0 0 300 200\n- https://example.org/b at 320 0 300 200\n- frame Home at -30 -60 700 300\n");
  go(offers.list[0].page.id);
  offers.keep();
  const areas = () => app.arrangement.pages.find((p) => p.name === "Mine").data.free.areas.map((a) => [a.name, a.has.length]);
  assert.deepEqual(areas(), [["Home", 2]]);
  const MORE = "## Hotels\nadd to: Mine\n- frame Around at -100 -100 1500 900\n- https://example.org/c at 700 300 300 200\n";
  await suggest(MORE);
  go(offers.list[0].page.id);
  offers.keep();
  assert.deepEqual(areas(), [["Home", 2], ["Around", 1]]);
  await suggest(`${MORE}- https://example.org/d at 1020 300 300 200\n`);
  go(offers.list[0].page.id);
  offers.keep();
  assert.deepEqual(areas().map(([name]) => name), ["Home", "Around"]);
  // A new sheet inside both belongs to one of them, or it would move twice when both are pulled.
  await suggest("## More\nadd to: Mine\n- frame Inner at 0 0 640 230\n- https://example.org/e at 100 50 300 200\n");
  go(offers.list[0].page.id);
  offers.keep();
  assert.deepEqual(areas(), [["Home", 2], ["Around", 2], ["Inner", 1]]);
  await suggest("");
});

test("the examples in the text for agents are right", async () => {
  const { readFile } = await import("node:fs/promises");
  const guide = (await readFile("src-tauri/src/agents.txt", "utf8")).replaceAll("\r", "");
  const all = guide.split("```\n").filter((block) => /^(lay|add to): /m.test(block) && block.startsWith("## ")).map(read);
  assert.deepEqual(all.map(({ list, faults }) => [list.length, faults]), [[1, []], [1, []]]);
});
