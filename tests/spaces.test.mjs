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
  await page.evaluate(() => minna.allow("flashcards", "")); // off until somebody wants it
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
const more = async (name) => {
  const item = page.locator("aside li", { hasText: name });
  await item.hover();
  await item.getByRole("button", { name: `More for ${name}` }).click();
};
const shape = () => page.evaluate(() => JSON.stringify(minna.openPage().root));
const wait = (text) => page.getByText(text).first().waitFor();
/** `own`: with the part about its name that is offered when there is none. */
async function make(name, own = false) {
  await page.evaluate(() => minna.run("new-space"));
  await field().fill(name);
  const part = page.getByRole("checkbox", { name: /A new part/ });
  if (!own && (await part.count())) await part.click();
  await field().press("Enter");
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
  await until(() => [...document.querySelectorAll("dialog label")].filter((l) => l.querySelector(":checked")).map((l) => l.innerText).join() === "Italian");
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
  assert.deepEqual(await names("Parts"), ["Bread", "Everything else"]);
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
  assert.deepEqual(await names("Parts"), ["Tax", "Everything else"]);
  await page.keyboard.press("Control+1");
  await open_("My notes");
  assert.equal((await names("Parts")).at(-1), "Tax");
  await page.keyboard.press("Control+2");
  await open_("Work");
  await more("Tax");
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

test("a text begun on a wall belongs to the space it was begun in, however soon one goes on", async () => {
  await start();
  await make("Work");
  await page.evaluate(() => minna.changePage("Empty", (p) => { p.root = null; }));
  await page.evaluate(() => minna.run("layout", "free"));
  const before = await page.evaluate(() => minna.notes.all.length);
  await page.locator(".stage").dblclick({ position: { x: 500, y: 400 } });
  await until(() => document.activeElement.isContentEditable);
  await page.keyboard.type("Half a thought");
  await page.keyboard.press("Control+1");
  await open_("My notes");
  await page.keyboard.press("Control+z");
  await open_("Work");
  await until((n) => minna.notes.all.length === n, before);
  await page.keyboard.press("Control+y");
  await until(() => minna.notes.all.some((n) => n.title === "Half a thought"));
  assert.equal(await page.evaluate(() => minna.spaceOf(minna.app.arrangement).name), "Work");
});

test("a slow disk holds nobody back, and undo still knows where it was written", async () => {
  await start();
  await make("Work");
  const id = "The house/Boiler service";
  await page.evaluate((id) => minna.run("edit", id), id);
  await until(() => document.activeElement.isContentEditable);
  await page.keyboard.press("Control+End");
  await page.evaluate(() => {
    const write = minna.core.write;
    minna.core.write = async (...args) => (await new Promise((ok) => setTimeout(ok, 1500)), write(...args));
  });
  await page.keyboard.type(" Half a word");
  const took = await page.evaluate(async () => {
    const from = performance.now();
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "1", ctrlKey: true, bubbles: true, cancelable: true }));
    while (minna.app.space !== "" && performance.now() - from < 5000) await new Promise((ok) => setTimeout(ok, 5));
    return performance.now() - from;
  });
  assert.ok(took < 700, `${took} ms`);
  await until(async (id) => (await minna.core.read([id]))[0].text.includes("Half a word"), id);
  await page.keyboard.press("Control+z");
  await open_("Work");
  await until(async (id) => !(await minna.core.read([id]))[0].text.includes("Half a word"), id);
});

test("a column of a plugin's leaves the open space to the bar", async () => {
  await start();
  await make("Work");
  assert.equal(await page.locator(".bar").getByRole("button", { name: "Work, change space" }).count(), 0);
  const all = () => page.getByRole("button", { name: "Work, change space" });
  await page.evaluate(() => { window.end = minna.add("piece", { id: "column", mount(el) { el.append("mine"); } }, "test"); });
  await page.locator(".bar").getByRole("button", { name: "Work, change space" }).waitFor();
  await page.evaluate(() => window.end());
  await page.locator("aside").getByRole("button", { name: "Work, change space" }).waitFor();
  assert.equal(await all().count(), 1);
});

test("a round of Five questions goes on when the first space is made", async () => {
  await start();
  await page.evaluate(() => minna.run("quiz"));
  await page.getByRole("textbox", { name: "Your guess" }).fill("a guess");
  await make("Work");
  await page.keyboard.press("Control+1");
  await open_("My notes");
  await until(() => document.querySelector(".quiz input")?.value === "a guess");
});

test("a part with the name of a space is offered beside it", async () => {
  await start();
  await make("Italian");
  await page.keyboard.press("Control+1");
  await open_("My notes");
  for (const words of ["italian", "go to italian"]) {
    await page.locator("#find").fill(words);
    await wait("Go to the space Italian");
    await button("Open the part Italian").waitFor();
  }
  await button("Open the part Italian").click();
  await until(() => minna.app.page === "part:italian" && minna.app.space === "");
});

test("a space with a name of its own begins with a part about it, and one with nothing chosen is no dead end", async () => {
  await start();
  await make("Bread", true);
  assert.deepEqual(await names("Parts"), ["Bread", "Everything else"]);
  assert.match(await shape(), /bread/);
  assert.equal(await page.evaluate(() => minna.app.steps.length), 1);
  await page.keyboard.press("Control+1");
  await open_("My notes");
  assert.ok(!(await names("Parts")).includes("Bread"));
  await page.keyboard.press("Control+z");
  await until(() => !minna.app.arrangement.spaces && !minna.notes.parts.some((p) => p.id === "bread"));

  await page.evaluate(() => minna.run("new-space", "Nothing"));
  await page.getByRole("checkbox", { name: /A new part/ }).click();
  await page.keyboard.press("Enter");
  await open_("Nothing");
  await button("Put Diary here").waitFor();
  await page.evaluate(async () => {
    const { parts } = await minna.core.start();
    await minna.core.setParts(parts.head, [...parts.list, ...["tax", "tea"].map((id) => ({ id, title: id, folders: [], about: id, form: "", why: "", lang: "" }))]);
  });
  await page.getByText("In no space yet").waitFor();
  assert.deepEqual(await names("Parts"), ["tax", "tea", "Everything else"]);
  await more("tax");
  await button("Move down").waitFor();
  assert.equal(await button("Move up").count(), 0);
  await page.keyboard.press("Escape");
});

test("the last part of the space has nowhere further down to go", async () => {
  await start();
  await page.evaluate(() => minna.run("new-space", "Italian"));
  await page.getByRole("checkbox", { name: "Diary" }).click();
  await field().press("Enter");
  await open_("Italian");
  await page.evaluate(async () => {
    const { parts } = await minna.core.start();
    await minna.core.setParts(parts.head, [...parts.list, { id: "tax", title: "Tax", folders: [], about: "tax", form: "", why: "", lang: "" }]);
  });
  await page.getByText("In no space yet").waitFor();
  await more("Diary");
  await button("Move up").waitFor();
  assert.equal(await button("Move down").count(), 0);
});

test("a name that is emptied is still there", async () => {
  await start();
  await make("Work");
  await page.evaluate(() => minna.run("this-space"));
  await field().fill("  ");
  await field().press("Tab");
  assert.equal(await field().inputValue(), "Work");
});

test("“today” is the first page of any space", async () => {
  await start();
  await make("Work");
  await page.evaluate(() => { minna.go("form:index"); minna.go("today"); });
  await page.locator("aside li.here", { hasText: "Today" }).waitFor();
});

test("a part of the folder is removed from every space, and one goes to a page that is there", async () => {
  await start();
  await page.evaluate(() => minna.run("new-space", "Italian"));
  await page.getByRole("checkbox", { name: "Diary" }).click();
  await page.keyboard.press("Enter");
  await open_("Italian");
  await page.evaluate(() => minna.go("part:diary"));
  await page.keyboard.press("Control+1");
  await open_("My notes");
  await more("Diary");
  await button("Remove this part").click();
  await until(() => !minna.notes.part("diary"));
  assert.equal(await page.evaluate(() => minna.allPages(minna.app.arrangement).some((p) => JSON.stringify(p.root).includes('"part":"diary"'))), false);
  await page.keyboard.press("Control+2");
  await open_("Italian");
  await page.locator("aside li.here", { hasText: "Today" }).waitFor();
  assert.deepEqual(await names("Parts"), ["Italian", "Everything else"]);
  await page.keyboard.press("Control+z");
  await open_("My notes");
  await until(() => minna.notes.part("diary"));
  await page.keyboard.press("Control+2");
  await open_("Italian");
  assert.deepEqual(await names("Parts"), ["Italian", "Diary", "Everything else"]);
  assert.match(await shape(), /diary/);
});

test("in the dark every space has paper of its own, what is on it can be read, and without spaces nothing is new", async () => {
  await start({ colorScheme: "dark" });
  const paper = () => page.evaluate(() => {
    const cx = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
    const of = (name) => { cx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(name); cx.fillRect(0, 0, 1, 1); return [...cx.getImageData(0, 0, 1, 1).data].slice(0, 3); };
    const light = (c) => c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0);
    const ratio = (a, b) => { const [x, y] = [light(of(a)), light(of(b))].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    return { bg: of("--bg"), least: Math.min(...["--bg", "--col", "--soft"].flatMap((p) => ["--ink", "--sub", "--blue"].map((t) => ratio(t, p)))) };
  });
  const old = await paper();
  const all = [];
  for (const name of ["Italian", "News", "Diary", "Lisbon"]) {
    await make(name);
    await page.waitForTimeout(250);
    all.push(await paper());
  }
  for (const p of all) assert.ok(p.least >= 4.5, `${p.bg} ${p.least}`);
  for (const [i, a] of all.entries()) for (const b of [old, ...all.slice(i + 1)]) assert.ok(Math.max(...a.bg.map((v, k) => Math.abs(v - b.bg[k]))) >= 10, `${a.bg} and ${b.bg}`);
  await page.keyboard.press("Control+1");
  await open_("My notes");
  assert.deepEqual((await paper()).bg, old.bg);
});

test("what is written in a space without the part for new notes is seen there all the same", async () => {
  await start();
  await make("Tax", true);
  assert.deepEqual(await page.evaluate(() => minna.notes.here.map((p) => p.title)), ["Tax"]);
  await page.getByPlaceholder("Write anything").fill("Buy flour");
  await page.keyboard.press("Enter");
  await wait("Kept in your inbox.");
  await wait("Your inbox is in");
  await page.locator("aside li", { hasText: "Everything else" }).getByRole("button").first().click();
  await page.locator("main [data-note]", { hasText: "Buy flour" }).first().waitFor();
  await more("Everything else");
  await button("Keep in Tax").click();
  await page.getByText("Your inbox is in").waitFor({ state: "detached" });
  assert.deepEqual(await names("Parts"), ["Everything else", "Tax"]);
});

test("Undo closes the dialog of a space that goes with it", async () => {
  await start();
  await make("Work");
  await page.evaluate(() => minna.run("this-space"));
  await field().fill("Another name");
  await page.getByRole("status").getByRole("button", { name: "Undo" }).click();
  await until(() => !minna.app.arrangement.spaces && !document.querySelector("dialog"));
  assert.notEqual(await page.evaluate(() => document.activeElement.tagName), "BODY");
  await make("Work");
  await make("Lisbon");
  await page.evaluate(() => minna.run("this-space"));
  await field().waitFor();
  await page.evaluate(() => minna.undo());
  await open_("Work");
  await until(() => !document.querySelector("dialog"));
  assert.deepEqual(await page.evaluate(() => minna.app.arrangement.spaces.map((s) => s.name)), ["My notes", "Work"]);
});

test("Escape from a dialog that a menu opened goes back to the button of the menu", async () => {
  await start();
  await make("Work");
  await switcher("Work").focus();
  await page.keyboard.press("Enter");
  await button("Change Work").focus();
  await page.keyboard.press("Enter");
  await field().waitFor();
  await page.keyboard.press("Escape");
  await until(() => document.activeElement.ariaLabel === "Work, change space");
});

test("a plugin's way to “today” is no mistake in any space, and one to a page that is not there is", async () => {
  await start();
  await make("Work");
  await page.evaluate(async () => { await minna.allow("faulty", "1"); });
  await until(() => window.report?.includes("Faulty (faulty): runs."));
  for (const name of ["today", "page"]) {
    await page.evaluate(() => minna.go("form:faulty"));
    await button(name).click();
  }
  await until(() => window.report.includes("Did nothing: go:"));
  assert.equal((await page.evaluate(() => window.report)).match(/Did nothing: go:/g).length, 1);
  errors = errors.filter((e) => !e.includes("at the end")); // it always ends like that
});

test("a note that was written in here and in another space is only read when one comes back", async () => {
  await start();
  await make("Work");
  const id = "The house/Boiler service";
  const type = async (words) => {
    await page.evaluate((id) => minna.run("edit", id), id);
    await until(() => document.activeElement.isContentEditable);
    await page.keyboard.press("Control+End");
    await page.keyboard.type(words);
    await until(async ([id, words]) => (await minna.core.read([id]))[0].text.includes(words), [id, words]);
  };
  await type(" One.");
  await page.keyboard.press("Control+1");
  await open_("My notes");
  await type(" Two.");
  await page.keyboard.press("Control+2");
  await open_("Work");
  await until(() => document.activeElement.matches(".place"));
  await page.keyboard.press("Control+z");
  await open_("My notes");
  await until(async (id) => !(await minna.core.read([id]))[0].text.includes("Two."), id);
});

test("a long way back and forth is the same after a restart, with parts, spaces and removals", async () => {
  await start();
  const seen = () => page.evaluate(() => JSON.stringify([minna.notes.parts.map((p) => p.id), minna.app.arrangement.spaces?.map((s) => [s.name, s.parts]), minna.allPages(minna.app.arrangement).map((p) => [p.name, p.root])]));
  const count = () => page.evaluate(() => minna.app.steps.length);
  const all = [await seen()];
  const did = async (run) => {
    const before = await count();
    await run();
    await until((n) => minna.app.steps.length === n + 1, before);
    all.push(await seen());
  };
  await did(() => make("Bread", true));
  await did(() => make("Tax", true));
  await did(() => page.evaluate(() => minna.change("Green", (d) => void (d.look.hue = 150))));
  await did(async () => { await page.evaluate(() => minna.run("this-space")); await button("Remove this space").click(); });
  await did(() => make("Garden", true));
  await did(async () => { await page.evaluate(() => minna.run("this-space")); await button("Remove this space").click(); });
  await did(() => page.evaluate(() => minna.run("layout", "free")));
  await did(() => make("Lisbon"));
  const steps = await count();
  const reload = async () => { await page.evaluate(() => minna.keep()); await page.reload(); await page.locator("main").waitFor(); };
  await reload();
  for (let i = steps; i-- > 0; ) {
    await page.evaluate(() => minna.undo());
    assert.equal(await seen(), all[i], `undone to ${i}`);
    if (i === 4) await reload();
  }
  await reload();
  for (let i = 1; i <= steps; i++) {
    await page.evaluate(() => minna.redo());
    assert.equal(await seen(), all[i], `done again to ${i}`);
    if (i === 3) await reload();
  }
});

test("the column says where the inbox is, on any page and whichever part has it", async () => {
  await start();
  await make("Italian");
  await page.getByPlaceholder("Write in Italian").waitFor();
  const inbox = () => page.evaluate(() => { const li = [...document.querySelectorAll("aside li")].find((l) => l.innerText === "Your inbox is in"); return li?.nextElementSibling.querySelector("button").innerText; });
  assert.equal(await inbox(), "Everything else");
  assert.equal(await page.getByText(/new notes/i).count(), 0, "nothing is said of where the next one goes");
  await page.evaluate(async () => {
    const { parts } = await minna.core.start();
    await minna.core.setParts(parts.head, parts.list.map((p) => (p.id === "diary" ? { ...p, folders: [...p.folders, "inbox"] } : p)));
  });
  await until(() => [...document.querySelectorAll("aside li")].at(-1).innerText.startsWith("Diary"));
  assert.equal(await inbox(), "Diary");
});

test("the keyboard is never left nowhere", async () => {
  await start();
  await make("Work");
  const on = () => page.evaluate(() => document.activeElement.ariaLabel ?? document.activeElement.className);
  const somewhere = async (what) => { await page.waitForTimeout(400); assert.notEqual(await page.evaluate(() => document.activeElement.tagName), "BODY", what); };
  const change = async () => {
    await switcher("Work").focus();
    await page.keyboard.press("Enter");
    await button("Change Work").focus();
    await page.keyboard.press("Enter");
    await field().waitFor();
  };
  await change();
  await button("Change its look").focus();
  await page.keyboard.press("Enter");
  await page.getByRole("complementary", { name: "Make it yours" }).waitFor();
  await somewhere("change its look");
  assert.equal(await on(), "Work, change space");
  await page.keyboard.press("Escape");
  await page.getByRole("complementary", { name: "Make it yours" }).waitFor({ state: "detached" });
  await somewhere("after the look");
  await change();
  await button("Move up").focus();
  await page.keyboard.press("Enter");
  await somewhere("moved to the top");
  assert.equal(await page.evaluate(() => document.activeElement.innerText), "Move up");
  await page.locator("dialog").getByRole("button", { name: "Close", exact: true }).focus();
  await page.keyboard.press("Enter");
  await somewhere("closed by its button");
  for (const what of ["Keep in Work", "Take out of Work"]) {
    await more("Everything else"); // which goes to another place in the column, or from it
    await button(what).focus();
    await page.keyboard.press("Enter");
    await button(what).waitFor({ state: "detached" });
    await somewhere(what);
  }
  await change();
  await button("Remove this space").focus();
  await page.keyboard.press("Enter");
  await open_("My notes");
  await somewhere("removed");
});

test("a part moves among those that are seen, also when one that no space has lies first", async () => {
  await start();
  await page.evaluate(() => minna.run("new-space", "Italian"));
  await page.getByRole("checkbox", { name: "Diary" }).click();
  await field().press("Enter");
  await open_("Italian");
  await page.evaluate(async () => {
    const { parts } = await minna.core.start();
    await minna.core.setParts(parts.head, [{ id: "tax", title: "Tax", folders: [], about: "tax", form: "", why: "", lang: "" }, ...parts.list]);
  });
  await page.getByText("In no space yet").waitFor();
  assert.deepEqual(await names("Parts"), ["Italian", "Diary", "Tax", "Everything else"]);
  await more("Italian");
  await button("Move down").click();
  await until(() => minna.notes.here.map((p) => p.id).join() === "diary,italian,tax");
  await more("Italian");
  await button("Move up").click();
  await until(() => minna.notes.here.map((p) => p.id).join() === "italian,diary,tax");
});

test("a round is still there when its space is brought back", async () => {
  await start();
  await make("Work");
  await page.evaluate(() => minna.remember("flashcards/rounds", { ...minna.app.remembered["flashcards/rounds"], [minna.app.space]: { ids: ["x"], since: 0 } }));
  const id = await page.evaluate(() => minna.app.space);
  await page.evaluate(() => minna.run("this-space"));
  await button("Remove this space").click();
  await open_("My notes");
  await page.evaluate(() => minna.run("quiz"));
  await page.getByRole("textbox", { name: "Your guess" }).fill("a guess");
  await until(() => minna.app.remembered["flashcards/rounds"][""]);
  await page.evaluate(() => minna.undo());
  await open_("Work");
  assert.deepEqual(await page.evaluate((id) => minna.app.remembered["flashcards/rounds"][id], id), { ids: ["x"], since: 0 });
});
