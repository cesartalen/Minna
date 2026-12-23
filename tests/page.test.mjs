import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors;
async function start(options = {}) {
  context = await app.context(options);
  page = await context.newPage();
  page.setDefaultTimeout(5000);
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(app.url, { timeout: 30_000 });
  await page.locator("[data-leaf=rest] [data-note]").first().waitFor();
  await page.evaluate(() => { while (String(minna.get("command", "open").run).includes("Opening ")) minna.drop(minna.get("command", "open")); });
  await rest();
}
beforeEach(() => start());
afterEach(async () => {
  await context.close();
  assert.deepEqual(errors, []);
});

const rest = (ms = 450) => page.waitForTimeout(ms);
const sheet = (id) => page.locator(`[data-leaf="${id}"]`);
const grip = (id) => sheet(id).locator("[data-drag^=leaf]");
const card = () => page.locator(".card");
/** Today, as "row(col(news,diary),…)", with the sheets of a shared place joined by "+". */
const shape = () =>
  page.evaluate(() => {
    const of = (n) => (!n ? "" : n.t === "leaf" ? n.tabs.map((s) => s.part ?? minna.notes.get(s.note)?.title ?? s.form).join("+") : `${n.t}(${n.kids.map(of)})`);
    return of(minna.openPage().root);
  });
const TODAY = "row(col(news,diary),col(italian,house,rest))";
const box = (id) => sheet(id).boundingBox();
const boxes = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[aria-label="The page"] > [data-leaf]')].map((e) => [e.dataset.leaf, Object.values(e.getBoundingClientRect().toJSON()).map(Math.round).join()])));
const steps = () => page.evaluate(() => minna.app.steps.length);
const undo = async () => { await page.evaluate(() => minna.undo()); await rest(); };
const focused = () => page.evaluate(() => document.activeElement.closest("[data-leaf]")?.dataset.leaf);
/** Takes hold in the middle of `from` and goes to a part of `to`, from 0 to 1. */
async function hold(from, to, [u, v]) {
  const [a, b] = [await from.boundingBox(), await box(to)];
  await page.mouse.move(a.x + Math.min(60, a.width / 2), a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * u, b.y + b.height * v, { steps: 8 });
  await rest(60);
}
const release = async () => { await page.mouse.up(); await rest(); };

test("a sheet is dragged to every side, the middle and the heading, and the card says it first", async () => {
  const cases = [
    [[0.1, 0.5], "to the left of The house", "row(col(news,diary),col(italian,row(rest,house)))"],
    [[0.9, 0.5], "to the right of The house", "row(col(news,diary),col(italian,row(house,rest)))"],
    [[0.5, 0.95], "below The house", TODAY],
    [[0.5, 0.5], "changes places with The house", "row(col(news,diary),col(italian,rest,house))"],
    [[0.5, 0.05], "shares a place with The house", "row(col(news,diary),col(italian,house+rest))"],
  ];
  for (const [at, says, after] of cases) {
    await hold(grip("rest"), "house", at);
    assert.equal(await card().innerText(), `Everything else\n${says}`);
    assert.equal(await shape(), TODAY, "nothing moves before it is let go");
    const before = await steps();
    await release();
    assert.equal(await shape(), after);
    if (after !== TODAY) {
      assert.equal(await steps(), before + 1, "one step");
      await undo();
      assert.equal(await shape(), TODAY);
    }
  }
  assert.equal(await page.locator(".card").count(), 0);
});

test("along the whole edge of the page", async () => {
  const s = await page.getByRole("group", { name: "The page", exact: true }).boundingBox();
  const g = await grip("diary").boundingBox();
  await page.mouse.move(g.x + 60, g.y + 20);
  await page.mouse.down();
  await page.mouse.move(s.x + 6, s.y + 300, { steps: 5 });
  await rest(60);
  assert.match(await card().innerText(), /along the whole left side/);
  await release();
  assert.equal(await shape(), "row(diary,news,col(italian,house,rest))");
});

test("Escape puts it back, and a click is still a click", async () => {
  await hold(grip("news"), "rest", [0.1, 0.5]);
  await page.keyboard.press("Escape");
  await release();
  assert.equal(await shape(), TODAY);
  assert.equal(await page.locator(".card").count(), 0);
  const row = sheet("house").locator("[data-note]").first();
  await hold(row, "news", [0.9, 0.5]);
  assert.match(await card().innerText(), /Boiler service\nto the right of News/);
  await release();
  assert.equal(await shape(), "row(col(row(news,Boiler service),diary),col(italian,house,rest))");
  assert.equal(await page.locator(".beside").count(), 0, "the row was not pressed");
  await undo();
  await row.click();
  await page.locator(".beside").waitFor();
});

test("a page dropped on a page is copied, and the original stays", async () => {
  await hold(page.locator("[data-drag='page:lisbon']").first(), "news", [0.95, 0.5]);
  assert.equal(await card().innerText(), "Back to Lisbon\na copy of its sheet, to the right of News");
  await release();
  assert.equal(await shape(), "row(col(row(news,A week in Lisbon),diary),col(italian,house,rest))");
  assert.equal(await page.evaluate(() => minna.app.arrangement.pages.find((p) => p.id === "lisbon").root.kids.length), 2);
});

test("tabs: shown without a step, dragged out, moved with the keyboard", async () => {
  await hold(grip("rest"), "house", [0.5, 0.05]);
  await release();
  const before = await steps();
  await sheet("house").getByRole("tab", { name: "The house" }).click();
  await sheet("house").locator("[data-note]", { hasText: "Boiler" }).first().waitFor();
  assert.equal(await steps(), before);
  await hold(sheet("house").getByRole("tab", { name: "The house" }), "news", [0.1, 0.5]);
  assert.match(await card().innerText(), /The house\nto the left of News/);
  await release();
  assert.equal(await shape(), "row(col(row(house,news),diary),col(italian,rest))");
});

test("a border: pulled as one step, stopped by Escape, moved with keys", async () => {
  const border = page.locator(".border.x").first();
  const b = await border.boundingBox();
  const before = [await box("news"), await steps()];
  const pull = async (dx) => {
    await page.mouse.move(b.x + 5, b.y + 100);
    await page.mouse.down();
    await page.mouse.move(b.x + 5 + dx, b.y + 100, { steps: 10 });
    await rest(50);
  };
  await pull(-75);
  assert.equal((await box("news")).width, before[0].width - 75);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await rest();
  assert.deepEqual([await box("news"), await steps()], before);
  await pull(-75);
  await release();
  assert.deepEqual([(await box("news")).width, await steps()], [before[0].width - 75, before[1] + 1]);
  await border.focus();
  await page.keyboard.press("ArrowRight");
  await rest();
  assert.equal((await box("news")).width, before[0].width - 43);
});

test("the keyboard: to a sheet, moving it, sizing it, filling, taking away", async () => {
  await page.keyboard.press("Alt+ArrowRight");
  assert.equal(await focused(), "news");
  await page.keyboard.press("Alt+ArrowDown");
  assert.equal(await focused(), "diary");
  await page.keyboard.press("Alt+Shift+ArrowUp");
  await rest();
  assert.equal(await shape(), "row(col(diary,news),col(italian,house,rest))");
  assert.equal(await focused(), "diary");
  const { height } = await box("diary");
  await page.keyboard.press("Control+Alt+ArrowDown");
  await rest();
  assert.equal((await box("diary")).height, height + 32);
  const exact = await boxes();
  await page.keyboard.press("f");
  await rest();
  assert.equal((await box("diary")).width, 1052);
  await page.keyboard.press("Escape");
  await rest();
  assert.deepEqual(await boxes(), exact);
  await page.keyboard.press("Delete");
  await rest();
  assert.equal(await shape(), "row(news,col(italian,house,rest))");
  assert.ok(await focused(), "the keyboard is still on the page");
  await page.getByRole("status").getByRole("button", { name: "Undo" }).click();
  await rest();
  assert.equal(await shape(), "row(col(diary,news),col(italian,house,rest))");
});

test("a note lies beside the page, a chain of them goes back, and closing restores the page and the focus", async () => {
  await page.setViewportSize({ width: 1100, height: 760 });
  await rest();
  const exact = await boxes();
  const row = sheet("house").locator("[data-note]").first();
  await row.focus();
  await page.evaluate(() => minna.run("open", "The house/Boiler service"));
  await rest();
  assert.deepEqual(await boxes(), exact, "the page has not moved");
  const heading = page.locator(".beside h2");
  assert.equal(await heading.innerText(), "Boiler service");
  await page.evaluate(() => minna.run("open", "The house/Paint colours"));
  await rest();
  assert.equal(await heading.innerText(), "Paint colours");
  await page.keyboard.press("Escape");
  await rest();
  assert.equal(await heading.innerText(), "Boiler service");
  await page.reload();
  await heading.waitFor();
  await page.keyboard.press("Escape");
  await rest();
  assert.equal(await heading.count(), 0);
  assert.deepEqual(await boxes(), exact);
  assert.equal(await focused(), "news", "after a reload the page's first sheet");
  assert.equal(await steps(), 0);
});

test("a note takes its place beside only when every sheet keeps its size and place", async () => {
  await page.evaluate(() => minna.changePage("Lists", (p) => p.root.kids.forEach((col) => col.kids.forEach((l) => { l.tabs[0].form = "list"; }))));
  const setup = (x) => page.evaluate((x) => { const { mount } = minna.get("form", "list"); minna.add("form", { id: "list", title: "List", mount, fits: () => true, sizes: [["Few", 0, 0], ["All", x, 100]] }); }, x);
  await page.setViewportSize({ width: 1900, height: 1000 });
  await setup(300);
  await rest();
  const wide = await box("news");
  await page.evaluate(() => minna.run("open", "The house/Boiler service"));
  await rest();
  const less = await box("news");
  assert.ok(less.width < wide.width && less.height === wide.height);
  await page.keyboard.press("Escape");
  await setup(900);
  await page.evaluate(() => minna.run("open", "The house/Boiler service"));
  await rest();
  assert.deepEqual(await box("news"), wide);
});

test("Keep it here makes the note part of the page", async () => {
  await page.evaluate(() => minna.run("open", "The house/Boiler service"));
  await page.getByRole("button", { name: "Keep it here" }).click();
  await rest();
  assert.equal(await shape(), "row(col(news,diary),col(italian,house,rest),Boiler service)");
  assert.equal(await page.locator(".beside").count(), 0);
});

test("what is chosen is counted, drawn a thread to, and Only these gives its room to the others", async () => {
  const exact = await boxes();
  await page.evaluate(() => minna.choose({ label: "x", notes: ["The house/Boiler service", "Diary/2026-10-14"], from: "house" }));
  await rest(700);
  assert.equal(await sheet("diary").locator(".count b").innerText(), "1");
  assert.equal(await sheet("house").locator(".count").count(), 0, "not where it was chosen");
  await sheet("diary").locator(".count button").or(sheet("diary").locator(".count b")).last().click();
  await rest(800);
  assert.ok((await page.locator("[aria-label='The page'] > svg path").count()) > 0);
  await page.evaluate(() => { minna.app.pick = { ...minna.app.pick, only: true }; });
  await rest();
  assert.equal((await box("news")).height, 42);
  assert.ok((await box("diary")).height > 600);
  await page.evaluate(() => { minna.app.pick = { ...minna.app.pick, only: false }; });
  await rest();
  assert.deepEqual(await boxes(), exact);
  await page.keyboard.press("Escape");
  await rest();
  assert.equal(await page.locator("[data-lit], [aria-label='The page'] > svg path").count(), 0);
});

test("the sheet's menu: colour, sharing, its own place, a copy, another page", async () => {
  const menu = async (id, name) => {
    await grip(id).focus();
    await page.keyboard.press("Enter");
    if (name) await page.getByRole("dialog").getByRole("button", { name }).click();
    await rest();
  };
  await menu("house", "Sea");
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector("[data-leaf=house] .paper")).getPropertyValue("--h")), "195");
  await page.keyboard.press("Escape");
  await rest();
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.equal(await focused(), "house");
  await menu("house", "Share a place with…");
  await page.getByRole("dialog").getByRole("button", { name: "News" }).click();
  await rest();
  assert.equal(await shape(), "row(col(news+house,diary),col(italian,rest))");
  await menu("news", "Give it its own place");
  assert.equal(await shape(), "row(col(row(news,house),diary),col(italian,rest))");
  await menu("rest", "Make a copy beside");
  assert.equal((await shape()).match(/rest/g).length, 2);
  await menu("diary", "Move to a page…");
  await page.getByRole("dialog").getByRole("button", { name: "Back to Lisbon" }).click();
  await rest();
  assert.ok(!(await shape()).includes("diary"));
  await page.getByRole("button", { name: "Go there" }).click();
  await rest();
  assert.equal((await shape()).match(/diary/g).length, 2);
});

test("an empty page offers every part", async () => {
  await page.evaluate(() => minna.changePage("Empty", (p) => { p.root = null; }));
  await page.getByRole("button", { name: "Put Diary here" }).click();
  await rest();
  assert.equal(await shape(), "diary");
});

test("on a phone: one sheet at a time, names above, a note over it with Back", async () => {
  await context.close();
  await start({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  assert.equal((await box("news")).width, 390 - ((await box("news")).x || 0));
  await page.getByRole("tab", { name: "Diary" }).tap();
  await rest(900);
  assert.equal(await page.getByRole("tab", { name: "Diary" }).getAttribute("aria-selected"), "true");
  await page.evaluate(() => minna.run("open", "The house/Boiler service"));
  await rest();
  await page.locator(".beside").getByRole("button", { name: "Today" }).tap();
  await rest();
  assert.equal(await page.locator(".beside").count(), 0);
});

test("touch: a heading is dragged at once, a line after a moment's rest", async () => {
  await context.close();
  await start({ hasTouch: true });
  const cdp = await context.newCDPSession(page);
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  const go = async (from, to, wait) => {
    await touch("touchStart", ...from);
    await rest(wait);
    for (let i = 1; i <= 6; i++) await touch("touchMove", ...from.map((v, j) => v + ((to[j] - v) * i) / 6));
    await rest(80);
    const text = (await card().count()) ? await card().innerText() : "";
    await touch("touchEnd");
    await rest();
    return text;
  };
  const [g, h] = [await grip("rest").boundingBox(), await box("house")];
  const left = [h.x + 20, h.y + h.height / 2];
  assert.match(await go([g.x + 60, g.y + 20], left, 0), /to the left of The house/);
  await undo();
  const line = await sheet("news").locator("[data-note]").first().boundingBox();
  const at = [line.x + 80, line.y + 20];
  assert.equal(await go(at, [at[0], at[1] + 200], 0), "", "that was scrolling");
  assert.match(await go(at, left, 450), /to the left of The house/);
});
