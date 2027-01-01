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
  page.on("pageerror", (e) => errors.push(e.stack));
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
const shot = (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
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

test("where one looks is kept also when the window closes before the wall has come to rest", async () => {
  const kept = () => page.evaluate(async () => Object.values((await minna.core.settings("app")).remembered?.wall ?? {}).map((v) => v.zoom));
  const [was] = await kept();
  const now = await page.getByRole("group", { name: "The wall" }).evaluate(async (wall) => {
    const { x, y, width, height } = wall.getBoundingClientRect();
    wall.dispatchEvent(new WheelEvent("wheel", { deltaY: -90, ctrlKey: true, bubbles: true, cancelable: true, clientX: x + width / 2, clientY: y + height / 2 }));
    let closed;
    const gone = new Promise((ok) => (closed = ok));
    minna.core.closed = async () => closed();
    dispatchEvent(new Event("closing"));
    await gone;
    return Object.values((await minna.core.settings("app")).remembered?.wall ?? {}).map((v) => v.zoom);
  });
  assert.equal(now.length, 1);
  assert.ok(now[0] > (was ?? 0) + 0.01, `${now} after ${was}`);
});

test("what was moved is kept at once, and not when some time has gone", async () => {
  await page.waitForTimeout(500);
  const [quick, many] = await page.evaluate(async () => {
    const real = minna.core.setSetting, told = [], start = performance.now();
    minna.core.setSetting = (...all) => (told.push(performance.now() - start), real(...all));
    minna.remember("x", 1);
    await new Promise((ok) => setTimeout(ok, 60));
    const first = told.length;
    for (let i = 0; i < 30; i++) { minna.remember("x", i); await new Promise((ok) => setTimeout(ok, 10)); }
    return [first, told.length];
  });
  assert.equal(quick, 1);
  assert.ok(many < 8, `${many} times`);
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

test("a sheet on the wall fills the page with its key and its button, and goes back to its place", async () => {
  const filled = () => page.evaluate(() => minna.app.remembered.open?.fill);
  const before = await box("house");
  const fills = async () => {
    await rest();
    assert.equal(await filled(), "house");
    await page.waitForFunction(() => document.querySelectorAll('[data-leaf="house"]').length === 1); // the other one fades away
    assert.ok((await box("house")).w > 900);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.drag), "leaf:house", "the keys go on from there");
  };
  await grip("house").focus();
  await page.keyboard.press("f");
  await fills();
  await shot("wall-filled");
  await page.keyboard.press("f");
  await rest();
  assert.deepEqual([await filled(), await box("house")], [undefined, before]);
  await sheet("house").hover();
  await sheet("house").getByRole("button", { name: "Fill the page" }).click();
  await fills();
  await page.keyboard.press("Escape");
  await rest();
  assert.deepEqual([await filled(), await box("house")], [undefined, before]);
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

test("a press on a far sheet brings all of it into sight, and a second press right after does nothing more", async () => {
  await page.evaluate(() => minna.changePage("Far", (p) => void (p.data.free.at.news.x = -2500)));
  for (const wait of [80, 400]) for (const side of [4, -4]) {
    await rest();
    await tool("See all").click();
    await rest();
    const far = await box("house");
    await page.mouse.move(side > 0 ? far.x + side : far.x + far.w + side, far.y + far.h - 4);
    for (const clickCount of [1, 2]) {
      await page.mouse.down({ clickCount });
      await page.mouse.up({ clickCount });
      await page.waitForTimeout(wait);
    }
    await rest();
    const [b, wall] = [await box("house"), await page.locator(".stage").boundingBox()];
    assert.ok(b.x >= wall.x && b.y >= wall.y && b.x + b.w <= wall.x + wall.width && b.y + b.h <= wall.y + wall.height, JSON.stringify([wait, side, b, wall]));
    assert.equal(await tool(/percent/).innerText(), "100%");
    assert.equal((await says()).at(-1), "Far");
    assert.equal(await page.evaluate(() => minna.app.remembered.open?.fill), undefined);
  }
  await shot("wall-near");
});

test("the wheel right after a press on a far sheet is meant for that sheet, and the wall stands still", async () => {
  await page.evaluate(() => minna.changePage("Far", (p) => {
    p.data.free.at.news.x = -2500;
    p.root.kids.push({ t: "leaf", id: "card", on: 0, tabs: [{ id: "card", form: "web", data: { address: "https://example.org/a", title: "A card" } }] });
    p.root.size = p.root.kids.map(() => 1 / p.root.kids.length);
    p.data.free.at.card = { x: 1500, y: 100, w: 420, h: 320, z: 9 };
  }));
  await tool("See all").click();
  await rest();
  const far = await box("card");
  await page.mouse.click(far.x + far.w / 2, far.y + far.h / 2);
  await rest();
  const near = await box("card");
  assert.ok(near.w > 400, "it is near");
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 120);
  await page.waitForTimeout(200);
  assert.deepEqual(await box("card"), near);
  // Beside it the wheel is the wall's, and after a while also over it.
  await page.waitForTimeout(3000);
  await page.mouse.wheel(0, 120);
  await rest();
  assert.notDeepEqual(await box("card"), near);
});

test("that a double click writes is said once on an empty wall, and not over what can be put there", async () => {
  await page.evaluate(() => { minna.change("", (d) => d.pages.push({ id: "other", name: "Other", layout: "free", root: null })); minna.go("other"); });
  await page.getByText("What goes on").waitFor();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => minna.app.message), null);
  assert.equal(await page.getByText("Double click anywhere to write").count(), 1);
  await page.evaluate(() => minna.run("put", "part:diary"));
  await page.locator(".hint").waitFor();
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
  await page.waitForFunction(() => document.activeElement.textContent === "Home");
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
  // By the page's own clock: the test may hear of it much later.
  await page.evaluate(() => {
    window.went = [];
    requestAnimationFrame(function look(now) {
      const at = new DOMMatrix(document.querySelector(".layer").style.transform).e;
      if (window.went.length || at !== window.last) window.went.push([now, at]);
      window.last ??= at;
      if (at === window.last) window.went = [];
      requestAnimationFrame(look);
    });
  });
  await drag(again, [s.x + s.width - 2 - again[0], 0], { hold: () => page.waitForFunction(() => window.went.at(-1)?.[0] - window.went[0]?.[0] > 1000) });
  const went = await page.evaluate(() => window.went);
  const after = (ms) => before - went.findLast(([now]) => now - went[0][0] <= ms)[1];
  assert.ok(after(150) >= 0 && after(150) < 60, `${after(150)}`);
  assert.ok(after(1000) > after(150) + 60);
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
  await page.evaluate(() => minna.allow("flashcards", ""));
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

test("from afar no name is cut through a line", async () => {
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
  // As far away as one can come. Nothing can be read there but large places, so the rest is asked a little closer.
  await zoom([700, 400], 200, 12);
  assert.equal(await tool(/percent/).innerText(), "5%");
  while (parseInt(await tool(/percent/).innerText()) < 15) await tool("Larger").click();
  await rest();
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

test("what is written from afar keeps something else in sight, undo takes it all away, and an empty note is gone again", async () => {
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
  await tool("See all").click();
  await rest();
  await page.mouse.dblclick(x + 20, y + 20);
  await page.waitForFunction(() => document.activeElement.isContentEditable);
  await page.keyboard.press("Escape");
  await rest();
  assert.equal(await page.locator("[data-leaf]").count(), 6, "an empty one is gone again");
});

test("a note that is only half written can be copied, and so can one just begun beside others", async () => {
  await set({ news: [0, 0, 300, 240] });
  const s = await stage().boundingBox();
  await page.mouse.dblclick(s.x + 560, s.y + 420);
  await page.waitForFunction(() => document.activeElement.isContentEditable);
  await page.keyboard.type("Half a thought");
  const id = await page.locator("[data-leaf]:has(.here)").getAttribute("data-leaf");
  await press(id, "Shift");
  assert.deepEqual(await chosen(), [id]);
  await page.locator(".stage").focus();
  const data = await lift();
  await rest();
  await give("paste", 0, data);
  await page.waitForFunction(() => document.querySelectorAll("[data-leaf]").length === 3);
  await rest();
  const some = await made("note");
  assert.equal(some.length, 2);
  assert.equal(some[0].note, some[1].note);
});

test("a note seen from half way says its first lines, or shows that it has some", async () => {
  const at = await page.evaluate(async () => {
    const { id } = await minna.notes.create("# The idea\n\n" + "A game about a lighthouse whose keeper has forgotten why it was lit. ".repeat(6));
    const kids = [[400, 340], [400, 260], [400, 170]].map(([w, h], i) => ({ leaf: { t: "leaf", id: `n${i}`, on: 0, tabs: [{ id: `s${i}`, form: "note", note: id }] }, at: { x: i * 440, y: 0, w, h, z: 1 } }));
    minna.changePage("Three", (p) => {
      p.root = { t: "row", size: [1 / 3, 1 / 3, 1 / 3], kids: kids.map((k) => k.leaf) };
      p.data = { free: { at: Object.fromEntries(kids.map((k) => [k.leaf.id, k.at])), areas: [] } };
    });
    return minna.app.page;
  });
  for (const zoom of [0.4, 0.5, 0.55, 0.6, 0.75, 1]) {
    await page.evaluate(([at, zoom]) => minna.remember("wall", { [at]: { x: -60, y: -60, zoom } }), [at, zoom]);
    await page.reload();
    await sheet("n2").waitFor();
    await rest();
    if (process.env.SHOTS) for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${process.env.SHOTS}/note-${zoom * 100}-${colorScheme}.png` });
    }
    for (const id of ["n0", "n1", "n2"]) {
      const seen = await sheet(id).evaluate((el) => {
        const [words] = [...el.querySelectorAll(".start, .ed p, .far, .whole i")].filter((e) => e.checkVisibility({ visibilityProperty: true }));
        const [r, s] = [words?.getBoundingClientRect(), el.getBoundingClientRect()];
        return !!r && r.height > 10 && r.top < s.bottom - 10 && (words.matches(".ed p") || r.bottom <= s.bottom);
      });
      assert.ok(seen, `${id} at ${zoom} looks empty`);
    }
  }
  await page.evaluate(() => minna.remember("wall", null));
});

test("a picture is there all the way when one sees all, also when it takes its time", async () => {
  await page.evaluate(async () => {
    const picture = await minna.core.savePicture("", Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0)));
    const all = Array.from({ length: 2 }, (_, i) => ({ t: "leaf", id: `p${i}`, on: 0, tabs: [{ id: `s${i}`, form: "picture", data: { picture } }] }));
    minna.changePage("Two", (p) => {
      p.root = { t: "row", size: [0.5, 0.5], kids: all };
      p.data = { free: { at: { p0: { x: 0, y: 0, w: 400, h: 300, z: 1 }, p1: { x: 3600, y: 2400, w: 400, h: 300, z: 1 } }, areas: [] } };
    });
  });
  await tool(/percent/).click();
  await rest();
  await page.evaluate(() => minna.run("put", JSON.stringify(minna.openPage().root.kids[0].tabs[0])));
  await rest();
  await page.waitForFunction(() => document.querySelector('[data-leaf="p0"] img')?.checkVisibility({ opacityProperty: true }));
  await rest();
  const gone = await page.evaluate(async () => {
    const { pictures } = minna.core;
    minna.core.pictures = async (of) => (await new Promise((ok) => setTimeout(ok, 600)), pictures(of));
    [...document.querySelectorAll('[aria-label="The wall"] button')].find((b) => b.textContent === "See all").click();
    let gone = 0;
    for (const start = performance.now(); performance.now() - start < 1500; await new Promise(requestAnimationFrame))
      gone += ![...document.querySelectorAll('[data-leaf="p0"] img')].some((img) => img.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }));
    return gone;
  });
  assert.equal(gone, 0);
  await sheet("p0").locator(".whole img").waitFor();
  assert.equal(await sheet("p0").locator(".body img").evaluate((img) => img.checkVisibility({ visibilityProperty: true })), false);
});

test("a note made from words in another sheet is as large as they need", async () => {
  await set({ news: [0, 0, 1000, 900] });
  const sizes = await page.evaluate(async () => {
    const from = minna.openPage().root.kids?.[0].tabs?.[0].id ?? minna.openPage().root.tabs[0].id, all = [];
    for (const words of [4, 60, 900]) {
      const { id } = await minna.notes.create(`# Quote ${words}\n\n${"word ".repeat(words)}`);
      minna.run("put", { what: JSON.stringify({ form: "note", note: id, from }) });
      await new Promise((ok) => setTimeout(ok, 400));
      const { w, h } = Object.values(minna.openPage().data.free.at).at(-1);
      all.push([w, h]);
    }
    return all;
  });
  assert.deepEqual([sizes[0], sizes[2]], [[400, 340], [400, 520]]);
  assert.ok(sizes[1][1] > 440 && sizes[1][1] < 520, `${sizes[1]}`);
});

test("Read it all on a small note shows all of it", async () => {
  const id = await page.evaluate(() => {
    const { id } = minna.notes.all.find((n) => n.start && n.kind === "note");
    minna.changePage("One", (p) => {
      p.root = { t: "leaf", id: "small", on: 0, tabs: [{ id: "s", form: "note", note: id }] };
      p.data = { free: { at: { small: { x: 0, y: 0, w: 260, h: 220, z: 1 } }, areas: [] } };
    });
    return id;
  });
  await tool(/percent/).click();
  await rest();
  await sheet("small").getByText("Read it all").click();
  await page.locator("[data-leaf=small] article").waitFor();
  await page.keyboard.press("Escape");
  await sheet("small").getByText("Read it all").waitFor();
});

test("a sheet that is taken away before what is in it has followed its frame asks for nothing more", async () => {
  await page.evaluate(async () => {
    minna.changePage("Wider", (p) => { for (const r of Object.values(p.data.free.at)) r.w += 60; });
    await new Promise((done) => setTimeout(done)); // the frames follow at once, what is in them with the next picture
    minna.changePage("Fewer", (p) => void (p.root = p.root.kids[0]));
    await new Promise((done) => setTimeout(done, 300));
  });
  assert.deepEqual(errors, []);
});

test("all sheets become names at the same closeness", async () => {
  for (const [z, names] of [[0.45, 0], [0.4, 5]]) {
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

// ------------------------------------------------------------------ the board: things from elsewhere, and several at once

/** Lets go of something from another program at a point, or pastes it. `png`: how many pictures, 60 by 30. Tells whether somebody took it. */
const give = (kind, at, { png = 0, file, ...texts } = {}) => page.evaluate(async ([kind, at, png, file, texts]) => {
  const data = new DataTransfer();
  for (const [type, text] of Object.entries(texts)) data.setData(type, text);
  for (let i = 0; i < png; i++) {
    const canvas = new OffscreenCanvas(60, 30);
    const paint = canvas.getContext("2d");
    paint.fillStyle = "teal";
    paint.fillRect(0, 0, 60, 30);
    data.items.add(new File([await canvas.convertToBlob()], i ? `tram ${i}.png` : "tram.png", { type: "image/png" }));
  }
  if (file) data.items.add(new File(["x"], file, { type: "application/pdf" }));
  if (kind === "paste") {
    const e = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
    (document.activeElement ?? document.body).dispatchEvent(e);
    return e.defaultPrevented;
  }
  const on = document.elementFromPoint(...at);
  const how = { dataTransfer: data, bubbles: true, cancelable: true, clientX: at[0], clientY: at[1] };
  const over = new DragEvent("dragover", how);
  on.dispatchEvent(over);
  const drop = new DragEvent("drop", how);
  on.dispatchEvent(drop);
  return { over: over.defaultPrevented, drop: drop.defaultPrevented, on: `${on.localName}.${on.className}` };
}, [kind, at, png, file, texts]);
/** Copies or cuts, and gives what the clipboard would have. */
const lift = (kind = "copy") => page.evaluate((kind) => {
  const data = new DataTransfer();
  (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent(kind, { clipboardData: data, bubbles: true, cancelable: true }));
  return Object.fromEntries([...data.types].map((t) => [t, data.getData(t)]));
}, kind);
const sheets = () => page.evaluate(() => {
  const walk = (n) => (!n ? [] : n.t === "leaf" ? [{ ...n.tabs[0], id: n.id }] : n.kids.flatMap(walk));
  return walk(minna.openPage().root).map(({ id, form, part, note, data }) => ({ id, form, part, note, data }));
});
const made = async (form) => (await sheets()).filter((s) => s.form === form);
const chosen = () => page.locator("[data-leaf]:has(> .picked)").evaluateAll((all) => all.map((e) => e.dataset.leaf).sort());
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const covers = async (id) => { const { at } = await free(); return Object.keys(at).filter((x) => x !== id && overlap(at[x], at[id])); };
/** A wall with twelve small things in four columns, and nothing else. */
async function twelve() {
  await page.evaluate(() => minna.changePage("", (p) => {
    const kids = Array.from({ length: 12 }, (_, i) => ({ t: "leaf", id: `t${i}`, on: 0, tabs: [{ id: `s${i}`, form: "web", data: { address: `https://example.org/${i}`, title: `Thing ${i}` } }] }));
    p.root = { t: "row", size: kids.map(() => 1 / 12), kids };
    p.data = { free: { at: Object.fromEntries(kids.map((k, i) => [k.id, { x: (i % 4) * 240, y: Math.floor(i / 4) * 170, w: 200, h: 130, z: i + 1 }])), areas: [] } };
  }));
  await page.evaluate(() => (minna.app.steps = []));
  await tool("See all").click();
  await rest();
}
const press = async (id, modifiers) => { const [x, y] = await handle(id); await page.keyboard.down(modifiers); await page.mouse.click(x - 60, y); await page.keyboard.up(modifiers); };

test("an address becomes a card with the title that came along, and nothing is fetched", async () => {
  const asked = [];
  page.on("request", (r) => asked.push(r.url()));
  await twelve();
  const [x, y] = [1100, 620];
  assert.equal((await give("drop", [x, y], { "text/uri-list": "https://www.example.com/a/b?c=1", "text/html": '<a href="https://www.example.com/a/b?c=1">Tram <b>28</b></a><img src="https://example.com/x.png">' })).drop, true);
  await rest();
  let card = (await sheets()).find((s) => s.data?.address?.includes("example.com"));
  assert.deepEqual(card.data, { address: "https://www.example.com/a/b?c=1", title: "Tram 28" });
  await sheet(card.id).getByRole("heading", { name: "Tram 28" }).waitFor();
  assert.equal(await sheet(card.id).getByRole("link").getAttribute("href"), "https://www.example.com/a/b?c=1");
  assert.deepEqual(await covers(card.id), []);
  assert.deepEqual(await says(), ["Adding Tram 28"]);
  // Without a title it is its address.
  assert.equal(await give("paste", 0, { "text/plain": " https://www.example.net/plain/ " }), true);
  await rest();
  card = (await sheets()).find((s) => s.data?.address === "https://www.example.net/plain/");
  assert.equal(card.data.title, undefined);
  await sheet(card.id).getByRole("heading", { name: "example.net/plain" }).waitFor();
  assert.deepEqual(await covers(card.id), [], "nothing is covered by itself");
  // What is no address, or hides where it leads, is none.
  const before = (await sheets()).length;
  for (const bad of ["javascript:alert(1)", "file:///C:/x", "https://bank.com@evil.test/", "some words", `https://a.test/${"x".repeat(2100)}`]) await give("paste", 0, { "text/plain": bad });
  assert.equal((await sheets()).length, before);
  await undo();
  await undo();
  assert.equal((await sheets()).length, 12);
  assert.deepEqual(asked.filter((u) => !u.startsWith(app.url) && !/^(data|blob):/.test(u)), []);
});

test("pictures are kept in the folder, lie side by side, and in the place they were dropped in", async () => {
  await twelve();
  await page.evaluate(() => minna.changePage("", (p) => (p.data.free.areas = [{ id: "trip", name: "Trip", x: 1000, y: 0, w: 500, h: 400, has: [] }])));
  await tool("See all").click();
  await rest();
  const r = await page.locator('[data-frame="trip"]').boundingBox();
  await give("drop", [r.x + 40, r.y + 40], { png: 1 });
  await until(() => made("picture"));
  await rest();
  await sheet((await made("picture"))[0].id).locator("img:not([hidden])").waitFor();
  const [one] = await made("picture");
  assert.match(one.data.picture, /^pictures\/[\d-]+\.png$/);
  assert.equal(one.data.title, "tram");
  assert.deepEqual((await free()).areas[0].has, [one.id]);
  assert.ok((await free()).at[one.id].w >= 180);
  await give("paste", 0, { png: 2 });
  await until(async () => (await made("picture")).length === 3);
  await rest();
  assert.equal((await chosen()).length, 2);
  for (const s of await made("picture")) assert.deepEqual(await covers(s.id), []);
  assert.deepEqual(await says(), ["Adding tram", "Adding 2 things"]);
  await undo();
  await undo();
  assert.equal((await made("picture")).length, 0);
  // Something else is said, and nothing happens.
  await give("drop", [r.x + 40, r.y + 40], { file: "bill.pdf" });
  await page.getByText("Only png, jpg, gif and webp pictures can be kept.").waitFor();
  assert.equal((await sheets()).length, 12);
});
const until = async (what) => { for (let i = 0; i < 100; i++) { const got = await what(); if (Array.isArray(got) ? got.length : got) return got; await page.waitForTimeout(50); } assert.fail(`never: ${what}`); };

test("what nobody takes is refused, on the bar, on a plugin's form and beside a page", async () => {
  await page.evaluate(() => {
    window.took = [];
    minna.add("form", { id: "taker", title: "Taker", mount(el) { const box = el.appendChild(Object.assign(document.createElement("div"), { className: "taker", textContent: "here" })); box.style.height = "100%"; box.ondragover = (e) => e.preventDefault(); box.ondrop = (e) => { e.preventDefault(); took.push([...e.dataTransfer.types]); }; } }, "test");
    minna.add("form", { id: "deaf", title: "Deaf", mount(el) { el.appendChild(Object.assign(document.createElement("div"), { className: "deaf", textContent: "here" })); } }, "test");
  });
  await layout("tidy");
  const middle = async (what) => { const b = await page.locator(what).first().boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const refused = async (where) => { for (const what of [{ file: "a.pdf" }, { png: 1 }, { "text/uri-list": "https://example.org" }]) {
    const { over, drop, on } = await give("drop", await middle(where), what);
    assert.deepEqual([over, drop], [true, true], `${where} ${on} ${JSON.stringify(what)}`);
  } };
  await refused('button[aria-label="Undo"], header button');
  await refused("aside, nav");
  await page.evaluate(() => minna.go("form:deaf"));
  await refused(".deaf");
  await page.evaluate(() => minna.go("form:taker"));
  assert.deepEqual(await give("drop", await middle(".taker"), { file: "a.pdf" }).then((x) => x.drop), true);
  assert.deepEqual(await page.evaluate(() => took), [["Files"]]);
  assert.ok(page.url().startsWith(app.url));
  // The small window refuses the same.
  await page.goto(new URL("capture.html", app.url).href);
  assert.deepEqual(await page.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(new File(["x"], "a.pdf"));
    return ["dragover", "drop"].map((what) => !document.body.dispatchEvent(new DragEvent(what, { dataTransfer: data, bubbles: true, cancelable: true })));
  }), [true, true]);
});

test("a plugin that shows pages takes over the cards with an address", async () => {
  await twelve();
  const heading = sheet("t0").getByRole("link");
  await heading.waitFor();
  const off = await page.evaluateHandle(() => minna.add("form", { id: "web", title: "Page", mount(el, sheet) { el.append(Object.assign(document.createElement("p"), { className: "living", textContent: JSON.stringify(sheet) })); } }, "test"));
  await sheet("t0").locator(".living").getByText("https://example.org/0").waitFor();
  await page.evaluate((off) => off(), off);
  await heading.waitFor();
});

test("several are chosen by a frame, by presses and by keys, and moved as one step that undo takes back", async () => {
  await twelve();
  await page.keyboard.down("Shift");
  const [a, b] = [await box("t0"), await box("t5")];
  await drag([a.x - 8, a.y - 8], [b.x + b.w / 2 - a.x + 8, b.y + b.h / 2 - a.y + 8]);
  await page.keyboard.up("Shift");
  assert.deepEqual(await chosen(), ["t0", "t1", "t4", "t5"]);
  await page.getByRole("status").getByText("4 chosen").waitFor();
  await press("t5", "Shift");
  await press("t2", "Shift");
  assert.deepEqual(await chosen(), ["t0", "t1", "t2", "t4"]);
  const was = (await free()).at;
  await drag(await handle("t1"), [0, -140]);
  const now = (await free()).at;
  const [dx, dy] = [now.t0.x - was.t0.x, now.t0.y - was.t0.y];
  assert.ok(dy < -100);
  for (const id of ["t1", "t2", "t4"]) assert.deepEqual([now[id].x - was[id].x, now[id].y - was[id].y], [dx, dy], id);
  assert.deepEqual(now.t5, was.t5);
  assert.deepEqual(await says(), ["Moving 4 things"]);
  await undo();
  assert.deepEqual((await free()).at, was);
  // By keys: many presses are one step.
  await page.keyboard.down("Alt");
  await page.keyboard.down("Shift");
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.up("Shift");
  await page.keyboard.up("Alt");
  await rest();
  assert.deepEqual([(await free()).at.t0.x - was.t0.x, (await free()).at.t5.x - was.t5.x], [48, 0]);
  assert.deepEqual(await says(), ["Moving 4 things"]);
  await page.keyboard.press("Escape");
  assert.deepEqual(await chosen(), []);
  await grip("t3").focus();
  await page.keyboard.press("Shift+Enter");
  assert.deepEqual(await chosen(), ["t3"]);
  await page.keyboard.press("Control+a");
  assert.equal((await chosen()).length, 12);
  // A press on the bare wall lets go of them.
  await page.mouse.click(...(await bare()));
  assert.deepEqual(await chosen(), []);
});
const bare = () => page.evaluate(() => { const r = document.querySelector(".stage").getBoundingClientRect(); for (let y = r.y + 6; y < r.bottom; y += 7) for (let x = r.x + 6; x < r.right; x += 7) if (document.elementFromPoint(x, y)?.matches(".stage, .layer")) return [x, y]; });

test("they are taken away, copied, cut and pasted together, with their places and the frame around them", async () => {
  await twelve();
  await page.locator(".stage").focus();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  await rest();
  assert.equal((await sheets()).length, 0);
  await undo();
  assert.equal((await sheets()).length, 12);
  assert.deepEqual(await says(), []);
  await page.keyboard.press("Escape");
  await press("t0", "Shift");
  await press("t1", "Shift");
  await tool("Name a place").click();
  await page.getByRole("textbox", { name: "Name of this place" }).fill("Hotels");
  await page.keyboard.press("Enter");
  await rest();
  let { areas: [area], at } = await free();
  assert.deepEqual([area.name, area.has.toSorted()], ["Hotels", ["t0", "t1"]]);
  await page.keyboard.press("Escape");
  const name = page.getByRole("button", { name: "Hotels", exact: true });
  await name.focus();
  await page.keyboard.press("Shift+Enter");
  assert.deepEqual(await chosen(), ["t0", "t1"]);
  const clip = await lift();
  assert.equal(clip["text/plain"], "https://example.org/0\nhttps://example.org/1");
  await give("paste", 0, clip);
  await rest();
  const now = await free();
  assert.equal(now.areas.length, 2);
  const copy = now.areas.find((a) => a.id !== area.id);
  assert.equal(copy.name, "Hotels");
  assert.equal(copy.has.length, 2);
  assert.ok(!overlap(copy, now.areas.find((a) => a.id === area.id)));
  assert.equal(now.at[copy.has[1]].x - now.at[copy.has[0]].x, at.t1.x - at.t0.x);
  assert.equal((await says()).at(-1), "Adding 3 things");
  await undo();
  assert.equal((await free()).areas.length, 1);
  // A mark that somebody else has written is worth nothing but its text.
  const before = (await sheets()).length;
  await give("paste", 0, { "text/x-minna-wall": "made-up", "text/plain": '{"form":"terminal"}' });
  assert.equal((await sheets()).length, before);
  // Cut, and pasted on another page.
  await page.keyboard.press("Escape");
  await press("t7", "Shift");
  const cut = await lift("cut");
  await rest();
  assert.ok(!(await sheets()).some((s) => s.id === "t7"));
  assert.equal((await says()).at(-1), "Taking away Thing 7");
  await page.evaluate(() => { minna.change("", (d) => d.pages.push({ id: "other", name: "Other", layout: "free", root: null })); minna.go("other"); });
  await page.getByText("What goes on").waitFor();
  await give("paste", 0, cut);
  await rest();
  assert.deepEqual((await sheets()).map((s) => s.data.title), ["Thing 7"]);
});

test("a frame that is pulled with others takes what is in it along, and the button chooses without Shift", async () => {
  await twelve();
  await page.evaluate(() => minna.changePage("", (p) => (p.data.free.areas = [{ id: "a", name: "First", x: -24, y: -24, w: 488, h: 178, has: ["t0", "t1"] }])));
  await tool("See all").click();
  await rest();
  await tool("Choose").click();
  const from = await box("t0");
  const to = await box("t5");
  await drag([from.x - 60, from.y - 60], [to.x + to.w + 100 - from.x, to.y + to.h + 65 - from.y]);
  assert.deepEqual(await chosen(), ["t0", "t1", "t4", "t5"]);
  await page.getByRole("status").getByText("5 chosen").waitFor();
  const was = await free();
  await drag(await handle("t4"), [0, 100]);
  const now = await free();
  assert.equal(now.areas[0].y - was.areas[0].y, now.at.t4.y - was.at.t4.y);
  assert.equal(now.at.t0.y - was.at.t0.y, now.at.t4.y - was.at.t4.y);
  assert.deepEqual(now.areas[0].has.toSorted(), ["t0", "t1"]);
});

test("while one chooses, a pull on what is chosen moves all of it, and a press lets go of it", async () => {
  await twelve();
  await tool("Choose").click();
  for (const id of ["t0", "t1"]) { const b = await box(id); await page.mouse.click(b.x + b.w / 2, b.y + b.h / 2); }
  assert.deepEqual(await chosen(), ["t0", "t1"]);
  const was = (await free()).at, steps = (await says()).length;
  const b = await box("t0");
  await drag([b.x + b.w / 2, b.y + b.h / 2], [37, 260], { hold: async () => assert.equal(await page.locator(".lasso").count(), 0) });
  const now = (await free()).at, by = (id) => [now[id].x - was[id].x, now[id].y - was[id].y];
  assert.ok(by("t0")[1] > 200, String(by("t0")));
  assert.deepEqual(by("t1"), by("t0"));
  assert.deepEqual(by("t2"), [0, 0]);
  assert.equal((await says()).length, steps + 1);
  assert.deepEqual(await chosen(), ["t0", "t1"]);
  await tool("Copy").waitFor();
  // And begun again with one of them chosen: a press on it lets go.
  await page.keyboard.press("Escape");
  await tool("Choose").click();
  for (const chosenThen of [["t2"], []]) {
    const { x, y, w, h } = await box("t2");
    await page.mouse.click(x + w / 2, y + h / 2);
    assert.deepEqual(await chosen(), chosenThen);
  }
});

test("all is seen from far away, and a second press goes back", async () => {
  await twelve();
  await page.evaluate(() => minna.changePage("", (p) => (p.data.free.at.t11.x = 12000)));
  await tool("Back to full size").click().catch(() => {});
  await page.locator(".stage").focus();
  await page.keyboard.press("0");
  await rest();
  const was = await page.locator(".layer").getAttribute("style");
  await page.keyboard.press("9");
  await rest();
  for (const id of ["t0", "t11"]) { const b = await box(id); assert.ok(b.x > 0 && b.x + b.w < 1281, id); }
  await tool("Go back").click();
  await rest();
  assert.equal(await page.locator(".layer").getAttribute("style"), was);
  await tool("See all").waitFor();
});

test("on a phone cards and pictures come one at a time like the rest", async () => {
  await twelve();
  await page.setViewportSize({ width: 390, height: 780 });
  await page.getByRole("link", { name: /example\.org/ }).first().waitFor();
  await until(async () => (await stage().count()) === 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

test("a hundred things move together within a frame's time", async () => {
  await page.evaluate(() => minna.changePage("", (p) => {
    const kids = Array.from({ length: 100 }, (_, i) => ({ t: "leaf", id: `t${i}`, on: 0, tabs: [i % 3 ? { id: `s${i}`, form: "web", data: { address: `https://example.org/${i}`, title: `Thing ${i}` } } : { id: `s${i}`, part: "diary", form: "list" }] }));
    p.root = { t: "row", size: kids.map(() => 0.01), kids };
    p.data = { free: { at: Object.fromEntries(kids.map((k, i) => [k.id, { x: (i % 10) * 340, y: Math.floor(i / 10) * 260, w: 300, h: 220, z: i + 1 }])), areas: [] } };
  }));
  await tool("See all").click();
  await rest();
  const [x, y] = await handle("t44");
  const measured = async (what) => {
    await page.evaluate(() => { window.took = []; let last; const on = (now) => { if (last) took.push(now - last); last = now; window.going = requestAnimationFrame(on); }; window.going = requestAnimationFrame(on); });
    await what();
    const all = await page.evaluate(() => { cancelAnimationFrame(going); return took.sort((a, b) => a - b); });
    return { frames: all.length, middle: Math.round(all[all.length >> 1]), most: Math.round(all[Math.floor(all.length * 0.95)]) };
  };
  const pull = async () => { await page.mouse.move(x, y); await page.mouse.down(); for (let i = 0; i < 60; i++) { await page.mouse.move(x + Math.sin(i / 8) * 90, y + i); await page.waitForTimeout(10); } await page.mouse.up(); };
  const one = await measured(pull);
  await undo();
  await page.locator(".stage").focus();
  await page.keyboard.press("Control+a");
  assert.equal((await chosen()).length, 100);
  const all = await measured(pull);
  assert.equal((await says()).at(-1), "Moving 100 things");
  console.log("one of a hundred:", one, "all of them:", all);
  assert.ok(all.middle < 100, `${all.middle} ms`);
});

/** Reading a file takes this long, and how many were read, and at most at once. */
const slowly = (ms) => page.evaluate((ms) => {
  window.reads = { all: 0, now: 0, most: 0 };
  const { arrayBuffer } = File.prototype;
  File.prototype.arrayBuffer = async function () {
    reads.all++;
    reads.most = Math.max(reads.most, ++reads.now);
    await new Promise((ok) => setTimeout(ok, ms));
    reads.now--;
    return arrayBuffer.call(this);
  };
}, ms);

test("a film or a picture that is too large is never read", async () => {
  await twelve();
  await slowly(0);
  for (const [name, type, size, says] of [["film.mp4", "video/mp4", 50, "Only png, jpg, gif and webp"], ["large.png", "image/png", 11, "too large. The most is 10 MB"]]) {
    await page.evaluate(([name, type, size]) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(size << 20)], name, { type }));
      document.querySelector(".stage").dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true, clientX: 700, clientY: 400 }));
    }, [name, type, size]);
    await page.getByText(says).waitFor();
  }
  assert.equal(await page.evaluate(() => reads.all), 0);
  assert.equal((await sheets()).length, 12);
});

test("many pictures come in a grid, one at a time, and are one step", async () => {
  await twelve();
  await slowly(60);
  await give("paste", 0, { png: 40 });
  await page.getByText(/of 40 pictures are here, and more are coming/).waitFor();
  const some = (await made("picture")).length;
  assert.ok(some > 0 && some < 40, `${some}`);
  await page.getByText("40 of 40 pictures are here.").waitFor({ timeout: 30_000 });
  const all = await made("picture");
  assert.equal(all.length, 40);
  assert.equal(await page.evaluate(() => reads.most), 1);
  const { at } = await free();
  assert.equal(new Set(all.map((s) => at[s.id].x)).size, 7);
  assert.equal(new Set(all.map((s) => at[s.id].y)).size, 6);
  for (const s of all) assert.deepEqual(await covers(s.id), []);
  assert.deepEqual(await says(), ["Adding 40 things"]);
  assert.equal((await chosen()).length, 40);
  await undo();
  assert.equal((await sheets()).length, 12);
  // What could not be kept is told when the others are there.
  await give("paste", 0, { png: 1, file: "bill.pdf" });
  await page.getByText("1 of 2 pictures are here. Only png, jpg, gif and webp pictures can be kept.").waitFor();
  await undo();
  // Undone while they come, no more of them do. What the person does meanwhile is a step of its own, and undone alone.
  await give("paste", 0, { png: 40 });
  await page.getByText(/more are coming/).waitFor();
  await page.evaluate(() => minna.changePage("Moving Thing 0", (p) => (p.data.free.at.t0.x -= 50)));
  await until(async () => (await says()).length === 3);
  assert.deepEqual(await says(), ["Adding 40 things", "Moving Thing 0", "Adding 40 things"]);
  await undo();
  await page.waitForTimeout(1500);
  const left = (await made("picture")).length;
  assert.ok(left > 0 && left < 40, `${left}`);
  await undo();
  await undo();
  assert.equal((await sheets()).length, 12);
});

test("a note that is half written is a step before what is done to it, and goes along when it is cut", async () => {
  await twelve();
  const write = async (text) => {
    await page.mouse.dblclick(...(await bare()));
    await page.waitForFunction(() => document.activeElement.isContentEditable);
    await page.keyboard.type(text);
  };
  // As on a slow disk.
  await page.evaluate(() => {
    const { create } = minna.core;
    minna.core.create = async (...all) => (await new Promise((ok) => setTimeout(ok, 700)), create(...all));
  });
  await write("Half a thought");
  await press("t11", "Shift");
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  await until(async () => !(await sheets()).length);
  await rest();
  assert.match((await says()).at(-1), /^Taking away 13 things/);
  await undo();
  assert.equal((await sheets()).length, 13);
  const { note } = (await sheets()).find((s) => s.form === "note");
  assert.match(note, /Half a thought/);
  await page.keyboard.press("Escape");
  await write("Another one");
  await press("t11", "Shift");
  await page.keyboard.press("Control+a");
  const clip = await lift("cut");
  assert.match(clip["text/plain"], /Another one/);
  await until(async () => !(await sheets()).length);
  await give("paste", 0, clip);
  await until(async () => (await sheets()).length === 14);
  assert.ok((await sheets()).some((s) => /Another one/.test(s.note)));
});

test("what the wall cannot take is told, and so is that a phone has none", async () => {
  await twelve();
  await give("paste", 0, { "text/plain": "some words" });
  await page.getByText("Only pictures and addresses can be put here").waitFor();
  await page.setViewportSize({ width: 390, height: 780 });
  await until(async () => (await stage().count()) === 0);
  await give("paste", 0, { "text/plain": "https://example.org" });
  await page.getByText("Nothing can be pasted here in a narrow window").waitFor();
  assert.equal((await sheets()).length, 12);
});

test("a sheet that goes and comes back at once is measured in peace", async () => {
  await twelve();
  for (let i = 0; i < 60; i++) {
    await page.evaluate(async (i) => {
      const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
      minna.changePage("Sizing", (p) => Object.values(p.data.free.at).forEach((r) => (r.w += (i % 2 ? -1 : 1) * 60, r.h += (i % 3 ? 40 : -80))));
      if (i % 2) await new Promise(requestAnimationFrame);
      minna.changePage("Away", (p) => { p.root = null; if (i % 4 > 1) p.data.free.at = {}; });
      await wait([0, 5, 20, 60, 150, 239, 241][i % 7]);
      await minna.undo();
    }, i);
  }
  await rest();
  assert.equal((await sheets()).length, 12);
});

test("pictures are seen from afar too, and a hundred of them move as smoothly as other things", async () => {
  await twelve();
  // All of them are pulled by hand, one place a frame. Gives how long the frame in the middle took.
  const pull = async (id) => {
    const b = await box(id);
    const middle = await page.evaluate(async ([x, y]) => {
      const took = [];
      let last;
      let going = true;
      requestAnimationFrame(function on(now) { if (last) took.push(now - last); last = now; if (going) requestAnimationFrame(on); });
      const fire = (type, i) => (type === "pointerdown" ? document.elementFromPoint(x, y) : window).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true, pointerId: 1, clientX: x + Math.sin(i / 8) * 60, clientY: y + i }));
      fire("pointerdown", 0);
      for (let i = 1; i < 60; i++) { fire("pointermove", i); await new Promise(requestAnimationFrame); }
      fire("pointerup", 60);
      going = false;
      return took.sort((a, b) => a - b)[took.length >> 1];
    }, [b.x + b.w / 2, b.y + b.h / 2]);
    await rest();
    assert.match((await says()).at(-1), /^Moving 100 things/);
    return Math.round(middle);
  };
  await give("paste", 0, { "text/plain": Array.from({ length: 100 }, (_, i) => `https://example.net/${i}`).join("\n") });
  await page.keyboard.press("9");
  await rest();
  const plain = await pull((await sheets()).at(-20).id);
  await undo();
  await undo();
  await give("paste", 0, { png: 100 });
  await page.getByText("100 of 100 pictures are here.").waitFor({ timeout: 60_000 });
  await page.keyboard.press("9");
  await rest();
  const ids = (await made("picture")).map((s) => s.id);
  await until(async () => (await page.locator(".whole img:not([hidden])").count()) === 100);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  const middle = await pull(ids[44]);
  console.log("a hundred pictures:", middle, "ms, cards:", plain, "ms");
  assert.ok(middle < plain * 1.5 + 10, `${middle} ms, ${plain} ms`);
});
