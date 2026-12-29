// Web pages in views of their own, as a plugin with the power "web" shows them. The views themselves are only in the real window.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors;
beforeEach(async () => {
  context = await app.context();
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(app.url, { timeout: 30_000 });
  await page.locator(".row").first().waitFor();
});
afterEach(async () => {
  assert.deepEqual(errors, []);
  await context.close();
});
const allow = (id) => page.evaluate((id) => minna.allow(id, "1"), id);
const go = (to) => page.evaluate((to) => minna.go(to), to);
const until = (what, arg) => page.waitForFunction(what, arg);

test("a web page: it is put where its place is, moves as a picture, and gives way to what Minna asks", async () => {
  await allow("web-page");
  await go("form:web");
  const done = (what) => page.evaluate((what) => computer.web.filter(([w]) => w === what).map(([, arg]) => arg), what);
  const address = page.getByLabel("Address");
  await address.fill("a.test/one");
  await address.press("Enter");
  await until(() => computer.web.some(([what]) => what === "show"));
  assert.deepEqual(await done("open"), ["https://a.test/one"]);
  const spot = (await done("place")).at(-1)[0], place = await page.locator(".web-page-place").boundingBox();
  for (const side of ["x", "y", "width", "height"]) assert.ok(Math.abs(spot[side] - place[side]) < 1, side);
  const says = (...all) => page.evaluate((all) => computer.happens("https://a.test/one", ...all), all);
  await says(["address", { url: "https://a.test/<b>two</b>", back: true, forward: false }], ["loading", { on: false, ok: false }]);
  await until(() => document.querySelector(".web-page input").value === "https://a.test/<b>two</b>");
  await page.getByText("The page could not be shown.").waitFor();
  await page.getByRole("button", { name: "‹" }).click();
  await until(() => computer.web.some(([what]) => what === "back"));
  await says(["new", { id: "other", url: "https://a.test/three" }]);
  await until(() => computer.web.some(([what, arg]) => what === "go" && arg === "https://a.test/three"));
  // The window is made smaller: a picture meanwhile, and then the view again in its new place.
  const { width, height } = page.viewportSize();
  await page.setViewportSize({ width: width - 200, height });
  await until(() => computer.web.filter(([what]) => what === "show").length === 2);
  assert.equal((await done("hide")).length, 1);
  assert.notDeepEqual((await done("place")).at(-1)[0], spot);
  await page.evaluate(() => minna.run("settings"));
  await until(() => computer.web.some(([what, on]) => what === "cover" && on));
  await page.keyboard.press("Escape");
  await until(() => computer.web.filter(([what]) => what === "cover").at(-1)[1] === false);
});

test("a web page: whatever Minna lays over it is free of it", async () => {
  await allow("web-page");
  await go("form:web");
  await page.getByLabel("Address").fill("a.test/one");
  await page.getByLabel("Address").press("Enter");
  await until(() => computer.web.some(([what]) => what === "show"));
  /** What is seen of the view, and what it was put in. */
  const seen = () => page.evaluate(() => { const { cut } = computer.web.findLast(([what]) => what === "place")[1][0]; return { ...cut, right: cut.x + cut.width, bottom: cut.y + cut.height, all: cut.width * cut.height }; });
  const whole = await seen();
  assert.ok(whole.all > 50_000, JSON.stringify(whole));
  async function back(name) {
    for (let i = 0; i < 60 && Math.abs((await seen()).all - whole.all) > 1; i++) await page.waitForTimeout(100);
    assert.ok(Math.abs((await seen()).all - whole.all) < 2, `after ${name}: ${JSON.stringify([whole, await seen()])}`);
  }
  /** `open` lays something there, `close` takes it away. */
  async function free(name, open, over, close) {
    await open();
    await page.locator(over).first().waitFor();
    await page.waitForTimeout(700); // it may come gliding
    const it = await page.locator(over).first().boundingBox(), left = await seen();
    const meets = left.all > 0 && left.x < it.x + it.width - 1 && it.x < left.right - 1 && left.y < it.y + it.height - 1 && it.y < left.bottom - 1;
    assert.ok(!meets, `${name}: ${JSON.stringify([it, left])}`);
    assert.ok(left.all < whole.all - 1, `${name} lies elsewhere: ${JSON.stringify([it, left])}`);
    await close();
    await back(name);
  }
  await free("a note beside", async () => { await page.locator("#find").fill("boiler"); await page.locator("#found .row").first().click(); }, "section.beside", async () => { for (let i = 0; i < 3; i++) await page.keyboard.press("Escape"); });
  await free("a message", () => page.evaluate(() => minna.say("Short words from Minna")), ".message", () => page.locator(".message").getByLabel("Close").click());
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.waitForTimeout(800);
  whole.all = (await seen()).all;
  await free("Make it yours", () => page.evaluate(() => minna.run("yours")), 'aside[aria-label="Make it yours"]', () => page.keyboard.press("Escape"));
  await page.setViewportSize({ width: 390, height: 800 });
  await page.waitForTimeout(800);
  whole.all = (await seen()).all;
  await free("the column on a phone", () => page.getByRole("button", { name: "Everything" }).click(), "aside:not([hidden])", () => page.keyboard.press("Escape"));
  // Anything of a plugin's that says so.
  await free("a plugin's own", () => page.evaluate(() => { const own = document.createElement("div"); own.className = "own-thing"; own.dataset.over = ""; own.style = "position:fixed;left:0;right:0;top:300px;height:80px;background:red"; document.body.append(own); }), ".own-thing", () => page.evaluate(() => document.querySelector(".own-thing").remove()));
});

test("what sites remember can be forgotten, also when the plugin is off", async () => {
  await allow("web-page");
  await page.evaluate(() => minna.run("settings"));
  const its = page.locator("#plugin-web-page"), forgotten = () => page.evaluate(() => computer.web.filter(([what]) => what === "forget all").map(([, id]) => id));
  await its.getByRole("button", { name: "Forget what its pages remember" }).click();
  await page.getByText(/^What the pages of .* remembered is gone\.$/).waitFor();
  await its.getByRole("button", { name: "Turn off" }).click();
  await its.getByRole("button", { name: "Turn on" }).waitFor();
  await its.getByRole("button", { name: "Forget what its pages remember" }).click();
  assert.deepEqual(await forgotten(), ["web-page", "web-page"]);
  assert.equal(await page.getByRole("button", { name: "Forget what its pages remember" }).count(), 1);
});
