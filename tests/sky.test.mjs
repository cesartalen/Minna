// The notes as a sky in 3D, in the example "sky".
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
  await page.addInitScript(() => {
    // How often something is drawn, and by which cards.
    window.drawn = 0;
    window.cards = [];
    const { drawArrays } = WebGL2RenderingContext.prototype, { getContext } = HTMLCanvasElement.prototype;
    WebGL2RenderingContext.prototype.drawArrays = function (...all) { window.drawn++; return drawArrays.apply(this, all); };
    HTMLCanvasElement.prototype.getContext = function (kind, ...more) { const it = getContext.call(this, kind, ...more); if (kind === "webgl2" && it && !window.cards.includes(it)) window.cards.push(it); return it; };
  });
  await page.goto(app.url, { timeout: 30_000 });
  await page.waitForFunction(() => window.minna?.notes.all.length && document.querySelector("[data-leaf]"));
  await page.evaluate(() => minna.allow("sky", "1"));
  await page.waitForFunction(() => minna.list("form").some((f) => f.id === "sky"));
}
beforeEach(() => start());
afterEach(async () => {
  assert.deepEqual(errors, []);
  await context.close();
  context = undefined;
});
const until = (what, arg) => page.waitForFunction(what, arg);
const shot = async (name) => process.env.SHOTS && (await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }));
/** Nothing is drawn any more. */
async function still() {
  for (let was = -1, same = 0, i = 0; i < 80; i++) {
    const now = await page.evaluate(() => window.drawn);
    same = now && now === was ? same + 1 : 0;
    if (same === 3) return now;
    was = now;
    await page.waitForTimeout(150);
  }
  throw new Error("it goes on drawing");
}
async function go() {
  await page.evaluate(() => minna.go("form:sky"));
  await page.locator(".sky canvas").waitFor();
  await still();
}
/** How many dots of the picture are not as its corner. */
const ink = async () => {
  const png = (await page.locator(".sky").screenshot()).toString("base64");
  return page.evaluate(async (png) => {
    const image = Object.assign(new Image(), { src: `data:image/png;base64,${png}` });
    await image.decode();
    const c = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }), x = c.getContext("2d");
    x.drawImage(image, 0, 0);
    const { data } = x.getImageData(8, 8, c.width - 16, c.height - 16); // without the frame that shows where the keyboard is
    let n = 0;
    for (let i = 0; i < data.length; i += 4) n += Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]) > 60;
    return n;
  }, png);
};

test("the notes are stars that one turns to and opens, by hand and by key, and nothing is drawn when nothing moves", async () => {
  await go();
  assert.ok((await ink()) > 200, `${await ink()}`);
  await shot("sky");
  const box = await page.locator(".sky").boundingBox(), [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.keyboard.press("PageDown");
  await still();
  const title = await page.locator(".sky-one").textContent();
  await page.locator(".sky-said", { hasText: title }).waitFor({ state: "attached" });
  await shot("sky-near");
  // Also when one was in the middle of them all.
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, -3000);
  await page.mouse.move(box.x + 12, box.y + 12);
  await page.keyboard.press("PageUp");
  await page.keyboard.press("PageDown");
  await still();
  assert.equal(await page.locator(".sky-one").textContent(), title);
  // It is in the middle now, so a press there opens it.
  await page.mouse.click(x, y);
  await page.locator("section.beside").waitFor();
  assert.ok((await page.locator("section.beside").innerText()).includes(title.slice(0, 20)));
  await page.evaluate(() => minna.run("close-note"));
  // Turned by hand, it goes on a little and comes to rest. Where one was is kept.
  await page.mouse.move(x + 100, y + 100);
  await page.mouse.down();
  await page.mouse.move(x + 260, y + 130, { steps: 6 });
  await page.mouse.up();
  await still();
  const turn = await page.waitForFunction(() => minna.app.remembered["sky/view"]).then(() => page.evaluate(() => minna.app.remembered["sky/view"].turn));
  await page.locator(".sky").focus();
  await page.keyboard.press("ArrowLeft");
  await until((turn) => Math.abs(minna.app.remembered["sky/view"].turn - turn) > 0.1, turn);
  const at = await still();
  await page.waitForTimeout(600);
  assert.equal(await page.evaluate(() => window.drawn), at);
});

test("five thousand notes, and a note that comes meanwhile takes no press away", async () => {
  await page.evaluate(() => {
    const { all, of } = minna.notes, parts = minna.notes.parts;
    let many = Array.from({ length: 5000 }, (_, i) => ({ ...all[0], id: `Far/${i}`, title: `Star ${i}`, words: i % 900, near: i % 3 ? [`Far/${(i * 7) % 5000}`] : [] }));
    Object.defineProperty(minna.notes, "all", { get: () => many, configurable: true });
    minna.notes.of = (id) => many.filter((_, i) => i % parts.length === parts.findIndex((p) => p.id === id));
  });
  const from = Date.now();
  await go();
  await page.locator('.sky[aria-label^="Sky with 5000 notes"]').waitFor();
  assert.ok(Date.now() - from < 6000, `${Date.now() - from}`);
  await shot("sky-many");
  const slow = await page.evaluate(async () => {
    const box = document.querySelector(".sky"), r = box.getBoundingClientRect(), times = [];
    box.setPointerCapture = () => {};
    const send = (type, i) => box.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, clientX: r.x + 200 + i * 4, clientY: r.y + 200, button: type === "pointermove" ? -1 : 0 }));
    send("pointerdown", 0);
    for (let i = 1; i < 30; i++) { const now = performance.now(); send("pointermove", i); await new Promise(requestAnimationFrame); times.push(performance.now() - now); }
    send("pointerup", 30);
    return times.sort((a, b) => a - b)[15];
  });
  assert.ok(slow < 60, `${slow} ms for a picture`);
});

test("a card that is lost comes back, or is asked for again, and nothing is left when it closes", async () => {
  await go();
  const before = await ink();
  await page.evaluate(() => { const gl = window.cards.at(-1); window.back = gl.getExtension("WEBGL_lose_context"); window.back.loseContext(); });
  await page.getByText("The picture was lost").waitFor();
  await page.evaluate(() => window.back.restoreContext());
  await page.getByText("The picture was lost").waitFor({ state: "hidden" });
  await still();
  assert.ok(Math.abs((await ink()) - before) < before * 0.1);
  // This time it does not come back by itself.
  await page.evaluate(() => window.back.loseContext());
  await page.getByRole("button", { name: "Draw it again" }).click();
  await still();
  assert.ok(Math.abs((await ink()) - before) < before * 0.1);
  assert.equal(await page.locator(".sky canvas").count(), 1);
  // Opened and closed more often than there is room for cards.
  for (let i = 0; i < 20; i++) {
    await page.evaluate(() => minna.go("today"));
    await page.locator(".sky").waitFor({ state: "detached" });
    await page.evaluate(() => minna.go("form:sky"));
    await page.locator(".sky canvas").waitFor();
  }
  await still();
  assert.ok((await ink()) > before * 0.5);
  await page.evaluate(() => minna.go("today"));
  await page.locator(".sky").waitFor({ state: "detached" });
  await until(() => window.cards.every((gl) => gl.isContextLost()));
  const at = await page.evaluate(() => window.drawn);
  await page.evaluate(() => minna.core.create("The house", "# New"));
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => window.drawn), at);
});

test("with less motion it is there at once, on a phone, in the dark, turned by two fingers", async () => {
  await start({ viewport: { width: 390, height: 780 }, hasTouch: true, reducedMotion: "reduce", colorScheme: "dark" });
  await go();
  const from = await page.evaluate(() => window.drawn);
  await page.locator(".sky").focus();
  await page.keyboard.press("PageDown");
  await still();
  // Lines and stars: two calls for each picture, and a picture or two more for what hears of it.
  assert.ok((await page.evaluate(() => window.drawn)) - from <= 6, `${(await page.evaluate(() => window.drawn)) - from}`);
  await shot("sky-phone");
  const cdp = await context.newCDPSession(page), box = await page.locator(".sky").boundingBox(), [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const fingers = (type, by) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: by ? [{ x: x - by, y, id: 0 }, { x: x + by, y, id: 1 }] : [] });
  const far = () => page.evaluate(() => minna.app.remembered["sky/view"]?.far);
  await until(() => minna.app.remembered["sky/view"]);
  const was = await far();
  await fingers("touchStart", 40);
  for (let by = 50; by <= 80; by += 10) await fingers("touchMove", by);
  await fingers("touchEnd");
  await until((was) => Math.abs(minna.app.remembered["sky/view"].far / was - 0.5) < 0.05, was);
});
