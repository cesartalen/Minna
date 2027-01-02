// What other programs ask of Minna: links that begin with minna://, and `minna run` in a terminal.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors;
beforeEach(async () => {
  context = await app.context();
  page = await context.newPage();
  page.setDefaultTimeout(10_000);
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(app.url, { timeout: 30_000 });
  await page.waitForFunction(() => window.minna?.notes.all.length && document.querySelector("[data-leaf]"));
});
afterEach(async () => {
  assert.deepEqual(errors, []);
  await context.close();
});

const boiler = "The house/Boiler service";
const link = (link) => page.evaluate((link) => void computer.call(link), link);
const begin = (...words) => page.evaluate((words) => computer.call(words), words);
const answer = async (number) => {
  await page.waitForFunction((n) => computer.answers[n], number);
  return page.evaluate((n) => computer.answers[n], number);
};
const run = async (...words) => answer(await begin(...words));
const says = (text) => page.locator(".message", { hasText: text }).waitFor();
const beside = (title) => page.locator("section.beside", { hasText: title }).waitFor();
const on = () => page.evaluate(() => minna.allow("calls", "1"));

test("a link opens a note or a search, also over a dialog, and says so when there is none", async () => {
  await page.evaluate(() => minna.run("settings"));
  await page.locator("dialog").waitFor();
  await link(`minna://open?note=${encodeURIComponent(boiler)}`);
  await beside("Boiler service");
  assert.equal(await page.locator("dialog").count(), 0);
  await link("MINNA://find/?words=lisbon%20ferries");
  await page.waitForFunction(() => document.querySelector("#find")?.value === "lisbon ferries" && document.activeElement.id === "find");
  await page.locator("aside [data-note]", { hasText: "Lisbon adds early ferries" }).first().waitFor();
  await link("minna://find");
  await page.waitForFunction(() => document.querySelector("#find").value === "");
  await link("minna://open?note=Nowhere");
  await says("“Nowhere”, which is not in this folder");
  for (const odd of ["minna://", "minna:", "minna://open", "minna://run/calls-card", "minna://constructor", "minna://%zz", "minna://a b:c"]) {
    await page.evaluate(() => (minna.app.message = null));
    await link(odd);
    await page.waitForFunction(() => /link/.test(minna.app.message?.text));
  }
});

test("on a phone a link opens the note in front of a search", async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  await link("minna://find?words=ferries");
  await page.locator("aside [data-note]", { hasText: "Lisbon adds early ferries" }).first().waitFor();
  await link(`minna://open?note=${encodeURIComponent(boiler)}`);
  await beside("Boiler service");
  await page.waitForFunction(() => { const b = document.querySelector("section.beside").getBoundingClientRect(); return document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest("section.beside"); });
});

test("a link to a note that has only just been written waits for it", async () => {
  await link("minna://open?note=inbox/Fresh");
  await page.waitForTimeout(300);
  await page.evaluate(() => minna.core.create("inbox", "# Fresh\n\nwords\n"));
  await beside("Fresh");
});

test("what came before the window was ready is done when it is", async () => {
  await page.addInitScript(() => {
    let real;
    Object.defineProperty(window, "computer", { get: () => real, set(c) { (real = c).calls.push({ number: 1, link: "minna://open?note=The%20house/Boiler%20service", words: [] }); } });
  });
  await page.reload();
  await beside("Boiler service");
});

test("a plugin's link does nothing until the person presses", async () => {
  await on();
  await link("minna://run/calls-card?front=sol&back=sun+%3Cb%3E");
  await says("A link asks for “Add a card” in Calls, with front: sol, back: sun <b>.");
  assert.equal(await page.evaluate(() => window.told), undefined);
  await page.getByRole("button", { name: "Do it" }).click();
  assert.deepEqual(await page.evaluate(() => window.told), [{ front: "sol", back: "sun <b>" }]);
  // One for a terminal is not for links, nor the other way.
  await link("minna://run/calls-words?a=b");
  await says("Nothing in Minna answers");
  assert.equal((await run("calls-card"))[0], 2);
});

test("a terminal gets what a plugin answers, and what went wrong", async () => {
  assert.match((await run())[1], /^No plugin/);
  await on();
  const [code, all] = await run();
  assert.equal(code, 0);
  assert.match(all, /^minna run calls-words {2}Say the words\. All of them\nminna run calls-data\n/);
  assert.doesNotMatch(all, /card|odd/);
  assert.deepEqual(JSON.parse((await run("--json"))[1])[0], { id: "calls-words", title: "Say the words", more: "All of them" });
  assert.deepEqual(await run("calls-words", "a b", "--json", ""), [0, "a b|--json|\n"]);
  assert.deepEqual(await run("calls-data"), [0, '{"due":3,"words":"å"}\n']);
  assert.deepEqual(await run("calls-nothing"), [0, "Done.\n"]);
  assert.deepEqual(await run("calls-fails"), [1, "there is no such deck\n"]);
  assert.deepEqual(await run("calls-later"), [1, "not today\n"]);
  assert.equal((await run("calls-what"))[0], 2);
  // One that thinks holds up nobody.
  const slow = await begin("calls-never");
  assert.equal((await run("calls-words", "x"))[1], "x\n");
  await page.evaluate(() => answerNow("at last"));
  assert.deepEqual(await answer(slow), [0, "at last\n"]);
  const cut = await begin("calls-never");
  await page.waitForFunction(() => !computer.calls.length);
  await page.evaluate(() => minna.deny("calls"));
  assert.match((await answer(cut))[1], /is not on any more/);
  assert.equal((await run("calls-words"))[0], 2);
});

test("what a plugin does for another program is told by its name", async () => {
  await on();
  assert.match((await run("calls-make", "Sol"))[1], /^made .*Sol/);
  const last = await page.evaluate(async () => (await minna.core.changes(0, "outside")).list[0]);
  assert.deepEqual([last.plugin, last.kind], ["calls", "new"]);
});

test("the menu of a note gives a link to it", async () => {
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text) => void (window.copied = text) } }));
  await page.locator("[data-leaf] [data-note]").first().click({ button: "right" });
  await page.getByRole("button", { name: "Copy a link" }).click();
  await says("The link is copied");
  const copied = await page.evaluate(() => window.copied);
  assert.match(copied, /^minna:\/\/open\?note=/);
  await link(copied);
  await page.locator("section.beside").waitFor();
});
