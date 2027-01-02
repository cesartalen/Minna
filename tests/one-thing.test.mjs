// The example "one thing at a time": another window for Minna, with five other plugins in it.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors;
async function start(options, others = []) {
  await context?.close();
  context = await app.context(options);
  page = await context.newPage();
  page.setDefaultTimeout(10_000);
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(app.url, { timeout: 30_000 });
  await page.waitForFunction(() => window.minna?.notes.all.length && document.querySelector("[data-leaf]"));
  for (const id of [...others, "one-thing"]) await page.evaluate((id) => minna.allow(id, "1"), id);
  await page.locator(".one-thing-foot").waitFor();
}
beforeEach(() => start());
afterEach(async () => {
  assert.deepEqual(errors, []);
  await context.close();
  context = undefined;
});
const until = (what, arg) => page.waitForFunction(what, arg);
const at = () => page.evaluate(() => minna.app.page);
const key = (name) => page.keyboard.press(name);
const shot = async (name) => process.env.SHOTS && (await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }));
/** By the keyboard alone. */
async function goTo(words) {
  await key("Control+k"); // also from a field
  await page.getByRole("combobox", { name: "Where to?" }).waitFor();
  await page.keyboard.type(words);
  await key("Enter");
}

test("by keyboard alone: from note to note, to a part, writing, and back", async () => {
  const where = page.locator(".one-thing-where");
  assert.match(await where.textContent(), /^Everything, 1 of \d+$/);
  await until(() => document.activeElement?.closest(".one-thing-view"));
  await shot("one");
  await key("j");
  await until(() => minna.app.page.startsWith("note:"));
  await until(() => document.querySelector(".one-thing-where").textContent.startsWith("Everything, 2 of"));
  await key("k");
  await until(() => document.querySelector(".one-thing-where").textContent.startsWith("Everything, 1 of"));
  await key("k");
  await page.getByText("This is the first one").waitFor();
  await key("g");
  await shot("one-go");
  await key("Escape");
  assert.equal(await page.locator(".one-thing-choose").count(), 0);
  await goTo("the hou");
  await until(() => /^The house, 1 of/.test(document.querySelector(".one-thing-where").textContent));
  await key("ArrowRight");
  await until(() => /^The house, 2 of/.test(document.querySelector(".one-thing-where").textContent));
  const id = (await at()).slice(5);
  await until(() => document.activeElement?.closest(".one-thing-view"));
  await key("e");
  await until(() => document.activeElement?.closest(".ed[contenteditable=true]"));
  await page.keyboard.type("jkg ");
  await until((id) => minna.notes.text(id)?.includes("jkg "), id);
  await key("Escape");
  await until(() => !document.querySelector(".ed[contenteditable=true]"));
  assert.equal(await at(), `note:${id}`);
  await key("Control+z");
  await until((id) => !minna.notes.text(id)?.includes("jkg "), id);
  // A new note goes where one is, and one is back there afterwards.
  await key("n");
  await until(() => document.activeElement?.closest(".ed[contenteditable=true]"));
  await page.keyboard.type("A gutter to mend");
  await key("Escape");
  await until(() => minna.notes.of("house").some((n) => n.title === "A gutter to mend"));
  assert.equal(await at(), `note:${id}`);
});

test("a note that gets another name or goes away, and one that is opened from elsewhere", async () => {
  await page.evaluate(() => minna.run("open", "The house/Boiler service"));
  await until(() => document.querySelector(".one-thing-view h1")?.textContent === "Boiler service");
  await page.evaluate(() => minna.core.rename("The house/Boiler service", "The house/Boiler"));
  await until(() => minna.notes.get("The house/Boiler") && document.querySelector(".one-thing-view .ed"));
  assert.ok((await page.locator(".one-thing-view").innerText()).includes("Boiler"));
  await page.getByRole("button", { name: "Remove this note" }).click();
  await page.getByRole("heading", { name: "This note is gone" }).waitFor();
  await page.getByRole("button", { name: "Bring it back" }).click();
  await page.getByRole("button", { name: "Remove this note" }).waitFor();
  // Whoever writes in a note and opens another sees that one.
  await page.evaluate(() => minna.run("edit", "The house/Boiler"));
  await until(() => document.activeElement?.closest(".ed[contenteditable=true]"));
  await page.keyboard.type("Half a word");
  const other = await page.evaluate(() => minna.notes.of("italian")[0].title);
  await page.evaluate(() => minna.run("open", minna.notes.of("italian")[0].id));
  await page.locator(".one-thing-view h1", { hasText: other }).waitFor();
  await until(() => minna.notes.text("The house/Boiler")?.includes("Half a word"));
});

test("five others work in it: their pages, keys, buttons, what they choose, and files", async () => {
  await start(undefined, ["calendar", "tasks", "word-count", "board", "sky", "canvas"]);
  for (const [words, name] of [["calendar", ".calendar"], ["tasks", ".tasks"], ["sky", ".sky"], ["words wr", ".word-count-goal"]]) {
    await goTo(words);
    await page.locator(`.one-thing-view ${name}`).first().waitFor();
    assert.equal(await page.locator(".one-thing-view").count(), 1);
  }
  await until(() => document.activeElement?.matches(".word-count-goal, .one-thing-stage *"));
  await page.locator(".word-count-goal").focus();
  await key("Escape"); // out of the field, which takes a moment
  await until(() => !document.activeElement.matches("input"));
  await key("Escape");
  await page.locator(".sky").waitFor();
  await until(() => document.activeElement?.matches(".sky"));
  await key("PageDown");
  await key("Enter");
  await until(() => minna.app.page.startsWith("note:"));
  await page.locator(".one-thing-view .word-count-line").first().waitFor();
  await key("Control+Shift+k");
  await page.locator(".one-thing-view .calendar-day").first().waitFor();
  await shot("one-calendar");
  // What is chosen is what one goes through.
  await page.evaluate(() => minna.app.pick = { label: "Three", notes: minna.notes.all.slice(3, 6).map((n) => n.id) });
  await goTo("read");
  await until(() => document.querySelector(".one-thing-where").textContent === "Three, 1 of 3");
  await key("j");
  await until(() => document.querySelector(".one-thing-where").textContent === "Three, 2 of 3");
  await page.reload();
  await until(() => document.querySelector(".one-thing-where")?.textContent === "Three, 2 of 3");
  // Turned off while its page is open.
  await page.evaluate(() => minna.go("form:tasks"));
  await page.locator(".one-thing-view .tasks").first().waitFor();
  await page.evaluate(() => minna.deny("tasks"));
  await page.getByText("This is not here any more").waitFor();
  await page.evaluate(() => minna.allow("tasks", "1"));
  await page.locator(".one-thing-view .tasks").first().waitFor();
});

test("Settings, search, help, looks, what must be known, turning off and a safe start are all there", async () => {
  await key("Control+,");
  await page.locator("dialog[open]").getByText("One thing at a time").first().waitFor();
  await key("Escape");
  await key("/");
  await page.locator("dialog[open] #find").fill("boiler");
  await page.locator("dialog[open] [data-note]").first().click();
  await until(() => minna.app.page.startsWith("note:") && !document.querySelector("dialog[open]"));
  await key("g");
  await page.keyboard.type("gutter leaf");
  await page.getByRole("option", { name: "Find “gutter leaf”" }).click();
  await until(() => document.querySelector("dialog[open] #find")?.value === "gutter leaf");
  await until(() => minna.app.dialog === "find");
  await page.locator("dialog[open]").getByRole("button", { name: "Close" }).first().click();
  await goTo("make it yours");
  await page.getByRole("heading", { name: "Make it yours" }).waitFor();
  await key("Escape");
  await until(() => !minna.app.page.startsWith("piece:"));
  // What was not saved is told in any window.
  await page.evaluate(() => { minna.notes.unsaved = [{ key: "a", id: null, text: "Bought a red kite", at: 1 }]; });
  await page.getByText("Something you wrote was not saved").waitFor();
  await shot("one-lost");
  const foot = await page.locator(".one-thing-foot").boundingBox(), line = await page.locator(".notice").boundingBox();
  assert.ok(foot.y + foot.height <= line.y + 1 && line.y + line.height <= 801, JSON.stringify([foot, line]));
  await page.getByRole("button", { name: "Keep it as a note" }).click();
  await page.locator(".one-thing-view h1, .one-thing-view p", { hasText: "Bought a red kite" }).first().waitFor();
  await goTo("back to minna");
  await page.getByRole("button", { name: "Turn off One thing at a time" }).click();
  await page.locator(".shell").waitFor();
  assert.equal(await page.locator("[class^=one-thing]").count(), 0);
  assert.equal(await page.getByRole("status").getByText("not saved").count(), 0);
  await page.evaluate(() => minna.allow("one-thing", "1"));
  await page.locator(".one-thing-foot").waitFor();
  await page.evaluate(() => { minna.app.dialog = null; });
  await key("Control+Shift+F12");
  await page.waitForURL(/\?safe/);
  await page.locator(".shell").waitFor();
  assert.equal(await page.locator(".one-thing-foot").count(), 0);
});

test("on a phone, by touch, in the dark", async () => {
  await start({ viewport: { width: 360, height: 740 }, hasTouch: true, colorScheme: "dark" }, ["word-count"]);
  await page.getByRole("button", { name: "Older note" }).tap();
  await until(() => minna.app.page.startsWith("note:"));
  await shot("one-phone");
  await page.getByRole("button", { name: "Go to" }).tap();
  await shot("one-phone-go");
  await page.getByRole("option", { name: /^Diary/ }).tap();
  await until(() => document.querySelector(".one-thing-where").textContent.startsWith("Diary"));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);
});
