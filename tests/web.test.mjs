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
