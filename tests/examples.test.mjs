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
  assert.equal(await rows.count(), await page.evaluate(() => minna.notes.all.length));
  await rows.filter({ hasText: "Boiler service" }).click();
  await until(() => document.querySelector(".ed")?.textContent.includes("E4"));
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
