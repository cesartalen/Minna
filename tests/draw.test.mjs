// Drawing by hand, in files that end with ".ink".
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors;
async function start(options) {
  await context?.close();
  context = await app.context(options);
  page = await context.newPage();
  page.setDefaultTimeout(10_000);
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(app.url, { timeout: 30_000 });
  await page.waitForFunction(() => window.minna?.notes.all.length && document.querySelector("[data-leaf]"));
  await page.evaluate(() => minna.allow("draw", "1"));
}
beforeEach(() => start());
afterEach(async () => {
  assert.deepEqual(errors, []);
  await context.close();
  context = undefined;
});
const FILE = "The house/Plan.ink";
const run = (command, arg) => page.evaluate(([command, arg]) => minna.run(command, arg), [command, arg]);
/** `waitForFunction` does not wait for what an async function answers. */
const until = async (what, arg) => {
  for (let i = 0; i < 50; i++) {
    if (await page.evaluate(what, arg)) return;
    await page.waitForTimeout(100);
  }
  assert.fail(`never: ${what}`);
};
const text = () => page.evaluate(async (id) => new TextDecoder().decode(await minna.core.readOther(id)).replace(/^.*\n/, ""), FILE);
const things = async () => JSON.parse(await text()).things;
/** As another program does it. */
const agent = (all, id = FILE) => page.evaluate(([id, all]) => minna.core.writeOther(id, "outside", new TextEncoder().encode(typeof all === "string" ? all : JSON.stringify(all))), [id, all]);
const becomes = async (what, want) => {
  let now;
  for (let i = 0; i < 50; i++) {
    now = what(await things());
    if (JSON.stringify(now) === JSON.stringify(want)) return;
    await page.waitForTimeout(100);
  }
  assert.deepEqual(now, want);
};
const stage = () => page.locator(".draw-stage");
const PLAN = { drawing: 1, by: "an agent", things: [
  { id: "stove", type: "box", x: 0, y: 0, w: 160, h: 80, text: "Stove", color: "red", fill: true, own: { kept: 1 } },
  { id: "sink", type: "oval", x: 300, y: 0, w: 160, h: 80, text: "Sink" },
  { id: "way", type: "arrow", from: "stove", to: "sink", text: "3 m" },
  { id: "odd", type: "star" },
  { id: "k", type: "pen", color: "blue", points: [[0, 200, 0.2], [80, 230, 0.9], [160, 200, 0.3]] },
] };
/** The page knows of the file, which comes a moment after the change. */
const known = async () => {
  for (let i = 0; i < 50; i++) {
    await run("open", FILE);
    if (await page.locator(".draw").count()) return;
    await page.waitForTimeout(100);
  }
};
async function draw(all = PLAN) {
  await agent(all);
  await known();
  await run("open", FILE);
  await page.waitForFunction(() => document.querySelector(".draw-stage")?.ariaLabel);
  await page.waitForTimeout(400); // it glides in
}
const tool = (name) => page.getByRole("button", { name, exact: true }).click();
/** Where a thing is on the screen: everything lies in the middle when it is opened, and is not made larger. */
let middle;
async function look(cx, cy) {
  const r = await stage().boundingBox();
  const scale = Math.min(1, (r.width - 60) / cx / 2, (r.height - 60) / cy / 2);
  middle = (x, y) => [r.x + r.width / 2 + (x - cx) * scale, r.y + r.height / 2 + (y - cy) * scale];
}
async function pull(from, to, steps = 8) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps });
  await page.mouse.up();
}
const ink = () => page.evaluate(() => { const c = document.querySelector(".draw-stage canvas"); const { data } = c.getContext("2d").getImageData(0, 0, c.width, c.height); let n = 0; for (let i = 3; i < data.length; i += 4) n += data[i] > 0; return n; });

test("drawn by the mouse, each thing one step, and what is not understood stays", async () => {
  await draw();
  await look(230, 115);
  assert.ok((await ink()) > 3000);
  assert.match(await stage().getAttribute("aria-label"), /Stove, Sink, Stove to Sink: 3 m, 1 line by hand/);
  await tool("Draw");
  await tool("Green");
  await pull(middle(200, 150), middle(320, 200));
  await becomes((all) => all.length, 6);
  const all = await things();
  assert.equal(all[5].type, "pen");
  assert.equal(all[5].color, "green");
  const [a, b] = [all[5].points[0], all[5].points.at(-1)];
  assert.ok(Math.hypot(a[0] - 200, a[1] - 150) < 2 && Math.hypot(b[0] - 320, b[1] - 200) < 2, JSON.stringify(all[5].points));
  assert.deepEqual(all.slice(0, 5), PLAN.things);
  assert.equal(JSON.parse(await text()).by, "an agent");
  // A box, with words at once.
  await tool("Box");
  await pull(middle(0, 120), middle(100, 170));
  await becomes((all) => all.length, 7);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Door");
  await page.keyboard.press("Control+Enter");
  await becomes((all) => all[6].text, "Door");
  // An arrow that is pulled from one thing to another is joined to them, and follows.
  await tool("Arrow");
  await pull(middle(50, 145), middle(80, 40));
  await becomes((all) => [all[7]?.type, all[7]?.from === all[6].id, all[7]?.to], ["arrow", true, "stove"]);
  await tool("Pick and move");
  await page.keyboard.press("Escape");
  await pull(middle(80, 20), middle(60, -20));
  await becomes((all) => [all[0].x, all[0].y, all[0].own], [-20, -40, { kept: 1 }]);
  assert.equal((await things())[7].to, "stove");
  // Larger, by a corner, and in proportion.
  const { x, y, w, h } = (await things())[0];
  await page.keyboard.down("Shift");
  await pull(middle(x + w + 6, y + h + 6), middle(x + w + 6 + 80, y + h + 6));
  await page.keyboard.up("Shift");
  await becomes((all) => [all[0].x, all[0].y, Math.round(all[0].w), Math.round(all[0].h)], [x, y, 240, 120]);
  // Rubbed out.
  await tool("Rub out");
  await pull(middle(80, 260), middle(80, 200));
  await becomes((all) => all.some((t) => t.id === "k"), false);
  for (let i = 0; i < 7; i++) await run("undo"), await page.waitForTimeout(150);
  await becomes((all) => all, PLAN.things);
});

test("by the keyboard alone, with every step told", async () => {
  await draw();
  const said = (words) => page.locator(".draw-said", { hasText: words }).waitFor({ state: "attached" });
  await stage().focus();
  await page.keyboard.press("PageDown");
  await said("Box “Stove”, 1 of 4");
  await page.keyboard.down("ArrowRight");
  await page.keyboard.down("ArrowRight");
  await page.keyboard.up("ArrowRight");
  await becomes((all) => all[0].x, 20);
  await page.keyboard.press("Shift+ArrowUp");
  await becomes((all) => all[0].y, -1);
  await page.keyboard.press("Alt+ArrowDown");
  await becomes((all) => [all[0].w, all[0].h], [160, 90]);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Oven");
  await page.keyboard.press("Escape");
  await becomes((all) => all[0].text, "Oven");
  // Two are picked and joined.
  await page.keyboard.press("PageDown");
  await page.keyboard.press("Shift+PageDown");
  await page.keyboard.press("Escape");
  await page.keyboard.press("b");
  await page.keyboard.press("Enter");
  await said("Box added");
  await becomes((all) => all.length, 6);
  await page.keyboard.press("Shift+PageDown");
  await page.keyboard.press("a");
  await page.keyboard.press("Enter");
  await said("Arrow added");
  await becomes((all) => [all[6]?.type, all[6]?.from === all[5].id, all[6]?.to], ["arrow", true, "stove"]);
  await page.keyboard.press("Control+a");
  await said("6 things picked");
  await page.keyboard.press("Control+d");
  await said("6 copies made");
  await becomes((all) => all.length, 13);
  await page.keyboard.press("Delete");
  await said("6 things removed");
  await becomes((all) => all.length, 7);
  await page.keyboard.press("Control+z");
  await becomes((all) => all.length, 13);
});

test("a pen with pressure, a finger that only moves the paper then, and two that make it larger", async () => {
  await draw({ drawing: 1, things: [] });
  const cdp = await context.newCDPSession(page);
  const r = await stage().boundingBox();
  const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
  const mouse = (type, dx, dy, force) => cdp.send("Input.dispatchMouseEvent", { type, x: x + dx, y: y + dy, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, pointerType: "pen", force });
  await tool("Draw");
  await mouse("mousePressed", 0, 0, 0.1);
  for (let i = 1; i <= 10; i++) await mouse("mouseMoved", i * 10, i % 2 ? 6 : 0, i / 10);
  await mouse("mouseReleased", 100, 0, 0);
  await becomes((all) => all.length, 1);
  const [{ points }] = await things();
  assert.ok(points[0][2] < 0.2 && points.at(-1)[2] > 0.8, JSON.stringify(points));
  const touch = (type, ...at) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at.map(([dx, dy], id) => ({ x: x + dx, y: y + dy, id })) });
  const before = await ink();
  await touch("touchStart", [0, 60]);
  await touch("touchMove", [0, 100]);
  await touch("touchEnd");
  await page.waitForTimeout(300);
  assert.equal((await things()).length, 1);
  await touch("touchStart", [-40, 0], [40, 0]);
  for (let i = 1; i <= 8; i++) await touch("touchMove", [-40 - i * 5, 0], [40 + i * 5, 0]);
  await touch("touchEnd");
  await page.waitForTimeout(300);
  assert.ok((await ink()) > before * 1.4, "it is larger");
  assert.equal((await things()).length, 1);
});

test("an agent and a person draw at once, and what is not finished is not lost", async () => {
  await draw();
  await look(230, 115);
  // The agent adds something while a line is drawn.
  await tool("Draw");
  await page.mouse.move(...middle(200, 150));
  await page.mouse.down();
  await page.mouse.move(...middle(260, 180), { steps: 4 });
  await agent({ ...PLAN, things: [...PLAN.things, { id: "new", type: "text", x: 0, y: 120, text: "Mine" }] });
  await page.waitForTimeout(400);
  await page.mouse.move(...middle(300, 150), { steps: 4 });
  await page.mouse.up();
  await becomes((all) => [all.length, all[5]?.id, all[6]?.type], [7, "new", "pen"]);
  // A line and words that are begun when another page is opened.
  await page.mouse.move(...middle(200, 160));
  await page.mouse.down();
  await page.mouse.move(...middle(260, 190), { steps: 4 });
  await page.evaluate(() => minna.run("back"));
  await becomes((all) => all.length, 8);
  await page.mouse.up();
  await run("open", FILE);
  await stage().waitFor();
  await page.waitForTimeout(400);
  await tool("Text");
  await page.mouse.click(...middle(100, 60));
  await page.keyboard.type("Half a w");
  await page.evaluate(() => minna.go("form:list"));
  await becomes((all) => all.at(-1).text, "Half a w");
  // It cannot be saved at all: what was drawn is in a file of its own.
  await run("open", FILE);
  await stage().waitFor();
  await page.waitForTimeout(400);
  const had = await text();
  await page.evaluate((id) => { const { writeOther } = minna.core; minna.core.writeOther = (to, ...more) => (to === id && more[0] !== "outside" ? Promise.reject(new Error("busy")) : writeOther(to, ...more)); window.back = () => (minna.core.writeOther = writeOther); }, FILE);
  await tool("Draw");
  await pull(middle(200, 100), middle(260, 100));
  await page.getByText("The drawing is not saved yet").waitFor();
  await run("back");
  await until(async () => (await minna.core.others()).some((f) => /Plan kept .*\.ink$/.test(f.id)));
  assert.equal(await text(), had);
  const kept = await page.evaluate(async () => new TextDecoder().decode(await minna.core.readOther((await minna.core.others()).find((f) => / kept /.test(f.id)).id)).replace(/^.*\n/, ""));
  assert.equal(JSON.parse(kept).things.length, JSON.parse(had).things.length + 1);
  await page.evaluate(() => void window.back());
  // The file is broken: it is said, and left alone.
  await run("open", FILE);
  await stage().waitFor();
  await agent("{ nonsense");
  await page.getByRole("alert").filter({ hasText: "cannot be read" }).waitFor();
  await pull(middle(0, 0), middle(50, 50));
  await page.waitForTimeout(300);
  assert.equal(await text(), "{ nonsense");
  await agent(PLAN);
  await page.locator(".draw-bad").waitFor({ state: "hidden" });
});

test("a drawing in a note is shown, follows the file, and is made from the line where one writes", async () => {
  await agent(PLAN);
  await known();
  const id = await page.evaluate(async () => (await minna.core.create("The house", "---\ndate: 2026-12-01\n---\n# Kitchen\n\nBefore.\n\n![[Plan.ink]]\n\nAfter.\n")).id);
  await page.waitForFunction((id) => minna.notes.get(id), id);
  await run("open", id);
  const picture = page.locator(".draw-in canvas");
  await picture.waitFor();
  assert.match(await picture.getAttribute("aria-label"), /^Drawing: Stove, Sink/);
  await agent({ drawing: 1, things: [{ id: "a", type: "text", x: 0, y: 0, text: "Another" }] });
  await page.waitForFunction(() => /Another/.test(document.querySelector(".draw-in canvas").ariaLabel));
  await picture.hover();
  await page.getByRole("button", { name: "Change the drawing" }).click();
  await stage().waitFor();
  await run("edit", id);
  await page.waitForFunction(() => document.activeElement?.closest(".ed[contenteditable=true]"));
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await run("draw-here");
  await stage().waitFor();
  const name = await page.evaluate(() => minna.core.others().then((all) => all.find((f) => f.id.startsWith("Drawing 2"))?.id));
  assert.ok(name);
  await until(async ([id, name]) => (await minna.core.read([id]))[0].text.endsWith(`After.\n\n![[${name}]]\n`), [id, name]);
});

test("2,000 lines are drawn, moved and saved without a wait", async () => {
  const many = Array.from({ length: 2000 }, (_, i) => ({ id: `s${i}`, type: "pen", color: ["ink", "blue", "red"][i % 3], points: Array.from({ length: 40 }, (_, k) => [(i % 50) * 30 + k * 0.6, Math.floor(i / 50) * 30 + Math.round(Math.sin(k / 3 + i) * 80) / 10, Math.round((0.4 + Math.sin(k / 9) * 0.3) * 100) / 100]) }));
  const from = Date.now();
  await draw({ drawing: 1, things: many });
  const opened = Date.now() - from;
  const slow = () => page.evaluate(() => new Promise((done) => {
    const el = document.querySelector(".draw-stage");
    const r = el.getBoundingClientRect();
    const times = [];
    let n = 0;
    const at = (type, i) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, pointerType: "mouse", button: type === "pointermove" ? -1 : 0, buttons: 1, clientX: r.x + 200 + i * 4, clientY: r.y + 200 + i * 2 }));
    el.setPointerCapture = () => {};
    at("pointerdown", 0);
    let last = performance.now();
    const next = () => { const now = performance.now(); times.push(now - last); last = now; if (++n > 60) { at("pointerup", n); requestAnimationFrame(() => requestAnimationFrame(() => done({ middle: times.sort((a, b) => a - b)[30], worst: times.at(-1), end: performance.now() - last }))); } else { at("pointermove", n); requestAnimationFrame(next); } };
    requestAnimationFrame(next);
  }));
  await tool("Draw");
  const line = await slow();
  await becomes((all) => all.length, 2001);
  await tool("Move the paper");
  const paper = await slow();
  await tool("Pick and move");
  await stage().press("0");
  await stage().press("Control+a");
  const all = await slow();
  await becomes((x) => x.slice(0, 2).every((t, i) => t.points[0][0] !== many[i].points[0][0]), true);
  if (process.env.SHOTS) console.log("opened", opened, "ms; line", line, "paper", paper, "all of it", all);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/draw-many.png` });
  for (const one of [line, paper, all]) assert.ok(one.middle < 40, JSON.stringify([line, paper, all]));
});

test("how it looks", { skip: !process.env.SHOTS }, async () => {
  for (const [name, width, height] of [["desk", 1280, 800], ["phone", 390, 800]])
    for (const colorScheme of ["light", "dark"]) {
      await start({ viewport: { width, height }, colorScheme });
      await draw({ ...PLAN, things: [...PLAN.things, { id: "t", type: "text", x: 0, y: 260, text: "Measured\nin May", color: "gray" }, { id: "g", type: "box", x: 300, y: 160, w: 160, h: 100, color: "green", text: "A longer text that needs some lines of its own" }] });
      await stage().focus();
      await page.keyboard.press("PageDown");
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${process.env.SHOTS}/draw-${name}-${colorScheme}.png` });
      const id = await page.evaluate(async () => (await minna.core.create("The house", "---\ndate: 2026-12-01\n---\n# Kitchen\n\nBefore.\n\n![[Plan.ink]]\n\nAfter.\n")).id);
      await page.waitForFunction((id) => minna.notes.get(id), id);
      await run("open", id);
      await page.locator(".draw-in canvas").waitFor();
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${process.env.SHOTS}/draw-${name}-${colorScheme}-note.png` });
    }
});
