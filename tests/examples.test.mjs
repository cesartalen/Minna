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

const guide = readFileSync("src-tauri/src/plugins.txt", "utf8");
const written = (kind) => [...guide.matchAll(new RegExp("```" + kind + "\\r?\\n([^]*?)```", "g"))].map((m) => m[1]);
const serve = (id, body) => page.route(`**/plugins/${id}/*/main.js`, (route) => route.fulfill({ contentType: "text/javascript", body }));

test("every other piece of code in the guide runs, and every name in it is there", async () => {
  const [whole, pieces] = [true, false].map((is) => written("js").filter((code) => code.startsWith("export") === is));
  assert.deepEqual([whole.length, pieces.length], [2, 10]);
  const run = (some) => `export function start(minna) {\n${some.map((code) => `(window.ran ??= []).push((async () => {\n${code}\n})());`).join("\n")}\nwindow.its = minna;\n}`;
  const file = (code) => code.includes('add("file"');
  await serve("bytes", run(pieces.filter(file)));
  await serve("outside", run(pieces.filter((code) => !file(code))).replace(/"(git|node)"/g, '"echo"')); // the one program there is here
  await serve("hello", whole[0]);
  for (const id of ["bytes", "outside", "hello"]) await allow(id);
  await page.evaluate(() => Promise.all(window.ran));
  await page.keyboard.press("Control+Alt+m");
  await page.getByText(/^You have \d+ notes$/).waitFor();
  await until(() => /Hello \(hello\): runs/.test(window.report));
  assert.deepEqual((await page.evaluate(() => window.report)).split("\n").slice(2).filter((line) => line && !/: (runs|waits for the person to turn it on)\.$/.test(line)), []);
  const names = [...new Set(guide.match(/\bminna(\.[a-z]\w*)+/gi))].filter((name) => !/minna\.exe/.test(name));
  const missing = await page.evaluate((names) => names.filter((name) => {
    let at = window.its;
    for (const key of name.split(".").slice(1)) {
      if (Array.isArray(at) || typeof at === "string" || at === null || at === window.its.state.remembered) return false; // what is in it is another matter
      if (at === undefined || !(key in at)) return true;
      at = at[key];
    }
  }), names);
  assert.ok(names.length > 50);
  assert.deepEqual(missing, []);
});

test("notes that a plugin makes, saves, moves and removes are one step each to undo", async () => {
  await allow("outside");
  const ran = await page.evaluate(async () => {
    const { notes, core, undo, state } = window.outside;
    const settle = () => new Promise((ok) => setTimeout(ok, 300));
    const all = [];
    const does = async (what, there) => {
      const steps = state.steps.length;
      const done = await what();
      all.push([state.steps.length - steps, !!there()]);
      undo();
      await settle();
      all.push([state.steps.length - steps, !!there()]);
      return done;
    };
    await does(() => notes.create("# A walk\n\nIt snowed.", "Diary"), () => notes.all.some((n) => n.id === "Diary/A walk"));
    const { id } = await notes.create("# Kept\n\nIt snowed.", "Diary");
    const [now] = await core.read([id]);
    await does(() => notes.save(id, now.text + "More.", now.head), () => notes.get(id).start.includes("More"));
    const late = await notes.save(id, "# Mine", 1e6);
    await does(() => notes.rename(id, "The house/Kept"), () => notes.all.some((n) => n.id === "The house/Kept"));
    await does(() => notes.remove(id), () => !notes.all.some((n) => n.id === id));
    return [id, late.ok, "text" in late && "head" in late, all];
  });
  assert.deepEqual(ran, ["Diary/Kept", false, true, Array.from({ length: 4 }, () => [[1, true], [0, false]]).flat()]);
});

test("the form in the guide works as it is written there", async () => {
  const [code, css] = [written("js").find((code) => code.includes("titles")), written("css")[0]];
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
  await until(() => minna.notes.text(".minna/data/word-count/settings.json")?.includes("400"));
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
