// The guide for plugins and the examples it leads to do what they say.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, afterEach, beforeEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors;
beforeEach(async () => {
  context = await app.context();
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(app.url, { timeout: 30_000 });
  await page.locator(".row").first().waitFor();
});
afterEach(async () => {
  assert.deepEqual(errors, []);
  await context.close();
});
const allow = (id) => page.evaluate((id) => minna.allow(id, "1"), id);
const go = (to) => page.evaluate((to) => minna.go(to), to);
const until = (what, arg) => page.waitForFunction(what, arg);

test("the plugin in the guide works as it is written there", async () => {
  const [code, css] = ["js", "css"].map((kind) => new RegExp("```" + kind + "\\r?\\n([^]*?)```").exec(readFileSync("src-tauri/src/plugins.txt", "utf8"))[1]);
  await page.route("**/plugins/hello/*/main.*", (route) => {
    const js = route.request().url().endsWith("js");
    return route.fulfill({ contentType: js ? "text/javascript" : "text/css", body: js ? code : css });
  });
  await allow("hello");
  await page.keyboard.press("Control+Shift+t");
  const rows = page.locator(".titles .row");
  await rows.first().waitFor();
  assert.equal(await rows.count(), await page.evaluate(() => minna.notes.all.length));
  await rows.filter({ hasText: "Boiler service" }).click();
  await until(() => document.querySelector(".ed")?.textContent.includes("E4"));
});

test("the forms of plugins are found in the column, under Add, by their name, and for a part", async () => {
  await allow("constellation");
  await page.locator("aside").getByRole("button", { name: "Constellation" }).click();
  await page.locator(".constellation button").first().waitFor();
  await go("part:italian");
  await page.getByRole("button", { name: "Add to this page" }).click();
  await page.getByRole("button", { name: "Constellation" }).last().waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Phrasebook/ }).first().click();
  await page.getByRole("button", { name: "Show as Constellation" }).click();
  await until(() => document.querySelectorAll("main .constellation button").length === minna.notes.of("italian").length);
});

test("constellation: the same sky each time, and the keyboard goes from star to star", async () => {
  await allow("constellation");
  await go("form:constellation");
  const sky = () => page.locator(".constellation button").evaluateAll((all) => all.map((b) => [b.dataset.note, b.style.left, b.style.top].join()).sort());
  await page.locator(".constellation button").first().waitFor();
  const before = await sky();
  assert.ok(before.length > 20);
  await go("today");
  await go("form:constellation");
  await until((n) => document.querySelectorAll(".constellation button").length === n, before.length);
  assert.deepEqual(await sky(), before);
  await page.locator(".constellation button[tabindex='0']").focus();
  const seen = new Set();
  for (const key of ["ArrowUp", "ArrowUp", "ArrowLeft", "ArrowDown"]) {
    seen.add(await page.evaluate(() => document.activeElement.dataset.note));
    await page.keyboard.press(key);
  }
  assert.ok(seen.size > 2 && !seen.has(undefined), [...seen].join());
  const title = await page.evaluate(() => minna.notes.get(document.activeElement.dataset.note).title);
  await page.keyboard.press("Enter");
  await until((title) => [...document.querySelectorAll("main h1, main h2")].some((h) => h.textContent.includes(title)), title);
});

test("calendar: a month is turned, and an empty day becomes a day in the diary", async () => {
  await allow("calendar");
  await page.keyboard.press("Control+Shift+k");
  const title = page.locator(".calendar-title");
  const now = await title.textContent();
  await page.locator(".calendar-day[aria-pressed=true]").focus();
  await page.keyboard.press("PageUp");
  assert.notEqual(await title.textContent(), now);
  await page.keyboard.press("Home");
  assert.equal(await title.textContent(), now);
  await go("today");
  await title.waitFor({ state: "detached" });
  await page.evaluate(() => { minna.remember("calendar/day", "2026-10-06"); minna.go("form:calendar"); });
  await page.getByRole("button", { name: "Write in the diary" }).click();
  await until(() => document.activeElement?.closest(".ed[contenteditable=true]"));
  await page.keyboard.type("It rained.");
  await page.keyboard.press("Escape");
  await until(() => minna.notes.all.some((n) => n.date === "2026-10-06" && n.kind === "day" && n.start.includes("It rained.") && !/06It/.test(n.title)));
});

test("reading room: another window, where one reads, writes and finds the way to Settings", async () => {
  await allow("reading-room");
  await page.locator(".reading-room-book[data-book='house']").click();
  await page.locator(".reading-room-line", { hasText: "Boiler service" }).click();
  await page.locator(".reading-room-text .ed p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Read by lamp light.");
  await until(() => minna.notes.text("The house/Boiler service")?.includes("Read by lamp light."));
  await page.getByRole("button", { name: "Make it yours" }).click();
  await page.getByRole("button", { name: "Close" }).click();
  await until(() => minna.app.page.startsWith("note:"));
  await page.evaluate(() => minna.go("form:quiz"));
  await page.locator(".reading-room-loose [data-panel], .reading-room-loose .panel").first().waitFor();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Turn off Reading room" }).click();
  await page.locator(".shell").waitFor();
  assert.equal(await page.locator(".reading-room-room").count(), 0);
});

test("word count: it follows what is written, and the goal can be undone", async () => {
  await allow("word-count");
  await page.evaluate(() => minna.run("edit", "The house/Boiler service"));
  const line = page.locator(".word-count-line").last();
  const count = async () => parseInt((await line.textContent()).replace(",", ""));
  await until(() => document.activeElement?.closest(".ed[contenteditable=true]"));
  const before = await count();
  assert.ok(before > 5);
  await page.keyboard.type("Three words more. ");
  await until((n) => parseInt([...document.querySelectorAll(".word-count-line")].at(-1).textContent) > n, before);
  await page.keyboard.press("Escape");
  await go("form:word-count");
  await page.locator(".word-count-goal").fill("400");
  await page.keyboard.press("Tab");
  await until(() => minna.app.arrangement.plugins["word-count"]?.goal === 400);
  await page.getByRole("button", { name: "Undo" }).click();
  await until(() => document.querySelector(".word-count-goal").value === "250");
});

test("with all of them on, sheets can still be moved, resized and brought back", async () => {
  for (const id of ["constellation", "calendar", "word-count"]) await allow(id);
  await go("today");
  await page.locator("main [data-note]").first().click();
  await page.locator(".word-count-line").first().waitFor();
  await page.keyboard.press("Escape");
  const root = () => page.evaluate(() => JSON.stringify(minna.app.arrangement.pages.find((p) => p.id === "today").root));
  const first = await root();
  await page.keyboard.press("Alt+ArrowRight");
  await page.keyboard.press("Alt+ArrowDown");
  for (const key of ["Alt+Shift+ArrowUp", "Control+Alt+ArrowDown"]) {
    const before = await root();
    await page.keyboard.press(key);
    await until((before) => JSON.stringify(minna.app.arrangement.pages.find((p) => p.id === "today").root) !== before, before);
  }
  await page.evaluate(() => { minna.undo(); minna.undo(); });
  await until((first) => JSON.stringify(minna.app.arrangement.pages.find((p) => p.id === "today").root) === first, first);
});

test("ask my agent: nothing runs before a program is chosen, the note goes in by its input, and the answer into the note only when asked", async () => {
  await allow("ask-agent");
  await page.evaluate(() => {
    window.runs = [];
    const { program, powerWrite } = minna.core;
    minna.core.program = (plugin, id, how) => (runs.push([how.file, how.args]), program(plugin, id, how));
    minna.core.powerWrite = (id, how, bytes) => (how === "end" && window.endless ? Promise.resolve() : powerWrite(id, how, bytes));
  });
  const id = "The house/Boiler service";
  await page.evaluate((id) => minna.run("open", id), id);
  const box = page.locator(".ask-agent"), press = (name) => box.getByRole("button", { name, exact: true }).click();
  const before = await page.evaluate((id) => minna.core.read([id]).then(([n]) => n.text), id);
  assert.equal(await box.isVisible(), false);
  await page.locator("section.beside").getByRole("button", { name: "Ask my agent" }).click();
  assert.equal(await box.getByRole("button", { name: "Ask", exact: true }).isVisible(), false);
  await page.keyboard.type("echo");
  await box.getByLabel("What it is started with").fill("-p\n\ntwo words\n");
  await press("Use this program");
  assert.match(await box.locator("code").textContent(), /^echo -p "two words"$/);
  assert.deepEqual(await page.evaluate(() => runs), []);
  // Enter asks. The question holds signs for a terminal, which the stand-in says back.
  await page.keyboard.insertText("Make it \x1b[31mshort\x1b[0m & \"calm\" | %PATH%");
  await page.keyboard.press("Enter");
  await box.getByText("Done.").waitFor();
  assert.deepEqual(await page.evaluate(() => runs), [["echo", ["-p", "two words"]]]);
  const said = await box.locator(".ask-agent-text").textContent();
  assert.ok(said.includes('["-p","two words"]') && said.includes('Make it short & "calm" | %PATH%\n\nThe note:\n\n') && said.includes(before.trim()), said);
  assert.ok((await box.locator(".ask-agent-side").textContent()).includes("MAKE IT"));
  const text = () => page.evaluate((id) => minna.core.read([id]).then(([n]) => n.text), id);
  assert.equal(await text(), before);
  await press("Put at the end of the note");
  await until(([id, before]) => minna.core.read([id]).then(([n]) => n.text.startsWith(before.trimEnd()) && n.text.includes("Make it short")), [id, before]);
  await page.locator("section.beside h1").first().click();
  await page.keyboard.press("Control+z");
  await until(([id, before]) => minna.core.read([id]).then(([n]) => n.text === before), [id, before]);

  // Also while one writes in the note: what was just typed stays, and Ctrl Z takes the answer first.
  await page.evaluate((id) => minna.run("edit", id), id);
  await page.locator("section.beside .ed[contenteditable=true] p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Typed now.");
  await press("Put at the end of the note");
  await until((id) => minna.core.read([id]).then(([n]) => n.text.includes("Typed now.") && n.text.includes("Make it short")), id);
  await page.locator("section.beside .ed[contenteditable=true] p", { hasText: "Typed now." }).first().click();
  await page.keyboard.press("Control+z");
  await until((id) => minna.core.read([id]).then(([n]) => n.text.includes("Typed now.") && !n.text.includes("Make it short")), id);
  await page.keyboard.press("Escape");

  // One that never ends: it can be stopped, also when its note has been closed and opened again.
  await page.evaluate(() => (window.endless = true));
  await press("Ask");
  await box.getByText("It answers.").waitFor();
  assert.ok(await box.getByRole("button", { name: "Ask", exact: true }).isDisabled());
  await page.evaluate(() => minna.run("close-note"));
  await box.waitFor({ state: "detached" });
  await page.evaluate((id) => minna.run("open", id), id);
  await press("Stop");
  await box.getByText("Stopped.").waitFor();
  assert.ok(await box.locator("textarea").last().evaluate((e) => e === document.activeElement));
  // One that is not there.
  await press("Change");
  await box.getByLabel("Program", { exact: true }).fill("C:/no/such one.exe");
  await press("Use this program");
  await press("Ask");
  await box.getByText(/There is no program called "C:\/no\/such one.exe"/).waitFor();
  await press("Close Ask my agent");
  await box.waitFor({ state: "hidden" });
});
