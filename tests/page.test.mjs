import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors;
async function start(options = {}) {
  context = await app.context(options);
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(app.url, { timeout: 30_000 });
  await page.locator("[data-leaf=rest] [data-note]").first().waitFor();
  await rest();
}
beforeEach(() => start());
afterEach(async () => {
  await context.close();
  assert.deepEqual(errors, []);
});

/** Without a time: until the sheets lie still, since a busy computer may show no frame for half a second. */
const rest = async (ms) => {
  await page.waitForTimeout(ms ?? 450);
  if (ms) return;
  await page.evaluate(async () => {
    const at = () => [...document.querySelectorAll("[data-leaf]")].map((e) => Object.values(e.getBoundingClientRect().toJSON()).join()).join(" ");
    for (let was = "", same = 0; same < 4; ) {
      await new Promise(requestAnimationFrame);
      const now = at();
      same = now === was ? same + 1 : 0;
      was = now;
    }
  });
};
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
    assert.equal(await steps(), before + 1, "one step");
    await undo();
    assert.equal(await shape(), TODAY);
  }
  await hold(grip("rest"), "house", [0.5, 0.95]);
  assert.equal(await card().innerText(), "Everything else", "it lies below The house already");
  await release();
  assert.equal(await steps(), 0);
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
  await page.locator("section.beside").waitFor();
});

test("a button works at once after something was dropped", async () => {
  await hold(grip("news"), "rest", [0.1, 0.5]);
  const clicks = await page.evaluate(() => {
    const free = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Free");
    const send = (el, type) => el.dispatchEvent(new PointerEvent(type, { pointerId: 1, isPrimary: true, bubbles: true, cancelable: true }));
    let clicks = 0;
    free.addEventListener("click", () => clicks++);
    send(document.body, "pointerup");
    // The sheet was moved in the page meanwhile, so the browser makes no click of the drag.
    send(free, "pointerdown");
    send(free, "pointerup");
    send(free, "click");
    return clicks;
  });
  assert.equal(clicks, 1);
  await page.mouse.up();
  await rest();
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
  const heading = page.locator("section.beside h1");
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
  assert.equal(await sheet("diary").locator(".count").innerText(), "1");
  assert.equal(await sheet("house").locator(".count").count(), 0, "not where it was chosen");
  await sheet("diary").locator(".more button").or(sheet("diary").locator(".count")).last().click();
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
  assert.equal(await page.locator("section.beside").getByRole("button", { name: /^Back/ }).count(), 0, "one way back, in the bar");
  await page.getByRole("button", { name: "Back", exact: true }).tap();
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

const choose = (...notes) => page.evaluate((notes) => minna.choose({ label: "x", notes }), notes);
const layRow = (...parts) => page.evaluate((parts) => minna.changePage("A row", (p) => { p.root = { t: "row", size: parts.map(() => 1 / parts.length), kids: parts.map((part) => ({ t: "leaf", id: part, on: 0, tabs: [{ id: part, part }] })) }; }), parts);
const put = (what) => page.evaluate((what) => minna.run("put", what), what);
const lines = () => page.locator("[aria-label='The page'] > svg path").count();
const top = (id) => sheet(id).evaluate((e) => Math.max(0, ...[...e.querySelectorAll(".body *")].map((x) => x.scrollTop)));
/** Waits for what takes longer on a busy computer. */
async function until(ok) {
  for (let i = 0; !(await ok()); i++) {
    assert.ok(i < 40, `never: ${ok}`);
    await rest(150);
  }
}
const near = (a, b, by = 3) => ["x", "y", "width", "height"].every((k) => Math.abs(a[k] - b[k]) <= by);

test("the preview is where it lands, for every side of every sheet", async () => {
  for (const [from, to, at] of [["italian", "house", [0.1, 0.5]], ["rest", "news", [0.9, 0.5]], ["news", "rest", [0.5, 0.9]], ["house", "diary", [0.5, 0.5]], ["diary", "italian", [0.1, 0.6]]]) {
    await hold(grip(from), to, at);
    await rest(200);
    const said = await page.locator(".cover ~ .slot").boundingBox();
    await release();
    await rest(500);
    const got = await box(from);
    assert.ok(near(said, got, 6), `${from} to ${to}: ${JSON.stringify([said, got])}`);
    await undo();
  }
});

test("with Only these there are no borders, and a drag has the whole page to land on", async () => {
  await layRow("news", "diary", "house");
  await choose("Diary/2026-12-20", "The house/Paint colours");
  await page.evaluate(() => { minna.app.pick = { ...minna.app.pick, only: true }; });
  await rest();
  assert.equal((await box("news")).height, 42);
  assert.equal(await page.getByRole("separator").count(), 0);
  await grip("diary").focus();
  const before = await steps();
  await page.keyboard.press("Alt+Control+ArrowRight");
  assert.equal(await steps(), before);
  await hold(grip("house"), "diary", [0.9, 0.5]);
  assert.equal(await page.evaluate(() => minna.app.pick.only), false);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal(await page.evaluate(() => minna.app.pick.only), true, "as it was");
});

test("a filled sheet has no threads across it, nothing behind it for the keyboard, and gives way to what is asked for", async () => {
  await put("note:The house/Boiler service");
  await rest();
  await page.evaluate(() => minna.choose({ label: "x", notes: ["The house/Boiler service"], from: "house" }));
  await rest(800);
  assert.ok(await lines());
  await grip("diary").focus();
  await page.keyboard.press("f");
  await rest(800);
  assert.equal(await lines(), 0);
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    const at = await focused();
    assert.ok(!at || at === "diary", at);
  }
  await page.evaluate(() => minna.run("open", "The house/Boiler service"));
  await rest();
  assert.equal(await page.evaluate(() => minna.app.remembered.open ?? null), null);
  assert.equal(await page.evaluate(() => document.activeElement.closest("[data-leaf]").getAttribute("aria-label")), "Boiler service");
});

test("the keyboard reaches every tab, also those on a phone", async () => {
  for (const id of ["news", "italian", "diary"]) await page.evaluate((id) => minna.changePage("Together", (p) => {
    const all = (n) => (n.t === "leaf" ? [n] : n.kids.flatMap(all));
    all(p.root).find((l) => l.id === "house").tabs.push({ id: `${id}2`, part: id });
  }), id);
  await grip("house").focus();
  await page.keyboard.press("ArrowRight");
  const names = [];
  for (let i = 0; i < 4; i++) {
    names.push(await page.evaluate(() => document.activeElement.textContent));
    await page.keyboard.press("ArrowRight");
  }
  assert.deepEqual(names, ["The house", "News", "Italian", "Diary"]);
  await page.setViewportSize({ width: 390, height: 844 });
  await rest();
  await page.getByRole("tab", { name: "News", exact: true }).first().focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "Diary");
});

test("undo under the hand lets go of what is held, a sheet and a border alike", async () => {
  await hold(grip("rest"), "house", [0.5, 0.5]);
  await release();
  const swapped = await shape();
  await hold(grip("rest"), "news", [0.9, 0.5]);
  await page.keyboard.press("Control+z");
  await rest(100);
  assert.equal(await card().count(), 0);
  await release();
  assert.equal(await shape(), TODAY);
  await page.keyboard.press("Control+y");
  await rest();
  assert.equal(await shape(), swapped);
  const line = await page.getByRole("separator").first().boundingBox();
  await page.mouse.move(line.x + line.width / 2, line.y + line.height / 2);
  await page.mouse.down();
  await page.mouse.move(line.x + line.width / 2 + 50, line.y + line.height / 2 + 50, { steps: 4 });
  await page.keyboard.press("Control+z");
  await rest(100);
  await release();
  assert.equal(await shape(), TODAY);
  assert.equal(await steps(), 0);
});

test("a held Delete takes away one sheet, and undo says what it brought back", async () => {
  await grip("news").focus();
  await page.keyboard.down("Delete");
  for (let i = 0; i < 5; i++) await page.keyboard.down("Delete");
  await page.keyboard.up("Delete");
  await rest();
  assert.equal(await steps(), 1);
  await page.keyboard.press("Control+z");
  await rest();
  assert.equal(await page.locator(".message span").innerText(), "Undone: Taking away News");
});

test("everything chosen with Ctrl A can still be dragged", async () => {
  await page.locator("body").click({ position: { x: 640, y: 5 } });
  await page.keyboard.press("Control+a");
  await hold(sheet("house").locator("[data-note]").first(), "news", [0.9, 0.5]);
  assert.match(await card().innerText(), /to the right of News/);
  await page.keyboard.press("Escape");
  await page.mouse.up();
});

const monthOf = (month) => page.evaluate((month) => minna.choose({ label: "x", notes: minna.notes.all.filter((n) => n.date.startsWith(month)).map((n) => n.id) }), month);

test("a sheet that scrolled to show its answer goes back, unless somebody has read on", async () => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await rest(700);
  for (const read of [false, true]) {
    await monthOf("2026-10");
    await until(async () => (await top("news")) > 200);
    await rest(700);
    if (read) {
      const b = await box("news");
      await page.mouse.move(b.x + 200, b.y + 300);
      await page.mouse.wheel(0, -100);
      await rest(500);
    }
    await page.evaluate(() => minna.choose(null));
    await rest(700);
    await until(async () => (await top("news")) > 100 === read);
  }
});

test("the number is how many belong to the part, at any size, and what is not drawn can be shown", async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rest();
  for (const month of ["2026-12", "2026-07"]) {
    await monthOf(month);
    await rest(700);
    for (const id of ["news", "diary", "rest"]) {
      const own = await page.evaluate((id) => minna.notes.of(id).filter((n) => minna.app.pick.notes.includes(n.id)).length, id);
      const said = sheet(id).locator(".count");
      assert.equal((await said.count()) ? Number(await said.innerText()) : 0, own, `${id} ${month}`);
    }
    if (month === "2026-07") continue;
    // The story about October is not drawn at this size, and far down when News fills the page.
    await sheet("diary").getByRole("button", { name: "October", exact: true }).click();
    await rest(700);
    await sheet("news").locator(".more button").click();
    const seen = () => sheet("news").evaluate((e) => [...e.querySelectorAll("[data-lit]")].some((x) => { const r = x.getBoundingClientRect(); return r.height && r.top >= 0 && r.top < innerHeight - 40; }));
    await until(seen);
    await rest(2500);
    assert.ok(await seen(), "and it stays there when the lines at the top have been made whole");
    await page.evaluate(() => minna.run("fill"));
    await rest();
  }
});

test("a sheet that fades away is not asked what it shows any more", async () => {
  const warned = [];
  page.on("console", (m) => m.type() === "warning" && warned.push(m.text()));
  const faded = await page.evaluate(async () => {
    const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
    const out = document.querySelector('[data-leaf="diary"]');
    minna.changePage("Away", (p) => {
      const without = (n) => (n.t === "leaf" ? n : { ...n, kids: n.kids.map(without).map((k) => (k.id === "diary" ? null : k)).filter(Boolean), size: n.kids.filter((k) => k.id !== "diary").map((_, __, all) => 1 / all.length) });
      p.root = without(p.root);
    });
    // Half way out, for as long as this takes.
    while (out.isConnected && !out.getAnimations().length) await wait(0);
    const fading = out.getAnimations();
    for (const x of fading) x.pause();
    await wait(40);
    minna.add("form", { id: "list", title: "Another list", mount() {} }, "test");
    out.querySelector(".body").append(Object.assign(document.createElement("b"), { hidden: true }));
    await wait(0);
    const there = out.isConnected && fading.length > 0;
    for (const x of fading) x.finish();
    return there;
  });
  assert.equal(faded, true);
  assert.deepEqual(warned, []);
});

test("a sheet that is gone fills nothing", async () => {
  await put("form:night");
  await rest();
  await page.keyboard.press("f");
  await rest();
  assert.ok(await page.evaluate(() => minna.app.remembered.open.fill));
  await undo();
  await grip("news").focus();
  await page.keyboard.press("f");
  await rest();
  assert.equal(await page.evaluate(() => minna.app.remembered.open.fill), "news");
});

test("focus never lies under a note, and Tab goes past the borders there to the note itself", async () => {
  await page.setViewportSize({ width: 1024, height: 700 });
  await page.evaluate(() => minna.run("open", "The house/Boiler service"));
  await rest();
  await grip("news").focus();
  const at = () => page.evaluate(() => {
    const e = document.activeElement;
    const note = document.querySelector("section.beside");
    if (note?.contains(e)) return note.getAttribute("aria-label");
    return note && e.closest('[aria-label="The page"]') && e.getBoundingClientRect().left >= note.getBoundingClientRect().left ? "under it" : "";
  });
  for (let i = 0; i < 100 && !(await at()); i++) await page.keyboard.press("Tab");
  assert.equal(await at(), "Boiler service");
});

test("a long page that rolled under a drag rolls back when nothing was dropped", async () => {
  await page.evaluate(() => minna.changePage("Tall", (p) => { p.root = { t: "col", size: [0.2, 0.2, 0.2, 0.2, 0.2], kids: p.root.kids.flatMap((c) => c.kids) }; }));
  await rest();
  const stage = page.getByRole("group", { name: "The page" });
  const b = await stage.boundingBox();
  const g = await grip("news").boundingBox();
  await page.mouse.move(g.x + 60, g.y + 20);
  await page.mouse.down();
  await page.mouse.move(b.x + 300, b.y + b.height - 25, { steps: 6 });
  await rest(500);
  assert.ok((await stage.evaluate((e) => e.scrollTop)) > 100);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await rest(100);
  assert.equal(await stage.evaluate((e) => e.scrollTop), 0);
});

test("the notes of a part are worked out once, until a note changes", async () => {
  const [same, after] = await page.evaluate(async () => {
    const { notes } = minna;
    const was = notes.of("house");
    const same = was === notes.of("house");
    await notes.create("# A new hinge", "The house");
    return [same, notes.of("house").length - was.length];
  });
  assert.ok(same);
  assert.equal(after, 1);
});

test("one tab stop in the sheet's menu, and Only these is read while the pointer rests on it", async () => {
  await grip("house").focus();
  await page.keyboard.press("Enter");
  await rest(200);
  const stops = await page.getByRole("dialog").evaluate((e) => [...e.querySelectorAll("button")].filter((b) => b.offsetParent && b.tabIndex === 0).length);
  assert.equal(stops, 1);
  await page.keyboard.press("Escape");
  await choose("The house/Boiler service");
  const only = page.getByRole("button", { name: "Only these" });
  await only.click();
  await rest(300);
  const [ink, back] = await only.evaluate((e) => [getComputedStyle(e).backgroundColor, getComputedStyle(document.documentElement).getPropertyValue("--blue")].map((c) => { const x = new OffscreenCanvas(1, 1).getContext("2d"); x.fillStyle = c; x.fillRect(0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data].join(); }));
  assert.equal(ink, back);
});

test("the thread from a month begins at the month, and leaves it straight up or down, not along the year", async () => {
  for (const name of ["October", "July"]) {
    const month = sheet("diary").getByRole("button", { name, exact: true });
    await month.click();
    await page.waitForTimeout(900);
    const m = await month.boundingBox();
    const ends = await page.locator("[aria-label='The page'] > svg circle").evaluateAll((all) => all.map((e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }));
    assert.ok(ends.some(([x, y]) => x > m.x && x < m.x + m.width && Math.abs(y - m.y) < 8), JSON.stringify([m, ends]));
    const d = await page.locator('[aria-label="The page"] > svg path').first().getAttribute("d");
    const [x, y, X, Y] = d.match(/-?[\d.]+/g).map(Number);
    assert.ok(Math.abs(x - X) <= 1 && Math.abs(y - Y) > 10, d);
  }
});

test("the card says one thing at a time, and the top of a heading still means together", async () => {
  await hold(page.getByRole("complementary").getByRole("link", { name: "Italian" }).or(page.locator("aside [data-drag='part:italian']")).first(), "news", [0.5, 0.5]);
  assert.equal(await card().innerText(), "Italian\nchanges places with News");
  const news = await box("news");
  await page.mouse.move(news.x + news.width / 2, news.y + 12);
  await rest(80);
  assert.match(await card().innerText(), /shares a place with News/);
  await page.keyboard.press("Escape");
  await page.mouse.up();
});

test("whatever a choice has lit goes when the choice goes", async () => {
  for (const month of ["December", "July"]) {
    await sheet("diary").getByRole("button", { name: month, exact: true }).click();
    await until(async () => (await page.locator("[data-lit]").count()) > 0);
    await rest();
    await page.keyboard.press("Escape");
    await rest();
    assert.equal(await page.locator("[data-lit]").count(), 0, month);
  }
});

test("while a border is pulled the text keeps to its sheet, without gaps", async () => {
  const line = await page.getByRole("separator").nth(1).boundingBox();
  assert.ok(line.width < line.height);
  await page.mouse.move(line.x + 5, line.y + 200);
  await page.mouse.down();
  for (const way of [-1, 1]) {
    let worst = 0;
    for (let i = 1; i <= 12; i++) {
      await page.mouse.move(line.x + 5 + way * i * 12, line.y + 200);
      worst = Math.max(worst, await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => {
        const [frame, body] = ["", " .body"].map((of) => document.querySelector(`[data-leaf=news]${of}`).getBoundingClientRect().width);
        ok(Math.abs(frame - body));
      })))));
    }
    assert.ok(worst < 2, `${worst}`);
  }
  await page.keyboard.press("Escape");
  await page.mouse.up();
});

test("a held note that somebody takes away is let go of", async () => {
  await hold(sheet("house").locator("[data-note]").first(), "news", [0.9, 0.5]);
  assert.match(await card().innerText(), /to the right of News/);
  const id = await sheet("house").locator("[data-note]").first().getAttribute("data-note");
  const before = await shape();
  await page.evaluate((id) => minna.notes.remove(id), id);
  await rest(100);
  assert.equal(await card().count(), 0);
  await release();
  assert.equal(await shape(), before);
});

test("after writing the keyboard is on the page, and there is one main", async () => {
  await page.keyboard.press("n");
  await page.locator("[contenteditable=true]").waitFor();
  const mains = await page.locator("main").count();
  await page.keyboard.type("Bread for Saturday");
  await page.keyboard.press("Escape");
  await rest(600);
  assert.ok(await page.evaluate(() => document.activeElement.matches("main *")));
  assert.equal(mains, 1);
});

test("back on a page the keyboard is on the sheet one left", async () => {
  await grip("diary").focus();
  await page.evaluate(() => minna.go("lisbon"));
  await rest(500);
  assert.ok(await page.evaluate(() => document.activeElement.matches("main .place")));
  await page.evaluate(() => minna.go("today"));
  await rest(500);
  assert.equal(await page.evaluate(() => document.activeElement.closest("[data-leaf]")?.dataset.leaf), "diary");
});

test("in a heading nothing lies on something else, whatever is searched for, however long the name and in every look", async () => {
  await page.evaluate(() => {
    const [long] = minna.notes.parts.filter((p) => p.id === "house");
    minna.notes.setParts("A long name", minna.notes.parts.map((p) => (p === long ? { ...p, title: "Everything about the old house by the sea" } : p)));
    minna.changePage("Shared", (p) => { const [a, b] = p.root.kids[1].kids; a.tabs.push(...structuredClone(b.tabs).map((t) => ({ ...t, id: "shared" }))); });
    minna.app.pick = { label: "heating", notes: minna.notes.all.map((n) => n.id), from: "" };
  });
  const faults = () =>
    page.evaluate(() =>
      [...document.querySelectorAll("[data-leaf] header")].flatMap((head) => {
        const all = [...head.querySelectorAll("h2, .part > span, .count, .more .link, .tool, [role=tab]")].flatMap((e) => {
          let { left, right, top, bottom } = e.getBoundingClientRect();
          const cut = right;
          for (let a = e.parentElement; a !== head.parentElement; a = a.parentElement) {
            const box = a.getBoundingClientRect();
            if (getComputedStyle(a).overflowX === "visible" && a !== head) continue;
            [left, right, top, bottom] = [Math.max(left, box.left), Math.min(right, box.right), Math.max(top, box.top), Math.min(bottom, box.bottom)];
          }
          const what = `“${e.innerText || e.ariaLabel}”`;
          return right - left < 1 || bottom - top < 1 ? [] : [{ what, left, right, lost: cut - right }];
        });
        const where = `${head.closest("section").ariaLabel} ${Math.round(head.offsetWidth)}`;
        const over = all.flatMap((a, i) => all.slice(i + 1).filter((b) => a.left < b.right - 1 && b.left < a.right - 1).map((b) => `${where}: ${a.what} and ${b.what}`));
        return [...over, ...all.filter((a) => a.lost > 1).map((a) => `${where}: ${a.what} is cut`)];
      }),
    );
  const found = new Set();
  for (const look of [{}, { face: "book", size: 3, dense: 2, mode: "dark" }, { face: "narrow", size: 0, dense: 0 }])
    for (const width of [1920, 1280, 1000, 780]) {
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate((look) => minna.change("A look", (d) => Object.assign(d.look, look)), look);
      for (const note of ["", "The house/Boiler service", "News/2026-12-22 Tidal turbine passes its first full year under water"]) {
        await page.evaluate((note) => (note ? minna.run("open", note) : document.querySelector("[aria-label='Close this note']")?.click()), note);
        await rest();
        // At the top there is room for a short name beside what is searched for.
        assert.ok(await page.locator("#page-name").evaluate((e) => e.scrollWidth <= e.clientWidth), `Today is cut at ${width}`);
        for (const fault of await faults()) found.add(`${JSON.stringify(look)} ${width} ${fault}`);
      }
    }
  assert.deepEqual([...found], []);
});

/** What `look` says in every frame after `act`, for `ms`. */
const frames = (act, look, ms = 400) =>
  page.evaluate(`(async () => {
    const all = [];
    (${act})();
    for (const from = performance.now(); performance.now() < from + ${ms}; ) {
      await new Promise(requestAnimationFrame);
      all.push((${look})());
    }
    return all;
  })()`);

test("two pages are never seen through each other, and a note comes in as solid as it is", async () => {
  const old = await frames(() => minna.go("part:news"), () => !!document.querySelector("[data-leaf=rest]"));
  assert.ok(old.length && !old.slice(1).includes(true), "the old page goes at once");
  await page.evaluate(() => minna.go("today"));
  await rest();
  const seen = await frames(() => minna.run("open", minna.notes.of("house")[0].id), () => {
    const e = document.querySelector("section.beside");
    return e && [+getComputedStyle(e).opacity, Math.round(e.querySelector(".paper").getBoundingClientRect().left), +getComputedStyle(e.querySelector(".body")).opacity, e.querySelector("h1")?.innerText, Math.round(e.getBoundingClientRect().left)];
  });
  const there = seen.filter(Boolean);
  assert.ok(there.length > 3 && there.every(([a, , b, name]) => a === 1 && b === 1 && name), JSON.stringify(there));
  assert.equal(new Set(there.map((f) => f[4])).size, 1, "its panel is there from the start");
  assert.ok(there[0][1] > there.at(-1)[1], "from the side");
});

test("between Tidy and Free every sheet glides from where it was, with what is in it", async () => {
  const look = () => [...document.querySelectorAll("[data-leaf]")].map((e) => [e.dataset.leaf, Math.round(e.getBoundingClientRect().top), Math.round(e.getBoundingClientRect().left), e.innerText.length > 40 || !!e.querySelector("svg, img, canvas")]);
  for (const to of ["free", "tidy"]) {
    const before = await page.evaluate(look);
    const all = await frames(to === "free" ? () => minna.run("layout", "free") : () => minna.run("layout", "tidy"), look, 600);
    assert.ok(all.every((f) => f.length === 5 && f.every(([, , , full]) => full)), "never empty");
    const [, y, x] = before.find(([id]) => id === "rest");
    const [, y1, x1] = all[0].find(([id]) => id === "rest");
    await rest(); // on a busy computer it takes longer than the frames above
    const [, y2, x2] = (await page.evaluate(look)).find(([id]) => id === "rest");
    const far = Math.hypot(x2 - x, y2 - y);
    assert.ok(far > 5 && Math.hypot(x1 - x, y1 - y) < far, `${to}: ${[x, y, x1, y1, x2, y2]}`);
    await page.locator(".paper > .body + .body").first().waitFor({ state: "detached" }); // the picture is gone
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  const still = await frames(() => minna.run("layout", "free"), look);
  assert.ok(still.every((f) => f.every(([, , , full]) => full)), "never empty");
  assert.equal(new Set(still.map((f) => f.map(([id, y, x]) => [id, y, x]).join())).size, 1, "and at once");
});

test("a note says its name once, and in the heading when its title has scrolled away", async () => {
  await page.evaluate(() => minna.run("open", minna.notes.all.find((n) => n.title === "Boiler service").id));
  await rest();
  const name = page.locator("section.beside header h2");
  assert.equal(await name.count(), 0);
  await page.setViewportSize({ width: 1280, height: 420 });
  await rest();
  await page.locator("section.beside .scroll").evaluate((e) => e.scrollTo(0, 300));
  await name.waitFor();
  assert.equal(await name.innerText(), "Boiler service");
  await page.locator("section.beside .scroll").evaluate((e) => e.scrollTo(0, 0));
  await name.waitFor({ state: "detached" });
});

test("a page of one sheet has its form and menu in the bar, and no empty band", async () => {
  const over = () => page.evaluate(() => document.querySelector("[data-leaf] .paper > .body").getBoundingClientRect().top - document.querySelector(".bar").getBoundingClientRect().bottom);
  for (const id of ["part:news", "part:italian"]) {
    await page.evaluate((id) => minna.go(id), id);
    await rest();
    assert.ok((await over()) < 20, `${id}: ${await over()}`);
    assert.equal(await page.locator(".bar .tools").count(), 1);
  }
  await page.locator(".bar .tools button").first().click();
  await page.locator("[popover]:popover-open").first().waitFor();
  await page.keyboard.press("Escape");
  await page.evaluate(() => minna.run("layout", "free"));
  await rest();
  assert.equal(await page.locator(".bar .tools").count(), 0);
  await page.evaluate(() => minna.go("today"));
  await rest();
  assert.equal(await page.locator(".bar .tools").count(), 0);
  assert.equal(await page.locator("[data-leaf] header .tools").count(), 5);
});

test("the ring round what has the focus is whole inside a sheet", async () => {
  await page.keyboard.press("Tab");
  await page.locator("[data-leaf=rest] [data-note]").first().focus();
  assert.equal(await page.evaluate(() => parseFloat(getComputedStyle(document.activeElement).outlineOffset) < 0), true);
});

test("a coloured area at the top of a page of one sheet reaches the bar, and text keeps its margin", async () => {
  const gap = (what) => page.evaluate((what) => document.querySelector(what).getBoundingClientRect().top - document.querySelector(".bar").getBoundingClientRect().bottom, what);
  await page.evaluate(() => minna.go("part:italian"));
  await page.locator(".hero").waitFor();
  await rest();
  assert.ok(Math.abs(await gap(".hero")) < 1, String(await gap(".hero")));
  for (const id of ["part:news", "part:house"]) {
    await page.evaluate((id) => minna.go(id), id);
    await rest();
    assert.ok((await gap("[data-leaf] .body")) > 12, id);
  }
});

test("the ring of a note opened with the keyboard is round its name", async () => {
  await sheet("house").locator("[data-note]").first().focus();
  await page.keyboard.press("Enter");
  await page.locator("section.beside h1").waitFor();
  await rest();
  const ring = (what) => page.locator(`section.beside ${what}`).evaluate((e) => getComputedStyle(e).outlineStyle);
  assert.ok(await page.evaluate(() => document.activeElement.matches("section.beside .grip")));
  assert.deepEqual([await ring(".grip"), await ring("h1")], ["none", "solid"]);
  await page.keyboard.press("Tab");
  assert.equal(await ring("h1"), "none");
});

test("a page that is opened for the first time only ever gets clearer", async () => {
  for (const to of ["Italian", "Back to Lisbon"]) {
    await page.evaluate((to) => { window.link = [...document.querySelectorAll("aside button")].find((b) => b.innerText.trim() === to); }, to);
    const seen = await frames(() => window.link.click(), () => {
      const b = document.querySelector("main [data-leaf] .body");
      return b?.querySelector(".slot")?.innerText ? +getComputedStyle(b).opacity : 0;
    }, 1500);
    assert.equal(seen.at(-1), 1);
    assert.ok(seen.every((o, i) => !i || o >= seen[i - 1]), `${to}: ${seen.join()}`);
  }
});

test("when a note comes or goes all sheets are set anew in the same frame, without gaps", async () => {
  const look = () => [...document.querySelectorAll('[aria-label="The page"] > [data-leaf]')].map((e) => [e.offsetWidth, e.querySelector(".body").offsetWidth, e.getBoundingClientRect().left]).join(" ");
  for (const act of [() => minna.run("open", "The house/Boiler service"), () => minna.run("back")]) {
    const before = await page.evaluate(look);
    const all = [...new Set(await frames(act, look))].filter((f) => f !== before);
    assert.equal(all.length, 1, all.join(" | "));
    assert.ok(all[0].split(" ").every((s) => s.split(",")[0] === s.split(",")[1]), all[0]);
    await rest();
  }
});

test("a note beside the page never cuts a sheet", async () => {
  for (const [width, size] of [[1024, 1], [1280, 3], [900, 1]]) {
    await page.setViewportSize({ width, height: 768 });
    await page.evaluate((size) => minna.change("Size", (d) => void (d.look.size = size)), size);
    await page.evaluate(() => minna.run("open", "The house/Boiler service"));
    await rest();
    const cut = await page.evaluate(() => {
      const { left } = document.querySelector("section.beside").getBoundingClientRect();
      return [...document.querySelectorAll('[aria-label="The page"] > [data-leaf]')].map((e) => e.getBoundingClientRect()).filter((r) => r.left < left - 1 && r.right > left + 1).length;
    });
    const wide = await page.evaluate(() => document.querySelector("section.beside").offsetWidth === document.querySelector(".around").offsetWidth);
    assert.ok(wide || !cut, `${width}: ${cut}`);
    await page.evaluate(() => minna.run("back"));
    await rest();
  }
});

test("a count says how to come to what is not in view, and is right when a form has hidden something", async () => {
  await page.evaluate(() => minna.choose({ label: "x", notes: [minna.notes.of("italian").at(-1).id, ...minna.notes.of("house").slice(0, 2).map((n) => n.id)], from: "" }));
  await rest();
  await page.waitForTimeout(300);
  const more = (id) => sheet(id).evaluate((e) => {
    const b = e.querySelector(".fits .link");
    return b && b.getBoundingClientRect().bottom <= e.querySelector("header").getBoundingClientRect().bottom ? b.innerText : "";
  });
  assert.equal(await more("italian"), "Show it");
  assert.equal(await more("house"), "");
  await sheet("house").locator("[data-lit]").last().evaluate((e) => (e.hidden = true));
  await page.waitForTimeout(300);
  assert.equal(await more("house"), "1 more");
});

test("the headings follow the size of text", async () => {
  const high = () => page.evaluate(() => [...document.querySelectorAll("[data-leaf=news] header :is(h2, .tools span)")].map((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().height; }));
  const before = await high();
  await page.evaluate(() => minna.change("Size", (d) => void (d.look.size = 3)));
  await rest();
  const after = await high();
  assert.ok(before.length > 1 && after.every((h, i) => h / before[i] > 1.1), JSON.stringify([before, after]));
});

test("on a phone there is one row above a sheet, and its choices are in the menu above, apart from those of the page", async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await rest();
  assert.equal(await sheet("news").locator("header h2").count(), 0);
  assert.ok((await sheet("news").locator(".paper > .body").boundingBox()).y - (await sheet("news").boundingBox()).y < 20);
  const dots = page.getByRole("button", { name: "More for this page" });
  await dots.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("dialog", { name: "More for this page" });
  assert.deepEqual((await menu.getByRole("heading").allInnerTexts()).filter((t) => t !== "Colour"), ["News", "The whole page, Today"]);
  assert.ok(await menu.evaluate((e) => e.contains(document.activeElement)));
  await menu.getByRole("button", { name: "Show in another form" }).click();
  await menu.getByRole("button", { name: "Show as List" }).click();
  await rest();
  assert.equal(await page.evaluate(() => minna.openPage().root.kids[0].kids[0].tabs[0].form), "list");
  await page.getByRole("tab", { name: "Diary" }).click();
  await rest();
  await dots.click();
  await menu.getByRole("button", { name: "Take away Diary" }).click();
  await rest();
  assert.ok(!(await shape()).includes("diary"));
  // A plugin's bar has no such menu.
  await page.evaluate(() => void minna.add("piece", { id: "bar", mount: (el) => { el.textContent = "Mine"; } }));
  await sheet("news").locator("header h2").waitFor();
  assert.ok(await sheet("news").getByRole("button", { name: "More for News" }).isVisible());
});

test("lit rows that touch are one block", async () => {
  await page.evaluate(() => minna.choose({ label: "x", notes: minna.notes.of("house").slice(0, 2).map((n) => n.id), from: "" }));
  await rest();
  assert.deepEqual(await sheet("house").locator(".row[data-lit]").evaluateAll((all) => all.map((e) => getComputedStyle(e).borderRadius)), ["0px", "0px"]);
});


test("an open menu follows its button when the window shrinks", async () => {
  const opener = page.locator("button[aria-haspopup=dialog]").first();
  await opener.evaluate((el) => Object.assign(el.style, {
    position: "fixed", right: "24px", top: "100px", zIndex: "1000",
  }));
  await opener.click();
  const menu = page.getByRole("dialog");
  await menu.waitFor();
  await page.setViewportSize({ width: 900, height: 800 });
  await page.waitForFunction(() => {
    const button = document.querySelector("button[aria-haspopup=dialog]");
    const dialog = document.querySelector(".menu");
    if (!button || !dialog) return false;
    return Math.abs(button.getBoundingClientRect().right - dialog.getBoundingClientRect().right) < 3;
  });
  assert.ok(await menu.isVisible());
});
