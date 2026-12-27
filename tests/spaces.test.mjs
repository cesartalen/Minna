// Spaces, with a real mouse, keyboard and touch.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors;
async function start(options) {
  context = await app.context(options);
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(app.url, { timeout: 30_000 });
  await page.locator("main").waitFor();
}
afterEach(async () => {
  await context.close();
  assert.deepEqual(errors, []);
});
const PHONE = { viewport: { width: 360, height: 720 }, hasTouch: true, isMobile: true };

const button = (name, exact = true) => page.getByRole("button", { name, exact });
const until = (check, arg) => page.waitForFunction(check, arg);
const names = (list) => page.getByRole("list", { name: list }).locator("li > button:first-child").allInnerTexts();
const open_ = (name) => until((name) => minna.spaceOf(minna.app.arrangement)?.name === name, name);
const switcher = (name) => button(`${name}, change space`);
const field = () => page.getByRole("textbox", { name: "Name of the space" });
const wait = (text) => page.getByText(text).first().waitFor();
async function make(name) {
  await page.evaluate(() => minna.run("new-space"));
  await field().fill(name);
  await page.keyboard.press("Enter");
  await open_(name);
}

test("before the first there is one quiet line, and a name is enough to make one", async () => {
  await start();
  assert.equal(await page.locator(".name").getAttribute("aria-label"), "Minna");
  assert.equal(await page.getByRole("button", { name: /space/i }).count(), 1);
  const was = await page.evaluate(() => JSON.stringify(minna.app.arrangement));
  await page.keyboard.press("Control+2");
  await button("New space").click();
  await wait("called My notes");
  assert.equal(await page.evaluate(() => document.activeElement.ariaLabel), "Name of the space");
  await page.keyboard.type("Italian");
  await until(() => [...document.querySelectorAll("dialog label")].filter((l) => l.querySelector(":checked")).map((l) => l.innerText).join() === "Italian,Everything else");
  assert.equal(await page.evaluate(() => JSON.stringify(minna.app.arrangement)), was);
  await page.keyboard.press("Enter");
  await switcher("Italian").waitFor();
  assert.deepEqual([await names("Pages"), await names("Parts")], [["Today"], ["Italian", "Everything else"]]);
  assert.notEqual(await page.evaluate(() => minna.app.look.hue), JSON.parse(was).look.hue);
  await page.keyboard.press("Control+1");
  await switcher("My notes").waitFor();
  assert.deepEqual(await names("Parts"), ["News", "Italian", "Diary", "The house", "Everything else", "Lisbon"]);
  assert.deepEqual(await page.evaluate(() => [minna.app.arrangement.pages, minna.app.arrangement.look]), [JSON.parse(was).pages, JSON.parse(was).look]);
  await page.keyboard.press("Control+z");
  await until((was) => JSON.stringify(minna.app.arrangement) === was, was);
  assert.equal(await page.locator(".name").getAttribute("aria-label"), "Minna");
});

test("one goes to another by the menu, by a key, by Find, and finds it again after a restart", async () => {
  await start();
  await make("Work");
  await page.evaluate(() => minna.go("form:index"));
  await switcher("Work").click();
  await button("My notes", false).click();
  await open_("My notes");
  assert.equal(await page.evaluate(() => minna.app.page), "today");
  await page.locator("#find").fill("work");
  await wait("Go to the space Work");
  await page.keyboard.press("Enter");
  await open_("Work");
  assert.equal(await page.evaluate(() => minna.app.page), "form:index");
  assert.equal(await page.locator("#found").count(), 0);
  await page.evaluate(() => minna.keep());
  await page.reload();
  await switcher("Work").waitFor();
  assert.equal(await page.evaluate(() => minna.app.page), "form:index");
  await page.evaluate(() => minna.run("help"));
  await page.getByText("Keys", { exact: true }).click();
  await page.locator("dd", { hasText: "Go to Work" }).waitFor();
});

test("what is being written goes with nobody: it is kept, and undone where it was written", async () => {
  await start();
  await make("Work");
  const id = "The house/Boiler service";
  await page.evaluate((id) => minna.run("edit", id), id);
  await until(() => document.activeElement.isContentEditable);
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" Half a word");
  await page.keyboard.press("Control+1");
  await open_("My notes");
  await until(async (id) => (await minna.core.read([id]))[0].text.includes("Half a word"), id);
  assert.equal(await page.evaluate(() => minna.app.steps.at(-1).space !== "first space"), true);
  await page.locator(".bar").getByRole("button", { name: "Undo" }).click();
  await open_("Work");
  await until(async (id) => !(await minna.core.read([id]))[0].text.includes("Half a word"), id);
  assert.equal(await page.evaluate(() => minna.app.remembered.open?.beside?.tabs[0].note), id, "it lies open as one left it");
});

test("the look, new parts and new pages belong to the open space", async () => {
  await start();
  await make("Work");
  await page.evaluate(() => minna.run("look", "night"));
  await page.locator("#find").fill("new part bread");
  await wait("Make a part of everything about Bread");
  await page.keyboard.press("Enter");
  await until(() => minna.app.page === "part:bread");
  const steps = await page.evaluate(() => minna.app.steps.length);
  assert.deepEqual(await names("Parts"), ["Everything else", "Bread"]);
  await page.keyboard.press("Control+1");
  await open_("My notes");
  assert.equal(await page.evaluate(() => minna.app.look.id), "clear");
  assert.ok(!(await names("Parts")).includes("Bread"));
  await page.keyboard.press("Control+z");
  await open_("Work");
  await until(() => !minna.notes.parts.some((p) => p.id === "bread"));
  assert.equal(await page.evaluate(() => minna.app.steps.length), steps - 1, "one step");
  assert.deepEqual(await names("Parts"), ["Everything else"]);
});

test("a part that no space has is seen in all of them, until one keeps it", async () => {
  await start();
  await make("Work");
  await page.evaluate(async () => {
    const { parts } = await minna.core.start();
    await minna.core.setParts(parts.head, [{ id: "tax", title: "Tax", folders: [], about: "tax", form: "", why: "", lang: "" }, ...parts.list]);
  });
  await page.getByText("In no space yet").waitFor();
  assert.deepEqual(await names("Parts"), ["Everything else", "Tax"]);
  await page.keyboard.press("Control+1");
  await open_("My notes");
  assert.equal((await names("Parts")).at(-1), "Tax");
  await page.keyboard.press("Control+2");
  await open_("Work");
  await page.locator("aside li", { hasText: "Tax" }).hover();
  await button("More for Tax").click();
  await button("Keep in Work").click();
  await page.getByText("In no space yet").waitFor({ state: "detached" });
  await page.keyboard.press("Control+1");
  await open_("My notes");
  assert.ok(!(await names("Parts")).includes("Tax"));
});

test("a space gets another name, place and parts, and is removed without touching a note", async () => {
  await start();
  await make("Work");
  await switcher("Work").click();
  await button("Change Work").click();
  await field().fill("The office");
  await page.getByRole("checkbox", { name: "Diary" }).click();
  await button("Move up").click();
  await until(() => minna.app.arrangement.spaces.map((s) => s.name).join() === "The office,My notes");
  assert.deepEqual(await names("Parts"), ["Diary", "Everything else"]);
  const before = await page.evaluate(() => [minna.notes.all.length, minna.notes.parts.length]);
  await button("Remove this space").click();
  await open_("My notes");
  await wait("The office is removed. Your notes and parts are untouched.");
  assert.deepEqual(await page.evaluate(() => [minna.notes.all.length, minna.notes.parts.length]), before);
  assert.equal((await names("Parts")).length, before[1], "the only one has everything");
  await page.evaluate(() => minna.run("this-space"));
  await field().waitFor();
  assert.equal(await button("Remove this space").count(), 0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+z");
  await open_("The office");
  assert.deepEqual(await names("Parts"), ["Diary", "Everything else"]);
});

test("Find has what belongs to the open space first, and a note from another opens where one is", async () => {
  await start();
  await make("Italian");
  await page.locator("#find").fill("boiler");
  await page.getByText("In your other spaces").waitFor();
  assert.match(await page.locator("#found .row").first().innerText(), /la caldaia/);
  await page.locator("#found .row", { hasText: "Boiler service" }).first().click();
  await until(() => minna.app.remembered.open?.beside?.tabs[0].note === "The house/Boiler service");
  assert.equal(await page.evaluate(() => minna.spaceOf(minna.app.arrangement).name), "Italian");
});

test("Five questions asks about the open space, and each has a round of its own", async () => {
  await start();
  await page.evaluate(() => minna.run("new-space", "House"));
  await page.getByRole("checkbox", { name: "Everything else" }).click();
  assert.equal(await page.getByRole("checkbox", { name: "The house" }).isChecked(), true, "it has the name of the space");
  await page.keyboard.press("Enter");
  await open_("House");
  await page.evaluate(() => minna.run("quiz"));
  await page.locator(".quiz h1").waitFor();
  const theirs = await page.locator(".quiz h1").innerText();
  const own = await page.evaluate(() => minna.questions.all.filter((q) => q.note.startsWith("The house/")).map((q) => q.front));
  assert.ok(own.includes(theirs), theirs);
  const text = page.getByRole("textbox", { name: "Your guess" });
  await text.fill("a guess");
  await page.keyboard.press("Control+1");
  await open_("My notes");
  await page.evaluate(() => minna.run("quiz"));
  await until(() => document.querySelector(".quiz input")?.value === "");
  await page.keyboard.press("Control+2");
  await open_("House");
  await until(() => document.querySelector(".quiz input")?.value === "a guess");
});

test("on a phone the open space is named below, and one goes to another there", async () => {
  await start(PHONE);
  await make("Work");
  const bar = page.getByRole("navigation", { name: "Pages", exact: true });
  await bar.getByRole("button", { name: "Work, change space" }).tap();
  await button("My notes").tap();
  await bar.getByRole("button", { name: "My notes, change space" }).waitFor();
  await page.evaluate(() => minna.change("Largest", (d) => void (d.look.size = 3)));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);
  assert.ok((await bar.getByRole("button", { name: "Everything" }).boundingBox()).x < 300);
});

test("by the keyboard alone, with less motion", async () => {
  await start({ reducedMotion: "reduce" });
  await make("Work");
  await switcher("Work").focus();
  await page.keyboard.press("Enter");
  await until(() => document.activeElement.closest(".menu"));
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await open_("My notes");
  await until(() => document.activeElement !== document.body);
  assert.equal(await page.evaluate(() => !!document.activeViewTransition), false);
});

test("a plugin reads and changes the open space as if it were all there is, and can go to another", async () => {
  await start();
  await make("Work");
  await page.evaluate(() => minna.add("piece", { id: "column", mount(el) { el.append(Object.assign(document.createElement("p"), { textContent: "mine" })); } }, "clash"));
  const [before, id] = await page.evaluate(() => [minna.app.arrangement.pages.map((p) => p.name), minna.app.arrangement.spaces[0].id]);
  assert.deepEqual(before, ["Today"]);
  await page.evaluate(() => minna.change("Blue", (draft) => { draft.look.hue = 1; draft.pages.push({ id: "x", name: "X", layout: "tidy", root: null }); }));
  await page.evaluate((id) => minna.run("space", id), id);
  await open_("My notes");
  assert.ok(!(await page.evaluate(() => minna.app.arrangement.pages.map((p) => p.name))).includes("X"));
  await page.keyboard.press("Control+2");
  await open_("Work");
  assert.deepEqual(await page.evaluate(() => [minna.app.look.hue, minna.app.arrangement.pages.at(-1).name]), [1, "X"]);
  await page.evaluate(() => minna.run("space", "nowhere"));
  await page.evaluate(() => minna.run("column"));
});
