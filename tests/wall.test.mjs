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
/** Until the sheets stand still, however slow the computer is. */
const rest = async () => {
  await page.waitForTimeout(450);
  const where = () => page.evaluate(() => JSON.stringify([...document.querySelectorAll("[data-leaf]")].map((e) => e.getBoundingClientRect())));
  for (let last, now = await where(), i = 0; last !== now && i < 50; i++) {
    await page.waitForTimeout(50);
    [last, now] = [now, await where()];
  }
};
const free = () => page.evaluate(() => minna.openPage().data.free);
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

const stage = () => page.getByRole("group", { name: "The wall" });
/** The wall with these on it, looked at from its corner. */
const set = async (at, areas = []) => {
  await page.evaluate(([at, areas]) => minna.changePage("Set", (p) => {
    const kids = Object.keys(at).map((id) => ({ t: "leaf", id, on: 0, tabs: [{ id: `${id} sheet`, part: id }] }));
    p.root = kids.length > 1 ? { t: "row", size: kids.map(() => 1 / kids.length), kids } : (kids[0] ?? null);
    p.data = { free: { at: Object.fromEntries(Object.entries(at).map(([id, [x, y, w, h]], i) => [id, { x, y, w, h, z: i + 1 }])), areas } };
  }), [at, areas]);
  await rest();
};
const place = (id, name, x, y, w, h, has = []) => ({ id, name, x, y, w, h, has });

test("what is taken hold of near the window's edge stays put, and the wall rolls first at the very edge", async () => {
  const s = await stage().boundingBox();
  await set({ news: [0, 0, 500, 400], italian: [560, 0, 420, 300], house: [0, 900, 400, 300], rest: [1400, 0, 300, 300] });
  const where = () => page.evaluate(() => new DOMMatrix(document.querySelector(".layer").style.transform).e);
  const [x, y] = await handle("italian");
  const before = await where();
  const near = s.x + s.width - 14;
  await drag([x, y], [near - x, 0], { hold: async () => { await page.waitForTimeout(500); assert.equal(await where(), before); } });
  // Taken hold of at the edge itself, it does not go there either.
  const now = await box("italian");
  assert.ok(now.x > 700);
  const grips = [s.x + s.width - 3, now.y + 20];
  await drag(grips, [0, 12], { hold: async () => { await page.waitForTimeout(400); assert.equal(await where(), before); } });
  // Pulled there, it rolls, and not away at once.
  const again = await handle("news");
  await drag(again, [s.x + s.width - 2 - again[0], 0], { hold: async () => {
    await page.waitForTimeout(150);
    const slow = before - (await where());
    assert.ok(slow >= 0 && slow < 60, `${slow}`);
    await page.waitForTimeout(900);
    assert.ok(before - (await where()) > slow + 60);
  } });
});

test("what is written on the wall is there after a reload, and becomes that very note", async () => {
  await set({ news: [0, 0, 300, 240] });
  const s = await stage().boundingBox();
  await page.mouse.dblclick(s.x + 560, s.y + 420);
  await page.waitForFunction(() => document.activeElement.isContentEditable);
  await page.keyboard.type("Not saved yet");
  await page.reload();
  const here = page.locator(".here [contenteditable]");
  await here.waitFor();
  assert.match(await here.innerText(), /Not saved yet/);
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true, "nothing takes the focus");
  await here.click();
  await page.keyboard.press("End");
  await page.keyboard.type(", and more");
  await page.waitForTimeout(1500); // now it is saved
  await page.reload();
  await page.locator("[data-leaf]").nth(1).waitFor();
  await page.waitForFunction(() => minna.notes.all.some((n) => n.title.startsWith("Not saved yet")));
  const same = () => page.evaluate(() => minna.notes.all.filter((n) => n.title.startsWith("Not saved")).length);
  assert.equal(await same(), 1);
  await page.locator("[data-leaf]", { hasText: "Not saved yet, and more" }).waitFor();
  assert.equal(Object.keys((await free()).at).length, 2);
});

test("keys in a text field on the wall never touch the tidy page behind it", async () => {
  await page.evaluate(() => minna.run("put", "form:quiz"));
  await rest();
  const guess = page.getByRole("textbox", { name: "Your guess" });
  await guess.click();
  const tree = () => page.evaluate(() => JSON.stringify(minna.openPage().root));
  const before = await tree();
  for (const keys of ["Control+Alt+ArrowRight", "Alt+Shift+ArrowLeft"]) await page.keyboard.press(keys);
  await page.evaluate(() => { for (const way of ["left", "right", "top", "bottom"]) { minna.run(`move-${way}`); minna.run(`size-${way}`); } minna.run("even"); });
  assert.equal(await tree(), before);
});

test("a place is named by its tab, and Escape leaves both the naming and the making of one", async () => {
  await set({ news: [80, 120, 400, 300] }, [place("a", "Plans", 40, 80, 900, 480, ["news"])]);
  const s = await stage().boundingBox();
  await page.mouse.click(s.x + 700, s.y + 300); // in the place, where nothing lies
  await rest();
  const naming = page.getByRole("textbox", { name: "Name of this place" });
  assert.equal(await naming.count(), 0);
  await tool("Name a place").click();
  assert.equal(await tool("Name a place").getAttribute("aria-pressed"), "true");
  await page.keyboard.press("Escape");
  assert.equal(await tool("Name a place").getAttribute("aria-pressed"), "false");
  await page.getByRole("button", { name: "Plans", exact: true }).click();
  await naming.waitFor();
  await page.keyboard.press("Escape");
  await rest();
  assert.equal((await free()).areas[0].name, "Plans");
});

test("a new place is brought into sight with its name", async () => {
  await zoom([700, 400], -100, 5);
  await grip("house").focus();
  await rest();
  await tool("Name a place").focus();
  await page.keyboard.press("Enter");
  await rest();
  const [t, s] = [await page.locator(".tab").boundingBox(), await stage().boundingBox()];
  assert.ok(t.x >= s.x && t.y >= s.y && t.x + t.width <= s.x + s.width && t.y + t.height <= s.y + s.height);
});

test("a note begun in a small place belongs to it, and Enter begins one without the mouse", async () => {
  await set({ news: [0, 0, 300, 240] }, [place("a", "Small", 500, 100, 220, 160)]);
  const s = await stage().boundingBox();
  const b = await page.locator(".area").boundingBox();
  await page.mouse.dblclick(b.x + b.width - 40, b.y + b.height - 40);
  await page.waitForFunction(() => document.activeElement.isContentEditable);
  await page.keyboard.type("In the small one");
  await page.keyboard.press("Escape");
  await rest();
  assert.equal((await free()).areas[0].has.length, 1);
  await stage().focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.activeElement.isContentEditable);
  await page.keyboard.type("Without a mouse");
  await rest();
  const at = Object.values((await free()).at);
  const c = await page.locator("[data-leaf] .here").boundingBox();
  assert.ok(at.length === 3 && c.x >= s.x && c.x + c.width <= s.x + s.width);
});

test("a key in the middle of a pull ends it, and nothing has moved", async () => {
  await drag(await handle("diary"), [40, 30]);
  const before = await free();
  const [x, y] = await handle("house");
  for (const key of ["Control+z", "Delete"]) {
    await drag([x, y], [-150, 60], { hold: async () => { await page.keyboard.press(key); await page.mouse.move(x - 200, y + 90); } });
    assert.deepEqual(await free(), before);
  }
  await undo();
  assert.notDeepEqual((await free()).at.diary, before.at.diary);
});

test("a sheet pulled over the column and back is held where it was", async () => {
  const [x, y] = await handle("italian");
  const b = await box("italian");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 100, y + 100, { steps: 4 });
  await page.mouse.move(60, y + 100, { steps: 8 });
  await page.waitForTimeout(80);
  await page.keyboard.down("Alt");
  await page.mouse.move(x - 60, y + 130, { steps: 8 });
  await page.waitForTimeout(80);
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await rest();
  const now = await box("italian");
  assert.ok(Math.abs(now.x - (b.x - 60)) <= 9 && Math.abs(now.y - (b.y + 130)) <= 9, JSON.stringify([b, now])); // an edge may hold on to it
});

test("from afar the wall reads as names, and a heading that only waits stays a heading", async () => {
  const at = Object.fromEntries(["news", "italian", "diary", "house", "rest"].map((id, i) => [id, [i * 1300, (i % 2) * 1100, 400, 320]]));
  await set(at);
  await tool("See all").click();
  await rest();
  const names = page.locator(".whole");
  assert.equal(await names.count(), 5);
  assert.equal(await page.locator(".whole b").count(), 5);
  await set({ news: [0, 0, 500, 400], italian: [560, 0, 420, 300], house: [0, 440, 400, 200] });
  await tool(/percent/).click();
  await rest();
  await page.evaluate(() => minna.choose({ label: "One", notes: minna.notes.of("news").slice(0, 1).map((n) => n.id), only: true }));
  await rest();
  assert.equal(await names.count(), 0);
  assert.ok((await box("house")).h < 60);
});

test("two fingers come closer, and one that comes to a held sheet changes nothing", async () => {
  const cdp = await context.newCDPSession(page);
  await set({ news: [300, 300, 400, 300] });
  const s = await stage().boundingBox();
  const touch = (type, ...at) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at.map(([x, y], id) => ({ x: s.x + x, y: s.y + y, id })) });
  await touch("touchStart", [60, 60]);
  await touch("touchStart", [60, 60], [160, 60]);
  for (let i = 1; i <= 5; i++) await touch("touchMove", [60 - i * 6, 60], [160 + i * 14, 60]);
  await touch("touchEnd");
  await rest();
  assert.equal(await tool(/percent/).innerText(), "200%");
});

test("remembered places to look from go with their pages", async () => {
  await zoom([700, 400], -100, 1);
  await page.evaluate(() => { minna.remember("wall", { ...minna.app.remembered.wall, gone: { x: 0, y: 0, zoom: 1 } }); });
  await zoom([700, 400], -100, 1);
  assert.deepEqual(await page.evaluate(() => Object.keys(minna.app.remembered.wall)), ["today"]);
});

/** As many notes, five in a row. */
const many = async (n, w = 400, h = 320) => {
  await page.evaluate(([n, w, h]) => minna.changePage("Many", (p) => {
    const notes = minna.notes.all;
    const kids = Array.from({ length: n }, (_, i) => ({ t: "leaf", id: `m${i}`, on: 0, tabs: [{ id: `t${i}`, form: "note", note: notes[i % notes.length].id }] }));
    p.root = { t: "row", size: kids.map(() => 1 / n), kids };
    p.data = { free: { at: Object.fromEntries(kids.map((k, i) => [k.id, { x: (i % 5) * (w + 16), y: Math.floor(i / 5) * (h + 16), w: w - (i % 3) * 60, h: h - (i % 4) * 40, z: i + 1 }])), areas: [] } };
  }), [n, w, h]);
  await rest();
};

test("from afar no name is cut through a line, and at 45 percent there is more than names", async () => {
  await many(45);
  await tool("See all").click();
  await page.waitForTimeout(700);
  const lines = await page.locator(".whole").evaluateAll((all) => all.map((e) => {
    const [box, range] = [e.getBoundingClientRect(), document.createRange()];
    range.selectNodeContents(e);
    // Lines that begin in the sheet must end in it, and what is hidden below them must be hidden whole.
    const clip = Math.min(box.bottom, ...[...e.querySelectorAll("b")].map((b) => b.getBoundingClientRect().bottom));
    const tall = parseFloat(getComputedStyle(e).fontSize);
    return [e.innerText, [...range.getClientRects()].filter((r) => r.width && r.height > 2 && r.top + tall * 0.25 < clip && r.bottom - tall * 0.25 > clip + 1).length];
  }));
  assert.equal(lines.length, 45);
  assert.deepEqual(lines.filter(([, cut]) => cut), []);
  await many(20);
  await page.evaluate(() => { const p = minna.app.remembered.wall.today; minna.remember("wall", { today: { ...p, zoom: 0.45 } }); });
  await page.reload();
  await tool("See all").waitFor();
  await rest();
  const seen = await page.evaluate(() => [...document.querySelectorAll("[data-leaf]")].filter((e) => { const r = e.getBoundingClientRect(); return r.width >= 170 && r.height >= 130 && e.querySelector(".whole"); }).length);
  assert.equal(seen, 0);
});

test("a place made with the keyboard is in sight, whole, however large the sheet in it is", async () => {
  for (const [w, h] of [[1180, 300], [500, 1000]]) {
    await set({ news: [0, 0, w, h], house: [0, h + 40, 400, 300], rest: [w + 40, 0, 400, 300] });
    await grip("news").focus();
    await rest();
    await tool("Name a place").focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(900);
    const [a, s] = [await page.locator(".area").boundingBox(), await stage().boundingBox()];
    assert.ok(a.x >= s.x && a.x + a.width <= s.x + s.width && a.y > s.y && a.y + a.height <= s.y + s.height, JSON.stringify([a, s]));
    await page.keyboard.press("Escape");
  }
  await many(20);
  await tool("See all").click();
  await rest();
  await tool(/percent/).click();
  await rest();
  await grip("m17").focus();
  await rest();
  await tool("Name a place").focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(900);
  const [t, s] = [await page.locator(".tab").boundingBox(), await stage().boundingBox()];
  assert.ok(t.x >= s.x && t.y >= s.y && t.y + t.height <= s.y + s.height, JSON.stringify([t, s]));
  const b = await box("m17");
  assert.ok(b.y >= s.y && b.y + b.h <= s.y + s.height && b.x >= s.x && b.x + b.w <= s.x + s.width, JSON.stringify([b, s]));
});

test("a note on the wall keeps its place when a command goes to another page, and Minna is closed there", async () => {
  await set({ news: [0, 0, 300, 240] });
  const s = await stage().boundingBox();
  for (const wait of [0, 1500]) {
    await page.evaluate(() => minna.go("today"));
    await tool("See all").waitFor();
    await page.mouse.dblclick(s.x + 560, s.y + 420 - wait / 5);
    await page.waitForFunction(() => document.activeElement.isContentEditable);
    await page.keyboard.type(`Far away ${wait}`);
    await page.evaluate(() => minna.go("lisbon"));
    await page.waitForTimeout(wait);
    await page.reload();
    await page.locator("[data-leaf]").first().waitFor();
    await page.waitForTimeout(400);
    await page.reload();
    await page.locator("[data-leaf]").first().waitFor();
    await page.evaluate(() => minna.go("today"));
    await page.locator("[data-leaf]", { hasText: `Far away ${wait}` }).waitFor();
  }
  assert.equal(await page.evaluate(() => minna.notes.all.filter((n) => n.title.startsWith("Far away")).length), 2);
});

test("a place that grows for a note makes room for itself, and from afar its whole name covers only its own", async () => {
  await set({ news: [0, 0, 300, 240], house: [780, 100, 300, 240] }, [place("a", "At home", 500, 100, 220, 160)]);
  const b = await page.locator(".area").boundingBox();
  await page.mouse.dblclick(b.x + 60, b.y + 60);
  await page.waitForFunction(() => document.activeElement.isContentEditable);
  await page.keyboard.type("Grows");
  await page.keyboard.press("Escape");
  await rest();
  const { at, areas: [a] } = await free();
  assert.ok(a.x + a.w <= at.house.x, JSON.stringify([a, at.house]));
  for (const id of ["news", "house"]) assert.ok(!a.has.includes(id));
  await set({ news: [0, 0, 592, 276], house: [24, 360, 540, 300], rest: [4000, 3000, 400, 300] }, [place("a", "At home", 0, 336, 592, 348, ["house"])]);
  await zoom([700, 400], 200, 12);
  assert.equal(await tool(/percent/).innerText(), "15%");
  const [t, f] = [await page.locator(".tab").boundingBox(), await page.locator(".area").boundingBox()];
  assert.ok(t.x + t.width <= f.x + f.width + 1);
  for (const id of ["news", "house"]) {
    const b = await box(id);
    assert.ok(b.y >= t.y + t.height - 0.6 || b.y + b.h <= t.y + 0.6, `the sign covers nothing of ${id}: ${JSON.stringify([t, b])}`);
  }
  assert.ok(await page.locator(".tab .name").evaluate((e) => e.scrollWidth <= e.clientWidth), "all of the name");
});

test("the wall shows its headings at once, then what is in sight, and the rest after that", async () => {
  await many(40);
  await page.evaluate(() => minna.run("layout", "tidy"));
  await rest();
  const seen = await page.evaluate(async () => {
    const count = () => {
      const s = document.querySelector(".stage").getBoundingClientRect();
      const all = [...document.querySelectorAll(".stage [data-leaf]")].map((e) => {
        const b = e.getBoundingClientRect();
        // How far outside. What is close to the edge may come with the first.
        return [Math.max(b.x - s.right, b.y - s.bottom), !!e.querySelector(".body:last-child *")]; // not the picture from before
      });
      return [all.length, all.filter(([out, filled]) => out < 0 && !filled).length, all.filter(([out, filled]) => out > 170 && filled).length];
    };
    minna.run("layout", "free");
    await new Promise((ok) => requestAnimationFrame(ok));
    const first = count();
    let now = first;
    for (const from = performance.now(); performance.now() < from + 600; ); // as on a slow computer
    while (now[1]) {
      await new Promise((ok) => requestAnimationFrame(ok));
      now = count();
    }
    return [first, now];
  });
  assert.equal(seen[0][0], 40);
  assert.ok(seen[0][1] > 0, "headings first");
  assert.equal(seen[1][2], 0, "nothing out of sight before what is in sight");
  await page.waitForFunction(() => [...document.querySelectorAll(".stage [data-leaf]")].every((e) => e.querySelector(".body *")));
});

test("a note says its name once when there is little room", async () => {
  await many(6, 640, 480);
  await page.evaluate(() => minna.remember("wall", { today: { x: 0, y: 0, zoom: 0.45 } }));
  await page.reload();
  await tool("See all").waitFor();
  await page.waitForTimeout(1200);
  const twice = await page.evaluate(() => [...document.querySelectorAll("[data-leaf]")].filter((e) => !e.querySelector(".whole")).map((e) => {
    const name = e.getAttribute("aria-label");
    return [...e.querySelectorAll("*")].filter((x) => !x.children.length && x.textContent.trim() === name && x.checkVisibility({ visibilityProperty: true })).length;
  }));
  assert.ok(twice.length > 2);
  assert.ok(twice.every((n) => n === 1), twice.join());
});

test("a part keeps its name, also where its form names what is in it", async () => {
  await layout("tidy");
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.evaluate(() => minna.changePage("", (p) => void (p.data = {})));
  await layout("free");
  await page.locator("[data-leaf=diary] .named").first().waitFor({ state: "attached" });
  await rest();
  assert.ok(await page.locator("[data-leaf=diary] header h2").evaluate((e) => e.checkVisibility({ visibilityProperty: true })));
});

test("what is written from afar keeps something else in sight, and undo takes it all away", async () => {
  await zoom([700, 400], 100, 3);
  await rest();
  const { x, y } = await page.getByRole("group", { name: "The wall" }).boundingBox();
  const steps = () => page.evaluate(() => minna.app.steps.length);
  const before = await steps();
  await page.mouse.dblclick(x + 40, y + 60);
  await page.waitForFunction(() => document.activeElement.isContentEditable);
  await rest();
  assert.ok(await page.evaluate(() => {
    const w = document.querySelector(".layer").parentElement.getBoundingClientRect();
    return [...document.querySelectorAll("[data-leaf]")].filter((e) => {
      const b = e.getBoundingClientRect();
      return Math.min(b.right, w.right) - Math.max(b.left, w.left) > 60 && Math.min(b.bottom, w.bottom) - Math.max(b.top, w.top) > 60;
    }).length > 1;
  }));
  await page.keyboard.type("A thought");
  await page.waitForTimeout(1500); // saved while it is written
  await page.keyboard.type(" more");
  await page.keyboard.press("Escape");
  await rest();
  assert.equal(await page.locator("[data-leaf]").count(), 6);
  assert.equal(await steps(), before + 1);
  await page.evaluate(() => minna.undo());
  await rest();
  assert.equal(await page.locator("[data-leaf]").count(), 5);
  await page.evaluate(() => minna.redo());
  await rest();
  assert.equal(await page.locator("[data-leaf]").count(), 6);
  await page.getByText("A thought more").first().waitFor();
});

test("all sheets become names at the same closeness", async () => {
  for (const [z, names] of [[0.5, 0], [0.4, 5]]) {
    await page.evaluate((zoom) => minna.remember("wall", { today: { x: 0, y: 0, zoom } }), z);
    await page.reload();
    await tool("See all").waitFor();
    await rest();
    assert.equal(await page.locator(".whole").count(), names, String(z));
  }
});

test("a double click on a sheet begins a note in a free place, and what is typed at once is its text", async () => {
  await sheet("house").evaluate((e) => e.querySelector(".body").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 })));
  await page.keyboard.type("Far too many words for a title in a sheet");
  await rest();
  const text = page.locator(".here [contenteditable]");
  assert.equal(await text.innerText(), "Far too many words for a title in a sheet");
  const [mine, others] = await page.locator("[data-leaf]").evaluateAll((all) => [true, false].map((own) => all.filter((e) => !!e.querySelector(".here") === own).map((e) => e.getBoundingClientRect().toJSON())));
  assert.ok(others.every((r) => r.right <= mine[0].left || r.left >= mine[0].right || r.bottom <= mine[0].top || r.top >= mine[0].bottom), "it covers nothing");
  const seen = await text.evaluate((e) => {
    const [h, box] = [e.querySelector("h1"), e.closest(".text")];
    return [box.scrollTop, box.scrollHeight - box.clientHeight, parseFloat(getComputedStyle(h).fontSize)];
  });
  assert.deepEqual(seen, [0, 0, 34]);
});

test("a name typed before the frame is pulled is the name, and no command", async () => {
  await tool("Name a place").click();
  await page.keyboard.type("Garden");
  await page.keyboard.press("Enter");
  await rest();
  assert.equal(await page.evaluate(() => minna.openPage().data.free.areas.at(-1).name), "Garden");
  assert.equal(await tool("Name a place").getAttribute("aria-pressed"), "false");
});
