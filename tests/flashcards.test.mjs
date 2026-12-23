import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors;
beforeEach(async () => {
  context = await app.context();
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(app.url);
  await page.locator("[data-leaf]").first().waitFor();
});
afterEach(async () => {
  await context.close();
  assert.deepEqual(errors, []);
});

const quiz = (part) => page.evaluate((part) => minna.run("quiz", part), part);
const guess = () => page.getByRole("textbox", { name: "Your guess" });
const heading = () => page.locator(".quiz h1").innerText();
const focused = () => page.evaluate(() => document.activeElement.getAttribute("aria-label") ?? document.activeElement.textContent.trim());
const log = () => page.evaluate(() => JSON.parse(localStorage[Object.keys(localStorage)[0]]).log.flashcards.map((e) => e.data.ok));

test("a round with nothing but the keyboard, and where it leads back to", async () => {
  await page.evaluate(() => minna.go("lisbon"));
  await page.getByRole("button", { name: "Settings" }).focus();
  await quiz();
  await guess().waitFor();
  for (const key of ["2", "1", "2", "Enter", "1"]) {
    await page.waitForFunction(() => document.activeElement.matches(".quiz input"));
    const before = await heading();
    await page.keyboard.type("n 1 2");
    assert.equal(await guess().inputValue(), "n 1 2", "letters and digits belong to the guess");
    await page.keyboard.press("Enter");
    await page.getByText("You wrote “n 1 2”").waitFor();
    assert.equal(await focused(), "Knew it");
    await page.keyboard.press(key);
    await page.waitForFunction((before) => document.querySelector(".quiz h1").innerText !== before, before);
  }
  assert.equal(await heading(), "Three of five.");
  const waits = await page.locator(".quiz li span").allInnerTexts();
  assert.deepEqual(waits.map((w) => /(Tomorrow|In 5 days)\.$/.exec(w)?.[1]), ["In 5 days", "Tomorrow", "In 5 days", "In 5 days", "Tomorrow"]);
  assert.deepEqual(await log(), [true, false, true, true, false]);
  assert.equal(await focused(), "Done");
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => minna.app.page), "lisbon");
});

test("an unfinished round survives a reload, with the guess and the shown answer", async () => {
  await quiz("italian");
  await guess().waitFor();
  await page.keyboard.press("Enter");
  await page.keyboard.press("2");
  await page.getByText("Question 2 of 5, from Italian").waitFor();
  await page.keyboard.type("perhaps");
  const asked = await heading();
  await page.reload();
  await guess().waitFor();
  assert.deepEqual([await heading(), await guess().inputValue(), await focused()], [asked, "perhaps", "Your guess"]);
  await page.keyboard.press("Enter");
  await page.reload();
  await page.getByText("You wrote “perhaps”").waitFor();
  assert.deepEqual(await log(), [true]);
});

test("what has been answered rests, and is known from the log after a reload", async () => {
  await quiz("house");
  for (let i = 0; i < 4; i++) {
    await guess().waitFor();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Knew it" }).click();
  }
  const known = () => page.evaluate(() => Object.values(minna.questions.known).filter((k) => k > 0).length);
  await page.waitForFunction(() => Object.keys(minna.questions.known).length === 4);
  const more = page.getByRole("button", { name: /more$/ });
  while (await guess().isVisible()) {
    await page.keyboard.press("Enter");
    await page.keyboard.press("2");
    await page.waitForTimeout(80);
  }
  assert.equal(await heading(), "All of them.");
  assert.equal(await more.count(), 0, "no more than there is");
  const count = await known();
  await page.reload();
  await page.getByRole("heading", { name: "All of them." }).waitFor();
  await page.waitForFunction((count) => Object.keys(minna.questions.known).length === count, count);
  await page.getByRole("button", { name: "Done" }).click();
  await quiz("house");
  await page.getByRole("heading", { name: "Nothing to ask today." }).waitFor();
  await page.getByText(`${count} questions rest. The next one comes back in 5 days`).waitFor();
});

test("a part without questions says how to make one", async () => {
  await quiz("news");
  await page.getByRole("heading", { name: "No questions yet." }).waitFor();
  assert.equal(await focused(), "Done");
});

test("turned off it leaves nothing, and turned on again it remembers", async () => {
  await quiz();
  await guess().waitFor();
  await page.keyboard.press("Enter");
  await page.keyboard.press("2");
  await page.getByText("Question 2 of 5").waitFor();
  await page.evaluate(() => minna.deny("flashcards"));
  await page.locator(".quiz").waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => minna.get("command", "quiz")), undefined);
  await page.evaluate(() => minna.allow("flashcards", ""));
  await page.getByText("Question 2 of 5").waitFor();
});
