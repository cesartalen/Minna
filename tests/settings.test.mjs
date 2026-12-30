// What plugins lend each other, and what a person can choose about them.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors, expected;
beforeEach(() => start());
async function start(options) {
  await context?.close();
  context = await app.context(options);
  page = await context.newPage();
  page.setDefaultTimeout(10_000);
  [errors, expected] = [[], undefined];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(app.url, { timeout: 30_000 });
  await page.waitForFunction(() => window.minna?.notes.all.length && document.querySelector("[data-leaf]"));
}
afterEach(() => assert.deepEqual(errors.filter((e) => !expected?.test(e)), []));

const until = (what, arg) => page.waitForFunction(what, arg);
const deny = (id) => page.evaluate((id) => minna.deny(id), id);
/** Turns it on with this in `start`. */
async function allow(id, code) {
  await page.unroute(`**/plugins/${id}/*/main.js`);
  await page.route(`**/plugins/${id}/*/main.js`, (route) => route.fulfill({ contentType: "text/javascript", body: `export function start(minna) { (window.M ??= {})["${id}"] = minna;\n${code}\n}` }));
  await page.evaluate((id) => minna.allow(id, "1"), id);
}
/** Runs the code of a function in the page, and tells what came of it, or why not. */
const tried = (run) => page.evaluate(run).then((x) => x, (e) => e.message);

const LENDS = `minna.add("tool", { id: "tides", version: window.version ?? 2,
  next: (place) => place + " at noon",
  later: async (n) => n + 1,
  throws() { throw new Error("no such place"); },
  hangs: () => new Promise(() => {}),
  writes: () => minna.core.create("Diary", "# Made by a tool"),
  put: (text) => minna.writing.put(text),
});`;
const BORROWS = `if (!window.alone) minna.watch(() => minna.get("tool", "tides"), (tides) => { (window.seen ??= []).push(tides ? tides.version : null); window.tides = tides; });`;

for (const order of [["hello", "hook-b"], ["hook-b", "hello"]])
  test(`one plugin uses another, ${order.join(" before ")}, and nothing hangs when that one goes`, async () => {
    for (const id of order) await allow(id, id === "hello" ? LENDS : BORROWS);
    await until(() => window.tides);
    assert.deepEqual(await page.evaluate(() => seen), order[0] === "hello" ? [2] : [null, 2]);
    assert.equal(await tried(() => tides.next("Lisbon")), "Lisbon at noon");
    assert.equal(await tried(() => tides.later(1)), 2);
    assert.match(await tried(() => tides.throws()), /no such place/);
    // It goes in the middle of an answer.
    await page.evaluate(() => { window.old = tides; window.answer = tides.hangs().then(() => "came", (e) => e.message); });
    await deny("hello");
    assert.equal(await page.evaluate(() => answer), 'the plugin Hello is not on any more, or has taken "tides" away');
    assert.match(await tried(() => old.next("Lisbon")), /not on any more/);
    assert.equal(await page.evaluate(() => tides), undefined);
    // It comes back as another version.
    await page.evaluate(() => (window.version = 3));
    await allow("hello", LENDS);
    await until(() => window.tides?.version === 3);
    assert.equal(await tried(() => tides.next("Porto")), "Porto at noon");
    assert.match(await tried(() => old.next("Porto")), /not on any more/);
    // And the one that asked goes.
    await page.evaluate(() => { window.answer = tides.hangs().then(() => "came", () => "ended"); });
    await deny("hook-b");
    assert.equal(await page.evaluate(() => answer), "ended");
    assert.equal(await tried(() => tides.next("Porto").then(() => "went on", () => "ended")), "ended");
  });

test("who uses whom is told in Settings, and what a tool does is done by the one that has it", async () => {
  await allow("hello", LENDS);
  await allow("hook-b", BORROWS);
  await page.evaluate(() => minna.run("settings"));
  await page.locator("#plugin-hook-b").getByText("On. It uses Hello.").waitFor();
  await page.evaluate(() => minna.core.on("changed", (c) => c.notes.length && (window.by = c.plugin)));
  await page.evaluate(() => tides.writes());
  await until(() => window.by === "hello");
  await deny("hello");
  await page.evaluate(() => (window.alone = true));
  await allow("hook-b", BORROWS);
  await page.locator("#plugin-hook-b").getByText(/^On$/).waitFor();
});

test("two that lend the same thing: the last one does, and the person can choose", async () => {
  await allow("hello", LENDS);
  await allow("hook-a", LENDS.replace("at noon", "at night"));
  await allow("hook-b", BORROWS);
  assert.equal(await tried(() => tides.next("Porto")), "Porto at night");
  await page.evaluate(() => minna.run("settings"));
  await page.getByRole("radiogroup", { name: "The tool tides" }).getByRole("radio", { name: "Hello" }).click();
  await until(() => seen.length > 1);
  assert.equal(await tried(() => tides.next("Porto")), "Porto at noon");
});

const FIELDS = `minna.add("settings", { id: minna.id, fields: [
  { id: "place", title: "Place", more: "Where you look at the sea.", type: "text", value: "Lisbon" },
  { id: "glasses", title: "Glasses a day", type: "number", value: 8, min: 1, max: 20 },
  { id: "loud", title: "Say it aloud", type: "switch", value: false },
  { id: "size", title: "Size", type: "choice", value: "s", options: [["s", "Small"], ["l", "Large"]] },
  { id: "days", title: "Days", type: "list", value: ["Monday"] },
  { id: "note", title: "Put it in", type: "note", value: "" },
  { id: "folder", title: "New ones go to", type: "folder", value: "" },
] });
const all = () => Object.fromEntries(["place", "glasses", "loud", "size", "days", "note", "folder"].map((id) => [id, minna.settings.get(id)]));
window.begun = all();
minna.watch(all, (now) => { window.now = now; });`;
const STANDARD = { place: "Lisbon", glasses: 8, loud: false, size: "s", days: ["Monday"], note: "", folder: "" };
const FILE = ".minna/data/hello/settings.json";
const inFile = () => page.evaluate(async (id) => (await minna.core.read([id]))[0]?.text ?? null, FILE);
const put = (text) => page.evaluate(async ([id, text]) => { const [now] = await minna.core.read([id]); await minna.core.write(id, now?.head ?? 0, text, "outside"); }, [FILE, text]);
const now = (key, value) => until(([key, value]) => JSON.stringify(window.now[key]) === JSON.stringify(value), [key, value]);
async function opened() {
  await page.evaluate(() => minna.run("settings"));
  const own = page.locator("#plugin-hello");
  await own.locator("summary").click();
  return own;
}

test("every kind of setting: the plugin hears of it, it is kept in a file, and it can be undone", async () => {
  await allow("hello", FIELDS);
  assert.deepEqual(await page.evaluate(() => begun), STANDARD);
  assert.equal(await inFile(), null, "nothing is written before somebody has chosen");
  const own = await opened();
  await own.getByLabel("Place").fill("Porto");
  await page.keyboard.press("Tab");
  await page.keyboard.type("1");
  await now("place", "Porto"); // the first is saved in the middle of the second
  await page.waitForTimeout(100);
  await page.keyboard.type("2");
  await page.keyboard.press("Tab");
  await now("glasses", 12);
  await page.keyboard.press("Space");
  await now("loud", true);
  await own.getByRole("combobox", { name: "Size" }).selectOption({ label: "Large" });
  await now("size", "l");
  await own.getByLabel("Days").fill("Monday\n\n Friday ");
  await own.getByLabel("Put it in").fill("Boiler service");
  await own.getByLabel("New ones go to").fill("the house");
  await page.keyboard.press("Tab");
  await now("folder", "The house");
  assert.deepEqual(await page.evaluate(() => window.now), { place: "Porto", glasses: 12, loud: true, size: "l", days: ["Monday", "Friday"], note: "The house/Boiler service", folder: "The house" });
  assert.deepEqual(JSON.parse(await inFile()), await page.evaluate(() => window.now));
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/settings-wide.png` });
  assert.equal(await own.getByLabel("New ones go to").inputValue(), "The house", "as it is called");
  await page.evaluate(() => minna.undo());
  await now("folder", "");
  await until(() => [...document.querySelectorAll("#plugin-hello input")].at(-1).value === "");
  for (let i = 0; i < 6; i++) await page.evaluate(() => minna.undo());
  await until((s) => JSON.stringify(window.now) === s, JSON.stringify(STANDARD));
  await page.evaluate(() => minna.redo());
  await now("place", "Porto");
  // It begins with what was chosen, and not with the standard.
  await deny("hello");
  await page.locator("#plugin-hello details").waitFor({ state: "detached" });
  await allow("hello", FIELDS);
  assert.equal(await page.evaluate(() => begun.place), "Porto");
});

test("what is wrong is not kept, and an empty number is the standard one", async () => {
  await allow("hello", FIELDS);
  const own = await opened();
  const says = (text) => page.getByText(text).waitFor();
  for (const [label, wrong, said, back] of [["Glasses a day", "21", "“Glasses a day” takes a number from 1 to 20, so it is as it was.", "8"], ["Put it in", "No such note", "“Put it in” takes a note that exists, so it is as it was.", ""], ["New ones go to", "Nowhere", "“New ones go to” takes a folder that exists, so it is as it was.", ""]]) {
    await own.getByLabel(label).fill(wrong);
    await page.keyboard.press("Tab");
    await says(said);
    assert.equal(await own.getByLabel(label).inputValue(), back);
  }
  assert.equal(await inFile(), null);
  await own.getByLabel("Glasses a day").fill("5");
  await page.keyboard.press("Tab");
  await now("glasses", 5);
  await own.getByLabel("Glasses a day").fill("");
  await page.keyboard.press("Tab");
  await now("glasses", 8);
  assert.deepEqual(JSON.parse(await inFile()), {});
  assert.equal(await own.getByLabel("Glasses a day").inputValue(), "8");
});

test("others change the file: what fits is taken at once, the rest is the standard, and nothing is lost from it", async () => {
  await put(`{ "place": "Faro", "glasses": "many", "loud": 1, "size": "xl", "days": "Monday", "old": { "kept": true } }`);
  await allow("hello", FIELDS);
  assert.deepEqual(await page.evaluate(() => begun), { ...STANDARD, place: "Faro" });
  await until(() => window.report?.includes('"glasses" takes a number from 1 to 20, so it has its standard value'));
  assert.match(await page.evaluate(() => report), /"size" takes one of s and l/);
  await opened();
  await page.locator("#plugin-hello").getByRole("switch", { name: "Say it aloud" }).check();
  await now("loud", true);
  assert.deepEqual(JSON.parse(await inFile()), { place: "Faro", glasses: "many", loud: true, size: "xl", days: "Monday", old: { kept: true } });
  await put(`{ "place": "Sines", "glasses": 3 }`);
  await now("glasses", 3);
  await until(() => document.querySelector("#plugin-hello input").value === "Sines");
  for (const broken of ["{ oh", "[1]", "null", "7"]) {
    await put(broken);
    await until((s) => JSON.stringify(window.now) === s, JSON.stringify(STANDARD));
    await put(`{ "place": "Sines" }`);
    await now("place", "Sines");
  }
  await until(() => window.report?.includes("settings.json: it cannot be read, so all have their standard values"));
  // Whatever the browser says is wrong, nothing of what is written there is told on.
  for (const broken of ['{ "place": https://a.test/private-1 }', '{ "place": "https://a.test/private-1', 'private-1']) {
    await page.evaluate(() => (window.report = ""));
    await put(`{ "place": "Sines" }`);
    await put(broken);
    await until(() => window.report?.includes("it cannot be read"));
    assert.ok(!(await page.evaluate(() => report)).includes("private"));
  }
});

test("a plugin sets its own, many at once, and what it describes wrongly is said and left out", async () => {
  await allow("hello", `minna.add("settings", { id: "hello", fields: [
    { id: "a", type: "number", value: 0 }, { id: "b", type: "number", value: 0 }, { id: "a", type: "text", value: "" },
    { type: "text", value: "" }, null, { id: "c", type: "colour", value: "red" }, { id: "d", type: "choice", value: "x", options: ["y"] }, { id: "e", type: "number", value: "8" },
  ] });`);
  const own = await opened();
  assert.equal(await own.locator("details > div").count(), 2);
  for (const what of ['"a" is there twice', "a field has no id", '"c" has the type "colour", but there is only text', '"d" takes one of y, but not its own', '"e" takes a number, but not its own']) await until((what) => window.report?.includes(what), what);
  await page.evaluate(() => Promise.all([1, 2, 3].flatMap((n) => [M.hello.settings.set("a", n), M.hello.settings.set("b", n * 10)])));
  assert.deepEqual(JSON.parse(await inFile()), { a: 3, b: 30 });
  assert.match(await tried(() => M.hello.settings.set("a", "x").then(() => "kept")), /"a" takes a number/);
  assert.equal(await tried(() => M.hello.settings.get("zz") ?? "none"), "none");
  await deny("hello");
  assert.equal(await tried(() => M.hello.settings.set("a", 9).then(() => "kept", () => "refused")), "refused");
  assert.equal(await page.evaluate(() => M.hello.settings.get("a") ?? "none"), "none");
});

test("a plugin says in Settings how one begins, as long as it is on", async () => {
  const line = page.locator("#plugin-hello").getByText("Press Add and choose Tides.");
  await allow("hello", `minna.add("settings", { id: "hello", more: "Press Add and choose Tides.", fields: [] });`);
  await page.evaluate(() => minna.run("settings"));
  await line.waitFor();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/settings-begin.png` });
  await deny("hello");
  await line.waitFor({ state: "detached" });
  await allow("hook-b", `minna.add("settings", { id: "hook-b", more: { no: 1 }, fields: [] });`);
  await until(() => window.report?.includes('"more" must be a text'));
});

test("whatever is wrong with what a plugin says, Settings opens and it can be turned off", async () => {
  const bad = {
    '"x" has the same option twice': `{ id: "x", type: "choice", value: "a", options: ["a", "a"] }`,
    "it broke": `{ id: "x", type: "text", value: "", get title() { throw new Error("it broke"); } }`,
    '"x" has a title that is not a text': `{ id: "x", type: "text", value: "", title: Object.create(null) }`,
    "a field has no id": `{ id: Symbol("x"), type: "text", value: "" }`,
    '"x" has options that are not': `{ id: "x", type: "choice", value: "a", options: { a: 1 } }`,
    '"y" has options that are not': `{ id: "y", type: "choice", value: "a", options: ["a", null] }`,
    '"x" has the type "Symbol(q)"': `{ id: "x", type: Symbol("q"), value: "" }`,
    '"x" has a limit that is not': `{ id: "x", type: "number", value: 1, min: "none" }`,
  };
  await allow("hello", `minna.add("settings", { id: "hello", fields: [${Object.values(bad)}, { id: "good", title: "Good", type: "text", value: "" }] });`);
  for (const says of Object.keys(bad)) await until((says) => window.report?.includes(says), says);
  const own = await opened();
  await own.getByLabel("Good").waitFor();
  assert.equal(await own.locator("details > div").count(), 1);
  await own.getByRole("button", { name: "Turn off Hello" }).click();
  await own.getByRole("button", { name: "Turn on Hello" }).waitFor();
  await page.keyboard.press("Escape");
  // One that has no fields, and entries of other kinds.
  await allow("hook-a", `for (const [kind, entry] of [["settings", { id: "hook-a" }], ["form", { id: "f", title: Object.create(null) }], ["command", { id: Symbol("c"), title: "C", run() {} }], ["command", null],
    ["command", { id: "k", title: "K", key: 5, run() {} }], ["form", { id: "s", title: "S", sizes: 3, mount() {} }], ["look", { id: "l", title: "L", vars: { "--ink": Object.create(null) } }]]) minna.add(kind, entry);
    minna.add("form", { id: "waits", title: "Waits", waits() { throw new Error("no count"); }, fits(notes) { throw new Error("no fit"); }, mount() {} });`);
  for (const says of ['"fields" must be a list', '"f": "title" must be a text', '"id" must be a text', "there is nothing to add", '"k": "key" must be a text', '"s": "sizes" must be like', '"l": every variable']) await until((says) => window.report?.includes(says), says);
  await until(() => window.report?.includes("no count"));
  expected = /no count|no fit/;
  await page.evaluate(() => minna.run("settings"));
  await page.getByRole("button", { name: "Turn off Hook A" }).click();
  await page.getByRole("button", { name: "Turn on Hook A" }).waitFor();
});

test("what an entry says is taken when it is added: nothing it does later stops the page where it is drawn", async () => {
  const kinds = {
    command: `{ at: ["bar", "page", "sheet", "note", "words", "line"], run() {} }`, form: `{ least: [100, 100], sizes: [["Small", 0, 0]], mount() {} }`, look: `{ vars: { "--x": "1" }, dark: { "--x": "2" } }`, piece: `{ mount() {} }`,
    layout: `{ mount() {} }`, extra: `{ at: "bar", mount() {} }`, tool: `{ f() {} }`, file: `{ mount() {} }`, hook: `{ every: 60, after() {}, tick() {} }`, suggest: `{ offer() {} }`, mark: `{ find: () => [] }`, drawing: `{ fits: () => false, mount() {} }`,
  };
  const add = `const late = (e) => { for (const k of Object.keys(e)) { const v = e[k]; Object.defineProperty(e, k, { enumerable: true, get() { if (window.boom) throw new Error("late " + k); return v; } }); } return e; };
    for (const [kind, e] of Object.entries({ ${Object.entries(kinds).map(([k, v]) => `${k}: ${v}`)} })) {
      const title = "Two " + kind + "W".repeat(200000);
      if (kind !== "file") minna.add(kind, late({ ...e, id: "late", title }));
      if (kind !== "file") { const o = { ...e, id: "changed", title }; minna.add(kind, o); Object.assign(o, { title: Object.create(null), key: 5, at: 7, least: "x", sizes: 5, vars: 1, id: null }); }
    }`;
  await allow("hello", add);
  await allow("hook-a", add);
  await page.evaluate(() => (window.boom = true));
  await page.evaluate(() => minna.run("settings"));
  const own = page.locator("#plugin-hello");
  await own.waitFor();
  assert.equal(await page.locator(".choice").count(), 22, "two of each kind but files");
  assert.match(await page.locator("[id='use-form:late']").innerText(), /^Two formW{92}$/);
  assert.equal(await own.evaluate((e) => { const d = e.closest("dialog, [role=dialog]"); return d.scrollWidth > d.clientWidth; }), false);
  await page.keyboard.press("Escape");
  // All other places that draw them.
  await page.getByRole("button", { name: /^Two command/ }).first().waitFor({ state: "attached" });
  for (const one of ["yours", "help", "find"]) {
    await page.evaluate((one) => minna.run(one), one);
    await page.waitForTimeout(200);
    await page.keyboard.press("Escape");
  }
  await page.evaluate(() => minna.run("settings"));
  for (const name of ["Hello", "Hook A"]) await page.getByRole("button", { name: `Turn off ${name}` }).click();
  await page.getByRole("button", { name: "Turn on Hook A" }).waitFor();
  assert.doesNotMatch(await page.evaluate(() => window.report), /late |has a problem/);
});

test("fields named as what every object has are settings like others", async () => {
  await allow("hello", `minna.add("settings", { id: "hello", fields: ["constructor", "toString", "__proto__"].map((id) => ({ id, title: id, type: "text", value: "standard" })) });`);
  assert.deepEqual(await page.evaluate(() => ["constructor", "toString", "__proto__"].map((id) => M.hello.settings.get(id))), ["standard", "standard", "standard"]);
  await page.evaluate(() => M.hello.settings.set("__proto__", "mine"));
  assert.equal(await page.evaluate(() => M.hello.settings.get("__proto__")), "mine");
  await page.waitForTimeout(500);
  assert.doesNotMatch(await page.evaluate(() => window.report), /takes a text/);
});

test("what is typed in a setting is not replaced by an agent, and is kept when the window closes", async () => {
  await allow("hello", FIELDS + `minna.leaving(() => new Promise(() => {})); minna.leaving(() => { window.left = true; }); minna.leaving(() => { throw new Error("no leave"); });`);
  const own = await opened();
  await own.getByLabel("Place").fill("Por");
  await put(`{ "place": "Faro", "glasses": 3 }`);
  await now("glasses", 3);
  await until(() => document.querySelectorAll("#plugin-hello input")[1].value === "3");
  assert.equal(await own.getByLabel("Place").inputValue(), "Por");
  await page.keyboard.type("to");
  const from = Date.now();
  await page.evaluate(() => dispatchEvent(new Event("closing")));
  await now("place", "Porto");
  assert.deepEqual(JSON.parse(await inFile()), { place: "Porto", glasses: 3 });
  assert.equal(await page.evaluate(() => window.left), true);
  await until(() => window.report?.includes("no leave"));
  assert.ok(Date.now() - from < 5000, "the one that never answers does not hold it");
});

test("on a phone the fields are as wide as the page, and each is told by its name", async () => {
  await start({ viewport: { width: 390, height: 800 } });
  await allow("hello", FIELDS);
  const own = await opened();
  await own.getByLabel("Days").scrollIntoViewIfNeeded();
  assert.equal(await page.evaluate(() => { const d = document.querySelector("#plugin-hello").closest("dialog, [role=dialog]"); return d.scrollWidth > d.clientWidth; }), false);
  const sizes = await own.locator("details > div").evaluateAll((all) => all.map((d) => { const e = d.lastElementChild.matches("datalist") ? d.children[d.children.length - 2] : d.lastElementChild; const r = e.getBoundingClientRect(); return [e.type, Math.round(r.width), Math.round(r.height), Math.round(d.getBoundingClientRect().width)]; }));
  for (const [type, w, h, all] of sizes) assert.ok(type === "checkbox" ? h >= 24 : w === all && h >= 44, JSON.stringify(sizes));
  assert.equal(await own.getByRole("textbox", { name: "Place", exact: true }).evaluate((e) => document.getElementById(e.getAttribute("aria-describedby")).textContent), "Where you look at the sea.");
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/settings-phone.png` });
});

test("a plugin opens its own settings for the person", async () => {
  await start();
  await allow("hello", FIELDS);
  await page.evaluate(() => minna.run("settings", "hello"));
  const its = page.locator("#plugin-hello details");
  await until(() => document.querySelector("#plugin-hello details")?.open);
  await page.waitForTimeout(100);
  const box = await its.locator("summary").boundingBox();
  assert.ok(box.y > 0 && box.y < 800, `${box.y}`);
});

test("a secret: Windows keeps it, and it is neither shown, nor in the file, nor in what is said", async () => {
  await allow("outside", `minna.add("settings", { id: "outside", fields: [{ id: "key", title: "Key", type: "secret" }, { id: "place", type: "text", value: "" }] });
    minna.watch(() => minna.settings.get("key"), (mark) => (window.marks ??= []).push(mark));`);
  await until(() => marks?.at(-1) === "");
  await page.evaluate(() => minna.run("settings"));
  const own = page.locator("#plugin-outside");
  await own.locator("summary").click();
  const field = own.getByLabel("Key", { exact: true });
  await field.fill("  pass word-1 ");
  await page.keyboard.press("Tab");
  await until(() => marks.at(-1));
  assert.deepEqual([await field.inputValue(), await field.getAttribute("placeholder"), await field.getAttribute("type")], ["", "Kept, and not shown", "password"]);
  assert.equal(await page.evaluate(() => M.outside.secrets.get("key")), "pass word-1");
  // Another one gives another mark, also when the plugin does it itself.
  const first = await page.evaluate(() => marks.at(-1));
  await page.evaluate(() => M.outside.secrets.set("key", "word-2"));
  assert.notEqual(await page.evaluate(() => marks.at(-1)), first);
  assert.match(await tried(() => M.outside.settings.set("key", "word-3")), /use minna.secrets.set/);
  // Escape drops what is half typed.
  await page.getByLabel("Key", { exact: true }).pressSequentially("half");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => M.outside.secrets.get("key")), "word-2");
  if (!(await page.getByRole("dialog").count())) {
    await page.evaluate(() => minna.run("settings"));
    await page.locator("details", { has: page.getByLabel("Key", { exact: true }) }).locator("summary").click();
  }
  // What somebody writes in the file is not taken for one, and it is said without what it is.
  await page.evaluate(() => minna.core.write(".minna/data/outside/settings.json", 0, JSON.stringify({ key: "word-4", place: "Sines" }), ""));
  await until(() => M.outside.settings.get("place") === "Sines" && window.report?.includes('"key" takes nothing here'));
  const all = await page.evaluate(() => [report, document.body.innerHTML, JSON.stringify(localStorage), JSON.stringify(sessionStorage), JSON.stringify(M.outside.state.remembered), marks.join()].join());
  assert.doesNotMatch(all, /word-[123]/);
  await own.getByRole("button", { name: "Take away Key" }).click();
  await until(() => marks.at(-1) === "");
  assert.equal(await page.evaluate(() => M.outside.secrets.get("key")), null);
  assert.ok(await field.evaluate((e) => e === document.activeElement));
  // A function gets what is there just then.
  await page.evaluate(() => Promise.all([M.outside.settings.set("place", "a"), M.outside.settings.set("place", (now) => `${now}b`)]));
  assert.equal(await page.evaluate(() => M.outside.settings.get("place")), "ab");
  // Without the power there is no such field.
  await allow("hello", `minna.add("settings", { id: "hello", fields: [{ id: "key", type: "secret" }] });`);
  await until(() => window.report?.includes('"secrets" is not among "powers"'));
});

test("a plugin cannot fill what Minna keeps, neither at once nor bit by bit", async () => {
  expected = /remember too much/;
  await allow("hello", "");
  await allow("hook-b", "");
  const kept = (key) => page.evaluate((key) => minna.core.settings("app").then((all) => JSON.stringify(all[key] ?? null)), key);
  const big = () => page.evaluate(() => {
    const { hello } = M;
    const tries = { remember: () => hello.remember("hello/x", "x".repeat(1_100_000)), change: () => hello.change("", (draft) => void (draft.plugins.hello = "x".repeat(1_100_000))), go: () => hello.go("today", "x".repeat(1_100_000)) };
    return Object.entries(tries).map(([what, run]) => { try { run(); return `${what} was let through`; } catch (e) { return e.message; } });
  });
  for (const said of await big()) assert.match(said, /^the plugin hello wants Minna to remember too much/);
  // Many small ones come to an end too, and one that changes what it has does not.
  const small = await page.evaluate(() => { let n = 0; try { for (; n < 100; n++) M.hello.remember(`hello/${n}`, "x".repeat(9_000)); } catch {} return n; });
  assert.equal(small, 11);
  await page.evaluate(() => { for (let i = 0; i < 100; i++) M.hello.remember("hello/0", `${i}`.padEnd(9_000)); });
  // Another plugin has its own room, and Minna's own is kept as before.
  await page.evaluate(() => { M["hook-b"].remember("hook-b/x", "mine".repeat(20_000)); minna.remember("jot", "half written"); minna.change("Larger", (draft) => void (draft.look.size = 2)); return minna.keep?.(); });
  await page.waitForTimeout(600);
  const all = await kept("remembered");
  assert.ok(all.includes("half written") && all.includes("minemine") && all.length < 250_000);
  assert.equal(JSON.parse(await kept("arrangement")).look.size, 2);
});

/** Opens a note and writes in it, and it must be in the file. */
async function saves(words) {
  await page.evaluate(() => minna.run("edit", "The house/Boiler service"));
  await page.locator("section.beside .ed:focus").waitFor();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(words);
  await page.waitForFunction(async (words) => (await minna.core.read(["The house/Boiler service"]))[0].text.includes(words), words);
}

test("watch says only what has become another, so that what it does can add an entry", async () => {
  await allow("hello", `
    let mark, off;
    window.runs = [];
    minna.watch(() => ({ glasses: minna.state.remembered["hello/n"] ?? 1, parts: minna.notes.parts.map((p) => p.id) }), ({ glasses }) => {
      runs.push(glasses);
      off?.();
      off = minna.add("mark", { id: "hello", find: () => [] });
    });
    minna.watch(() => minna.state.remembered["hello/n"], () => setTimeout(() => { mark?.(); mark = minna.add("mark", { id: "hello-2", find: () => [] }); }));`);
  await page.waitForTimeout(300);
  assert.deepEqual(await page.evaluate(() => runs), [1]);
  await page.evaluate(() => { M.hello.remember("hello/n", 2); });
  await until(() => runs.length === 2);
  await page.evaluate(() => { M.hello.remember("hello/n", 2); M.hello.add("command", { id: "hello-more", title: "More", run() {} }); });
  await page.waitForTimeout(300);
  assert.deepEqual(await page.evaluate(() => runs), [1, 2]);
  await saves("quite calm");
});

test("a plugin that goes round for ever is ended and named, at once or later, and what is written is saved", async () => {
  expected = /goes round for ever|without end/;
  // How many go in a second is another thing on each computer, so no time goes while they run.
  const still = "const real = performance.now, at = performance.now(); performance.now = () => at; window.clock = () => (performance.now = real);";
  await allow("hello", `${still} let off; window.runs = 0;
    minna.watch(() => [minna.list("mark").length, Math.random()], () => { runs++; off?.(); off = minna.add("command", { id: "hello-" + runs, title: "Hello", run() {} }); });`);
  await until(() => window.report?.includes("Hello (hello): runs") && window.report.includes("watch goes round for ever"));
  await page.evaluate(() => clock());
  assert.equal(await page.evaluate(() => runs), 300);
  await saves("after the first");
  await allow("hook-b", `${still} let off; window.turns = 0;
    minna.watch(() => [minna.list("mark").length, Math.random()], () => setTimeout(() => { turns++; off?.(); off = minna.add("mark", { id: "hook-b", find: () => [] }); }));`);
  await until(() => window.report?.includes('the mark "hook-b" is added again and again without end'));
  await page.evaluate(() => clock());
  const n = await page.evaluate(() => turns);
  await page.waitForTimeout(500);
  assert.ok((await page.evaluate(() => turns)) - n < 3, "and it is still");
  await saves("after the second");
});

test("one that goes round and is not caught keeps nothing from the file, and the core is not asked each time", async () => {
  await page.evaluate(() => { const { colours } = minna.core; window.told = 0; minna.core.colours = (...all) => (told++, colours(...all)); });
  await allow("hello", `let hue = 0; const go = () => { minna.change("", (draft) => void (draft.look.hue = hue++ % 360)); if (!minna.signal.aborted) setTimeout(go); }; go();`);
  await saves("in the middle of it");
  assert.ok((await page.evaluate(() => told)) < 20, `asked ${await page.evaluate(() => told)} times`);
});

test("what a plugin goes on with when it is off is written down for whoever makes it, and not told to the person", async () => {
  await allow("hello", `window.reads = 0; const ask = () => minna.core.read(["Diary/2026-12-20"]).then(() => reads++); setInterval(ask, 20); minna.signal.addEventListener("abort", () => Promise.resolve().then(() => { throw minna.signal.reason; }));
    for (let i = 0; i < 400; i++) ask();`);
  await until(() => reads > 400);
  await page.evaluate(() => { const { read } = minna.core; minna.core.read = (...all) => new Promise((ok) => setTimeout(ok, 200)).then(() => read(...all)); });
  await deny("hello");
  const before = await page.evaluate(() => reads);
  await until((before) => reads > before + 3, before);
  assert.equal(await page.getByText(/has a problem|without reason/).count(), 0);
  expected = /is not on any more/;
});
