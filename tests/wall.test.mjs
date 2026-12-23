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
  await sheet("news").waitFor();
  await layout("free");
  await tool("See all").waitFor();
  await rest();
});
afterEach(async () => {
  await context.close();
  assert.deepEqual(errors, []);
});

const layout = (id) => page.evaluate((id) => minna.changePage(`Making it ${id}`, (p) => void (p.layout = id)), id);
const sheet = (id) => page.locator(`[data-leaf="${id}"]`);
const grip = (id) => page.locator(`[data-drag="leaf:${id}"]`);
const tool = (name) => page.getByRole("toolbar", { name: "The wall" }).getByRole("button", { name });
const rest = () => page.waitForTimeout(450);
const free = () => page.evaluate(() => {
  const p = minna.openPage();
  return p.data?.free ?? { at: minna.app.remembered[`wall/${p.id}`].given, areas: [] };
});
const says = () => page.evaluate(() => minna.app.steps.map((s) => s.say));
const undo = async () => { await page.evaluate(() => minna.undo()); await rest(); };
const box = async (id) => { const { x, y, width: w, height: h } = await sheet(id).boundingBox(); return { x, y, w, h }; };
async function drag([x, y], [dx, dy], { hold, steps = 8 } = {}) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps });
  await page.waitForTimeout(60);
  await hold?.();
  await page.mouse.up();
  await rest();
}
const handle = async (id) => { const b = await grip(id).boundingBox(); return [b.x + b.width - 30, b.y + 20]; };
const zoom = async (at, by, times) => {
  await page.mouse.move(...at);
  await page.keyboard.down("Control");
  for (let i = 0; i < times; i++) await page.mouse.wheel(0, by);
  await page.keyboard.up("Control");
  await rest();
};

test("a sheet is moved by its heading, in line with others, and undone in one step", async () => {
  const italian = await box("italian");
  await drag(await handle("italian"), [4, 90], { hold: () => page.locator(".guide").first().waitFor({ state: "attached" }) });
  assert.equal(await page.locator(".guide").count(), 0);
  const now = await free();
  assert.equal(now.at.italian.x, now.at.house.x);
  assert.deepEqual((await says()).at(-1), "Moving Italian");
  await undo();
  assert.deepEqual(await box("italian"), italian);
});

test("Escape lets go without moving, and a click is no move", async () => {
  const [before, steps] = [await box("house"), await says()];
  const [x, y] = await handle("house");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 200, y + 90, { steps: 4 });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await page.mouse.click(x, y);
  await rest();
  assert.deepEqual([await box("house"), await says()], [before, steps]);
});

test("every edge can be pulled, and the text follows", async () => {
  const b = await box("house");
  await drag([b.x + 2, b.y + b.h / 2], [-70, 0]);
  const wider = await box("house");
  assert.ok(wider.w > b.w + 50 && Math.abs(wider.x + wider.w - b.x - b.w) <= 1);
  await drag([wider.x + wider.w - 5, wider.y + wider.h - 5], [-900, -900], {
    hold: async () => {
      await page.locator(".chip").waitFor();
      await page.keyboard.down("Alt"); // nothing is lined up
      await page.mouse.move(b.x - 300, b.y - 300);
      await page.waitForTimeout(60);
    },
  });
  await page.keyboard.up("Alt");
  const least = await free();
  assert.deepEqual([least.at.house.w, least.at.house.h], [180, 120]);
});

test("zooming goes towards the pointer, is remembered, and settles in the middle", async () => {
  const news = await box("news");
  const at = [news.x + 200, news.y + 90];
  const share = (b) => [(at[0] - b.x) / b.w, (at[1] - b.y) / b.h];
  await zoom(at, -100, 2);
  const near = await box("news");
  assert.ok(near.w > news.w * 1.3);
  share(near).forEach((s, i) => assert.ok(Math.abs(s - share(news)[i]) < 0.01));
  await zoom(at, 100, 7);
  const all = await Promise.all(["news", "diary", "italian", "house", "rest"].map(box));
  const stage = await page.getByRole("group", { name: "The wall" }).boundingBox();
  const [left, right] = [Math.min(...all.map((b) => b.x)) - stage.x, stage.x + stage.width - Math.max(...all.map((b) => b.x + b.w))];
  assert.ok(left > 200 && Math.abs(left - right) < 3, `${left} and ${right}`);
  const percent = await tool(/percent/).innerText();
  await page.reload();
  await tool("See all").waitFor();
  assert.equal(await tool(/percent/).innerText(), percent);
  assert.deepEqual(await box("news"), all[0]);
  await tool(/percent/).click();
  await rest();
  assert.equal(await tool(/percent/).innerText(), "100%");
});

test("the wall itself is pulled along, and rolls with the wheel outside what rolls itself", async () => {
  await zoom([700, 400], -100, 2);
  const before = await box("news");
  await page.mouse.move(before.x + 300, before.y + before.h + 10);
  await page.mouse.wheel(0, 120);
  await rest();
  assert.ok((await box("news")).y < before.y - 60);
  await drag([before.x + 300, before.y + before.h + 10 - 120], [0, 50]);
  assert.ok((await box("news")).y > before.y - 100, "pulled back");
  const now = await box("news");
  await page.mouse.move(now.x + 100, now.y + now.h - 40);
  await page.mouse.wheel(0, 60);
  await rest();
  assert.equal((await box("news")).y, now.y, "a list keeps the wheel");
});

test("a named place takes its own along, and nothing it lands on", async () => {
  await zoom([700, 400], 100, 3);
  const [house, rest_] = [await box("house"), await box("rest")];
  await tool("Name a place").click();
  await drag([house.x - 12, house.y - 4], [house.w + 20, rest_.y + rest_.h - house.y + 12]);
  await page.keyboard.type("At home");
  await page.keyboard.press("Enter");
  await rest();
  const tab = page.getByRole("button", { name: "At home", exact: true });
  let now = await free();
  assert.deepEqual(now.areas[0].has.sort(), ["house", "rest"]);
  const a = now.areas[0];
  for (const id of a.has) assert.ok(now.at[id].x - a.x >= 24 && a.x + a.w - now.at[id].x - now.at[id].w >= 24, "the frame shows");
  // Over News, which stays where it is, also the next time.
  const t = await tab.boundingBox();
  await drag([t.x + 20, t.y + 8], [-260, 0]);
  await drag([t.x - 240, t.y + 8], [260, 60]);
  const then = await free();
  assert.deepEqual(then.at.news, now.at.news);
  assert.ok(then.at.house.y > now.at.house.y + 60);
  // Out of it, and in again.
  await drag(await handle("rest"), [-500, 60], { hold: () => page.getByText("Leaves At home").waitFor() });
  assert.deepEqual((await free()).areas[0].has, ["house"]);
  await undo();
  assert.equal((await free()).areas[0].has.length, 2);
  // A click renames.
  await tab.click();
  await page.keyboard.type("Rooms");
  await page.keyboard.press("Enter");
  const rooms = page.getByRole("button", { name: "Rooms", exact: true });
  await rooms.hover();
  await page.getByRole("button", { name: "Take away the place Rooms" }).click();
  now = await free();
  assert.deepEqual([now.areas.length, Object.keys(now.at).length], [0, 5]);
});

test("a double click where nothing lies begins a note there, and an empty one is gone again", async () => {
  await zoom([700, 400], 100, 3);
  const { x, y } = await page.getByRole("group", { name: "The wall" }).boundingBox();
  await page.mouse.dblclick(x + 40, y + 60);
  await page.waitForFunction(() => document.activeElement.isContentEditable);
  await page.keyboard.type("A thought");
  await page.keyboard.press("Escape");
  await page.getByRole("region", { name: "A thought" }).or(page.locator("[data-leaf] b", { hasText: "A thought" })).first().waitFor();
  assert.equal(Object.keys((await free()).at).length, 6);
  await rest();
  await tool("See all").click();
  await rest();
  await page.mouse.dblclick(x + 20, y + 20);
  await page.waitForFunction(() => document.activeElement.isContentEditable);
  await page.keyboard.press("Escape");
  await rest();
  assert.equal(await page.locator("[data-leaf]").count(), 6);
});

test("a sheet too small to use is a handle, and a click comes closer", async () => {
  await zoom([700, 400], 100, 9);
  const small = await box("house");
  await drag([small.x + 10, small.y + small.h / 2], [60, 90]);
  assert.equal((await says()).at(-1), "Moving The house");
  const now = await box("house");
  await page.mouse.click(now.x + 10, now.y + now.h / 2);
  await rest();
  assert.equal(await tool(/percent/).innerText(), "100%");
});

test("tidying up leaves nothing on top of anything", async () => {
  await drag(await handle("italian"), [-300, 100]);
  await tool("Tidy up").click();
  await rest();
  const all = Object.values((await free()).at);
  all.forEach((a, i) => all.slice(i + 1).forEach((b) => assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y)));
  assert.equal((await says()).at(-1), "Tidying up the wall");
});

test("everything is where it was after Tidy and back, and after a reload", async () => {
  await drag(await handle("diary"), [90, 50]);
  const before = await box("diary");
  await layout("tidy");
  await rest();
  await layout("free");
  await rest();
  assert.deepEqual(await box("diary"), before);
  await page.reload();
  await tool("See all").waitFor();
  await rest();
  assert.deepEqual(await box("diary"), before);
});

test("something from elsewhere lands where it is let go of, or in a free spot in sight", async () => {
  await page.evaluate(() => minna.run("put", "note:The house/Boiler service"));
  await rest();
  const now = await free();
  const [id] = Object.keys(now.at).filter((id) => !["news", "diary", "italian", "house", "rest"].includes(id));
  const a = now.at[id];
  for (const [other, b] of Object.entries(now.at)) assert.ok(other === id || a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, other);
  const stage = await page.getByRole("group", { name: "The wall" }).boundingBox();
  const b = await box(id);
  assert.ok(b.x >= stage.x && b.y >= stage.y && b.x + b.w <= stage.x + stage.width, "brought into sight");
});

test("a note is pulled out of a sheet and lies where it was let go of", async () => {
  const r = await sheet("news").locator("[data-note]").first().boundingBox();
  await drag([r.x + 40, r.y + 10], [160, 200], { hold: () => page.getByText("anywhere on the wall").waitFor() });
  const { at } = await free();
  assert.equal(Object.keys(at).length, 6);
  const id = Object.keys(at).find((id) => !["news", "diary", "italian", "house", "rest"].includes(id));
  // The view was at the wall's corner. An edge may have caught a line.
  const stage = await page.getByRole("group", { name: "The wall" }).boundingBox();
  assert.ok(Math.abs(at[id].x - (r.x + 80 - stage.x)) < 8 && Math.abs(at[id].y - (r.y + 186 - stage.y)) < 8, JSON.stringify([r, stage, at[id]]));
});

test("the keyboard moves, sizes, zooms and names, and many presses are one step", async () => {
  await grip("house").focus();
  const before = (await free()).at.house;
  const steps = (await says()).length;
  await page.keyboard.down("Alt");
  await page.keyboard.down("Shift");
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowLeft");
  await page.keyboard.up("Shift");
  await page.keyboard.up("Alt");
  await page.keyboard.down("Control");
  await page.keyboard.down("Alt");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.up("Alt");
  await page.keyboard.up("Control");
  const now = (await free()).at.house;
  assert.deepEqual([now.x, now.y, now.w, now.h], [before.x - 80, before.y, before.w, before.h + 32]);
  assert.deepEqual((await says()).slice(steps), ["Moving The house", "Sizing The house"]);
  await page.keyboard.press("-");
  await rest();
  assert.equal(await tool(/percent/).innerText(), "80%");
  await tool("Name a place").focus();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Home");
  await page.keyboard.press("Enter");
  const { areas } = await free();
  assert.deepEqual([areas[0].name, areas[0].has.includes("house")], ["Home", true]);
  await page.waitForTimeout(60);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "Home");
  await page.keyboard.press("Delete");
  assert.equal((await free()).areas.length, 0);
});

test("a note opens beside the wall, and closing it leaves the wall as it was", async () => {
  const before = await box("news");
  await page.evaluate(() => minna.remember("open", { page: minna.app.page, beside: { t: "leaf", id: "beside", on: 0, tabs: [{ id: "one", form: "note", note: "The house/Boiler service" }] } }));
  await rest();
  assert.deepEqual(await box("news"), before);
  await page.keyboard.press("Escape");
  await rest();
  assert.deepEqual(await box("news"), before);
});

test("a heading pulled off the wall can be let go of on another page", async () => {
  const to = await page.getByRole("button", { name: "Back to Lisbon", exact: true }).boundingBox();
  const [x, y] = await handle("rest");
  await drag([x, y], [to.x + 60 - x, to.y + 10 - y], { steps: 14 });
  const pages = await page.evaluate(() => minna.app.arrangement.pages.map((p) => [p.name, JSON.stringify(p.root)]));
  const has = (page) => pages.find(([name]) => name === page)[1].includes('"part":"rest"');
  assert.deepEqual([has("Today"), has("Back to Lisbon")], [false, true]);
  assert.equal(await page.locator(".guide, .active").count(), 0);
});

test("on a phone the sheets come one at a time", async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("tab", { name: "Italian" }).waitFor();
  assert.equal(await tool("See all").count(), 0);
});
