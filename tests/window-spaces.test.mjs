// Spaces in the real release window, with the real core, over restarts.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { choose, fresh, launch, sample, sleep } from "./window.mjs";

const data = fresh("spaces");
const notes = join(data, "My notes");
const read = (name) => (existsSync(join(notes, name)) ? readFileSync(join(notes, name), "utf8") : "");

let app, page;
const errors = [];
async function open() {
  app = await launch(data);
  page = app.page;
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.locator("aside").first().waitFor();
}
const again = async () => (await app.close(), open());
const button = (name) => page.getByRole("button", { name, exact: true }).first();
const inSpace = (name) => button(`${name}, change space`).waitFor();
const label = async (name) => (await button(name).getAttribute("title")) ?? "";
async function until(is) {
  let last;
  for (let i = 0; i < 300; i++, await sleep(50)) if ((last = await is())) return last;
  assert.fail(`never so: ${is}`);
}
/** How everything lies, as the core keeps it, and the parts in the folder. */
async function kept() {
  const { arrangement: a } = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("settings", { owner: "app" }));
  return JSON.stringify([a?.space, a?.look, a?.pages, a?.spaces, read(".minna/parts.md")]);
}
/** What is kept, once it is the same for a while. */
async function still() {
  for (let was = await kept(); ; ) {
    await sleep(600);
    const now = await kept();
    if (now === was) return now;
    was = now;
  }
}
async function make(name) {
  const first = button("New space");
  if (await first.count()) await first.click();
  else {
    await page.getByRole("button", { name: /, change space$/ }).first().click();
    await button("New space").click();
  }
  await page.getByRole("textbox", { name: "Name of the space" }).fill(name);
  await page.keyboard.press("Enter");
  await inSpace(name);
}
async function write(text) {
  await page.getByRole("textbox", { name: "Write a quick note, then press Enter" }).fill(text);
  await page.keyboard.press("Enter");
  await until(() => page.getByText(/^Kept in/).count());
  await page.evaluate(() => document.activeElement.blur());
}
const hue = () => page.evaluate(() => document.documentElement.style.getPropertyValue("--h"));
const parts = () => page.getByRole("list", { name: "Parts" }).locator("li > button:first-child").allInnerTexts();

test("two spaces, written in, and everything as it was after a restart", { timeout: 300_000 }, async (t) => {
  t.after(() => app?.kill());
  sample(notes);
  choose(data, notes);
  await open();
  await button("Italian").waitFor();
  await page.getByText("Reading your notes").waitFor({ state: "detached" });
  const start = await parts();

  await make("Italian");
  await write("Vorrei un gelato");
  await make("Bread");
  await write("Buy flour");
  assert.match(read("Italian/Vorrei un gelato.md"), /Vorrei un gelato/, "in the part that the page is about");
  assert.match(read("inbox/Buy flour.md"), /Buy flour/);
  const bread = [await hue(), await parts()];
  assert.deepEqual(bread[1], ["Bread", "Everything else"]);
  await page.keyboard.press("Control+2");
  await inSpace("Italian");
  const italian = [await hue(), await parts()];
  assert.notEqual(italian[0], bread[0]);
  const before = await still();

  await again();
  await inSpace("Italian");
  assert.equal(await still(), before);
  assert.deepEqual([await hue(), await parts()], italian);
  await page.keyboard.press("Control+3");
  await inSpace("Bread");
  assert.deepEqual([await hue(), await parts()], bread);
  await page.keyboard.press("Control+1");
  await inSpace("My notes");
  assert.deepEqual(await parts(), start);

  const back = async (says) => {
    assert.match(await label("Undo"), says);
    await page.keyboard.press("Control+z");
  };
  await back(/Buy flour/);
  await inSpace("Bread");
  await until(() => !read("inbox/Buy flour.md"));
  await back(/Making the space Bread/);
  await inSpace("Italian");
  await until(() => !/bread/i.test(read(".minna/parts.md")));
  await back(/Vorrei un gelato/);
  await until(() => !read("Italian/Vorrei un gelato.md"));
  await back(/Making the space Italian/);
  await button("New space").waitFor();
  assert.deepEqual(await parts(), start);
  assert.deepEqual(errors, []);
});

test("a long way back and forth over restarts, with new parts and two spaces that were removed", { timeout: 300_000 }, async (t) => {
  t.after(() => app?.kill());
  // What the test above left can be done again. Something new takes its place.
  const all = [await still()];
  const did = async (run) => {
    const was = await label("Undo");
    await run();
    await until(async () => (await label("Undo")) !== was);
    all.push(await still());
  };
  const remove = async () => {
    await page.getByRole("button", { name: /, change space$/ }).first().click();
    await page.getByRole("button", { name: /^Change / }).first().click();
    await button("Remove this space").click();
  };
  await did(() => make("Bread"));
  await did(() => make("Tax"));
  await did(remove);
  await did(() => make("Garden"));
  await did(remove);
  await did(() => button("Free").or(page.getByRole("radio", { name: "Free" })).first().click());
  const go = async (key, i) => {
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press(key);
    await until(async () => (await kept()) === all[i]).catch(async () => assert.equal(await kept(), all[i], `${key} to ${i}`));
  };
  await again();
  for (let i = all.length - 2; i >= 0; i--) {
    await go("Control+z", i);
    if (i === 3) await again();
  }
  await again();
  for (let i = 1; i < all.length; i++) {
    await go("Control+y", i);
    if (i === 3) await again();
  }
  assert.deepEqual(errors, []);
});
