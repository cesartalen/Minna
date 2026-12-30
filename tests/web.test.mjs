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

/** Puts pages on Today, and gives the ids of their sheets. */
const pages = (urls, layout) => page.evaluate(([urls, layout]) => {
  minna.changePage("Pages", (p) => {
    p.layout = layout;
    p.root = { t: "row", size: urls.map(() => 1 / urls.length), kids: urls.map((address, i) => ({ t: "leaf", id: `leaf${i}`, on: 0, tabs: [{ id: `page${i}`, form: "web", data: { address } }] })) };
  });
}, [urls, layout]);
const tabs = () => page.evaluate(() => (minna.openPage().root.kids ?? [minna.openPage().root]).flatMap((k) => k.tabs));
const web = (what) => page.evaluate((what) => computer.web.filter(([w]) => w === what).map(([, arg]) => arg), what);

test("the browser: an address, a search, words in the page, and what the site says of itself", async () => {
  await allow("browser");
  await go("form:web");
  const field = page.getByLabel("Address, or what to search for");
  await field.fill("a.test/one");
  await field.press("Enter");
  await until(() => computer.web.some(([what]) => what === "show"));
  assert.deepEqual(await web("open"), ["https://a.test/one"]);
  await page.evaluate(() => computer.happens("https://a.test/one", ["title", "<b>One</b>"], ["address", { url: "https://www.a.test/one/", back: true, forward: false }], ["loading", { on: false, ok: true }]));
  await until(() => document.querySelector(".browser input").value === "a.test/one");
  assert.equal(await page.locator(".browser b").count(), 0);
  await page.locator(".browser-back").click();
  await until(() => computer.web.some(([what]) => what === "back"));
  await page.evaluate(() => computer.happens("https://a.test/one", ["key", "Ctrl f"]));
  const find = page.getByLabel("Find in the page");
  await find.fill("bread");
  await page.evaluate(() => computer.happens("https://a.test/one", ["found", { at: 2, count: 7 }]));
  await page.getByText("2 of 7").waitFor();
  assert.equal((await web("find")).at(-1), "bread");
  await find.press("Escape");
  await field.fill("rye bread");
  await field.press("Enter");
  await until(() => computer.web.some(([what, arg]) => what === "go" && arg === "https://duckduckgo.com/?q=rye%20bread"));
});

test("the browser: a link lies beside the page it came from, with a line between, and only a few pages are alive", async () => {
  await page.evaluate(() => minna.allow("browser", "1"));
  await pages(["https://a.test/0", "https://a.test/1"], "free");
  await until(() => computer.web.filter(([what]) => what === "show").length === 2);
  assert.ok((await web("links")).every((way) => way === "beside"));
  await page.evaluate(() => computer.happens("https://a.test/0", ["new", { id: "other", url: "https://a.test/link" }]));
  await until(() => minna.openPage().root.kids.length === 3 && !!document.querySelector(".ways path, .ways line"));
  const all = await tabs(), made = all.find((s) => s.from);
  assert.deepEqual([made.from, made.data.address], ["page0", "https://a.test/link"]);
  const boxes = await page.evaluate(() => Object.values(minna.openPage().data.free.at));
  assert.equal(boxes.length, 3);
  for (const a of boxes) for (const c of boxes) assert.ok(a === c || a.x >= c.x + c.w || c.x >= a.x + a.w || a.y >= c.y + c.h || c.y >= a.y + a.h, JSON.stringify(boxes));
  // Only this page opens its links in the same card, and that is kept with it.
  await page.locator('[data-leaf="leaf1"] .browser-beside').evaluate((button) => button.click());
  await until(() => minna.openPage().root.kids.flatMap((k) => k.tabs).find((s) => s.id === "page1").data.links === "here");
  assert.equal((await web("links")).at(-1), "here");
  // Nine pages in sight, and five of them may be alive. Two had another address, as when an agent writes one there.
  const nine = Array.from({ length: 9 }, (_, i) => `https://b.test/${i}`);
  await page.setViewportSize({ width: 1900, height: 1300 });
  await pages(nine, "free");
  await until(() => computer.web.some(([what, arg]) => what === "go" && arg === "https://b.test/1") && computer.pages() === 5);
  await page.waitForTimeout(1500);
  assert.equal(await page.evaluate(() => computer.pages()), 5);
});

const says = (url, ...all) => page.evaluate(([url, all]) => computer.happens(url, ...all), [url, all]);
const address = (url) => ["address", { url, back: false, forward: false }];
const at = async () => (await tabs()).filter((s) => s.form === "web").map((s) => s.data?.address);
/** One page on a wall, and it has loaded. */
async function one(url = "https://a.test/0") {
  await page.evaluate(() => minna.allow("browser", "1"));
  await pages([url], "free");
  await until(() => computer.web.some(([what]) => what === "show"));
  await says(url, address(url), ["loading", { on: false, ok: true }]);
}

test("the browser: an address is kept although the title never rests", async () => {
  await one();
  await says("https://a.test/0", address("https://a.test/new"));
  for (let i = 0; i < 14; i++) {
    await says("https://a.test/0", ["title", `Left ${i}`]);
    await page.waitForTimeout(300);
  }
  assert.deepEqual(await at(), ["https://a.test/new"]);
});

test("the browser: a new address is kept when it is turned off at once, and one that is too long never", async () => {
  await one();
  await says("https://a.test/0", address(`https://a.test/${"x".repeat(2000)}`));
  await page.waitForTimeout(1000);
  assert.deepEqual(await at(), ["https://a.test/0"]);
  await says("https://a.test/0", address("https://a.test/last"));
  await until(() => document.querySelector(".browser input").value === "a.test/last");
  await page.evaluate(() => minna.run("settings"));
  await page.locator("#plugin-browser").getByRole("button", { name: "Turn off" }).click();
  await until(() => !document.querySelector(".browser"));
  assert.deepEqual(await at(), ["https://a.test/last"]);
});

test("the browser: nothing before an @ hides where a page is, whoever gives the address, and only the web is opened", async () => {
  await one("http://www.bank.test:sign-in@a.test/");
  const field = page.getByLabel("Address, or what to search for");
  assert.deepEqual(await web("open"), ["http://a.test/"]);
  assert.equal(await field.inputValue(), "http://a.test"); // and that nobody keeps it safe on its way
  await says("http://a.test/", address("https://www.bank.test:sign-in@a.test/two"));
  await until(() => document.querySelector(".browser input").value === "a.test/two");
  await field.fill("https://me:secret@a.test/three");
  await field.press("Enter");
  await until(() => computer.web.some(([what]) => what === "go"));
  assert.equal((await web("go")).at(-1), "https://a.test/three");
  await page.waitForTimeout(1000);
  assert.deepEqual(await at(), ["https://a.test/three"]);
  // As an agent may write it.
  await pages(["javascript:alert(1)"], "free");
  await page.waitForTimeout(500);
  assert.equal(await page.locator('.browser-out[href^="javascript"]').count(), 0);
  assert.equal((await web("open")).length, 1);
});

test("the browser: a window that its page closes takes its card along, but not where somebody has gone on in it", async () => {
  await one();
  for (const id of ["one", "two"]) {
    await says("https://a.test/0", ["new", { id, url: `https://a.test/${id}` }]);
    await until(() => document.querySelectorAll(".browser").length === 2);
    if (id === "two") {
      const field = page.getByLabel("Address, or what to search for").last();
      await field.fill("b.test/mine");
      await field.press("Enter");
      await until(() => computer.web.some(([what, arg]) => what === "go" && arg === "https://b.test/mine"));
    }
    await says(`https://a.test/${id}`, ["closed", ""]);
    await page.waitForTimeout(1000);
    assert.equal((await tabs()).length, id === "one" ? 1 : 2, id);
  }
});
