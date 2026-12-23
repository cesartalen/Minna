import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const { core } = await load("core.ts");
const { leaves } = await load("page/tree.ts");
const { wish, plain, newPage, named } = await load("shell/wishes.ts");
const { notes, parts } = await core.start();
const pages = (await core.settings("app")).arrangement.pages;

const known = new Map();
/** The world as the shell gives it, but where the core answers at once. */
async function world(page = pages[0]) {
  const partOf = (n) => parts.list.find((p) => p.folders.includes(n.folder)) ?? parts.list.at(-1);
  return {
    page, name: page.name, pages, parts: parts.list, size: [1200, 740],
    titles: notes.map((note) => ({ plain: plain(note.title), note })),
    look: { size: 1, dense: 1 }, looks: [{ id: "clear", title: "Clear" }, { id: "ink", title: "Ink" }],
    asides: [{ id: "night", title: "Last night" }, { id: "index", title: "Every word" }, { id: "quiz", title: "Five questions" }],
    gather: (word) => known.get(word),
    note: (id) => notes.find((n) => n.id === id),
    partOf,
    fits: (form, part) => form !== "newspaper" || part === "news",
  };
}
async function ask(words, page) {
  const w = await world(page);
  const asked = [];
  w.gather = (word) => (known.has(word) || asked.push(word), known.get(word));
  let got = wish(words, w);
  if (got === undefined) {
    const answers = await core.gather(asked);
    asked.forEach((word, i) => known.set(word, answers[i]));
    got = wish(words, w);
  }
  return got;
}
const shape = (n) => (n.t === "leaf" ? n.tabs.map((s) => s.part ?? s.note ?? s.form).join("+") : `${n.t}(${n.kids.map(shape).join(" ")})`);
const said = async (words, page) => (await ask(words, page))?.say;
const does = (w) => !!w && Object.keys(w).some((k) => !["say", "button", "mild"].includes(k));

test("one thing beside, above or along another", async () => {
  const beside = await ask("diary beside italian");
  assert.equal(beside.say, "Put Diary beside Italian");
  assert.equal(shape(beside.root), "row(news col(row(italian diary) house rest))");
  assert.equal(beside.fresh.length, 1);
  assert.equal(shape((await ask("Please put the diary above news.")).root), "row(col(diary news) col(italian house rest))");
  assert.equal(shape((await ask("news and italian side by side")).root), "row(diary col(row(italian news) house rest))");
  assert.equal(shape((await ask("put the house on the left")).root), "row(house col(news diary) col(italian rest))");
  assert.match(shape((await ask("last night beside news")).root), /row\(news night\)/);
});

test("what is not there is named", async () => {
  assert.equal(await said("diary beside xyzzy"), "Nothing here is called “xyzzy”. Start a part for it?");
  const lisbon = pages[1];
  const add = await ask("make the house bigger", lisbon);
  assert.equal(add.say, "The house is not on this page. Add it?");
  assert.equal(add.button, "Add it");
  assert.match(shape(add.root), /house/);
  assert.match(await said("swap diary and italian", lisbon), /^Italian is not on this page/);
  assert.equal(await said("make the diary bigger", { ...lisbon, root: { t: "leaf", id: "a", on: 0, tabs: [{ id: "a", part: "diary" }] } }), "Diary has the whole page already.");
  assert.equal(await said("show the house as a newspaper"), "The house has too little in it to be shown as a newspaper.");
  assert.match(await said("move the piano please"), /not understood/);
});

test("opening, adding, taking away", async () => {
  assert.deepEqual((await ask("open boiler service")).run, ["open", "The house/Boiler service"]);
  assert.equal((await ask("go to lisbon")).go, "lisbon");
  assert.equal((await ask("open the diary")).go, "part:diary");
  assert.equal((await ask("open last night")).go, "form:night");
  assert.match(shape((await ask("add boiler service")).root), /Boiler service/);
  assert.equal((await ask("only news")).run[0], "fill");
  assert.equal(await said("add news"), "News is here already. Show where?");
  assert.equal(shape((await ask("remove news")).root), "row(diary col(italian house rest))");
  assert.equal((await ask("delete boiler service")).remove, "The house/Boiler service");
  const draft = { pages };
  (await ask("remove back to lisbon")).edit(draft);
  assert.deepEqual(draft.pages.map((p) => p.id), ["today"]);
});

test("sizes, places, text and looks", async () => {
  const bigger = await ask("make news bigger");
  const size = (root) => [root.size[0], root.kids[0].size[0]];
  const [was, now] = [size(pages[0].root), size(bigger.root)];
  assert.ok(now[0] > was[0] && now[1] > was[1]);
  assert.equal(shape((await ask("swap diary and news")).root), "row(col(diary news) col(italian house rest))");
  const draft = { look: { size: 1 } };
  (await ask("bigger text")).edit(draft);
  assert.equal(draft.look.size, 2);
  (await ask("make the letters smaller")).edit(draft);
  assert.equal(draft.look.size, 0);
  (await ask("dark mode")).edit(draft);
  assert.equal(draft.look.mode, "dark");
  assert.deepEqual((await ask("ink look")).run, ["look", "ink"]);
  assert.match(await said("use the pink look"), /There are Clear, Ink/);
  assert.deepEqual((await ask("make it free")).run, ["layout", "free"]);
  assert.equal(await said("tidy"), "Today is tidy already.");
});

test("pages and parts from any word", async () => {
  const page = await ask("make a page for lisbon");
  assert.equal(page.page.name, "Lisbon");
  assert.equal(page.parts.at(-1).about, "lisbon");
  assert.equal(page.parts.at(-1).form, "year");
  assert.ok(leaves(page.page.root).length > 1);
  assert.equal((await ask("page about kites")).page.root, null);
  const part = await ask("make a part about kites");
  assert.deepEqual([part.parts.at(-1).title, part.go], ["Kites", "part:kites"]);
  assert.equal((await ask("new part for news")).go, "part:news");
  assert.equal(named("house", parts.list).id, "house");
  const again = newPage("Diary", await world());
  assert.equal(again.parts, undefined);
});

test("names", async () => {
  assert.equal((await ask("rename the house to home")).parts.find((p) => p.id === "house").title, "Home");
  const draft = structuredClone({ pages });
  (await ask("rename today to morning")).edit(draft);
  assert.equal(draft.pages[0].name, "Morning");
  assert.deepEqual((await ask("rename boiler service to heating")).run, ["open", "The house/Boiler service"]);
  assert.deepEqual((await ask("write a note about bread")).run, ["write", "Bread"]);
});

test("honest answers, and names as they were written", async () => {
  const kites = await ask("open Kites");
  assert.deepEqual([kites.mild, kites.go, kites.button], [true, "part:kites", "Start the part"]);
  assert.match(await said("open caffeine"), /^There is no note called Caffeine. Make a part/);
  assert.deepEqual((await ask("show me the diary")).run, ["put", "part:diary"]);
  assert.equal(await said("add caffeine"), "Add everything about Caffeine to this page");
  assert.equal(await said("delete the part news"), "News is a part of your folder, so it stays. You can take it off a page.");
  assert.equal((await ask("delete the note boiler service")).remove, "The house/Boiler service");
  assert.match(await said("delete caffeine"), /nothing to remove/);
  assert.deepEqual((await ask("make a page for McCartney")).page.name, "McCartney");
  assert.deepEqual((await ask("remember to call Dr Berg")).run, ["write", "Call Dr Berg"]);
  assert.deepEqual((await ask("quiz me on italian")).run, ["quiz", "italian"]);
  const draft = { look: { size: 1, dense: 1, hue: 262, ink: true }, column: true };
  for (const words of ["make it green", "more space", "hide the column"]) (await ask(words)).edit(draft);
  assert.deepEqual(draft, { look: { size: 1, dense: 2, hue: 158, ink: false }, column: false });
  assert.deepEqual((await ask("change my colours")).run, ["yours"]);
});

test("a wall stays a wall", async () => {
  const free = { ...pages[0], layout: "free", data: { free: { at: { news: { x: 0, y: 0, w: 400, h: 400, z: 1 }, diary: { x: 500, y: 0, w: 300, h: 300, z: 2 } }, areas: [] } } };
  const after = async (words) => {
    const draft = structuredClone({ pages: [free] });
    (await ask(words, free)).edit(draft);
    return draft.pages[0];
  };
  assert.equal((await after("make news bigger")).data.free.at.news.w, 500);
  assert.deepEqual((await after("swap news and diary")).data.free.at.news, { x: 500, y: 0, w: 400, h: 400, z: 1 });
  assert.match(shape((await after("add boiler service")).root), /Boiler service/);
  assert.match(await said("diary beside italian", free), /and make the page tidy$/);
});

test("ordinary words are for searching", async () => {
  for (const words of ["boiler", "where did we eat sardines", "why bread rises", "a week in lisbon", "what helps me sleep", "last morning", "when to salt", ""]) assert.equal(does(await ask(words)), false, words);
  for (const words of ["boiler", "why italians never order", "quiet sunday", "first dinner in the new kitchen"]) assert.equal(await ask(words), null, words);
});

test("nothing is changed by asking", async () => {
  const before = JSON.stringify([pages, parts]);
  await ask("diary beside lisbon");
  await ask("show the diary as a list");
  assert.equal(JSON.stringify([pages, parts]), before);
});
