// Web pages in views of their own, as a plugin with the power "web" shows them. The views themselves are only in the real window.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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

test("the browser: pages in sight that have been seen before wake by themselves, as many as may be alive", async () => {
  await page.evaluate(() => new Promise((ok) => {
    const store = indexedDB.open("browser-pages", 1);
    store.onupgradeneeded = () => store.result.createObjectStore("pictures");
    store.onsuccess = () => {
      const all = store.result.transaction("pictures", "readwrite");
      for (let i = 0; i < 9; i++) all.objectStore("pictures").put({ picture: "data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=", at: Date.now() }, `page${i}`);
      all.oncomplete = () => (store.result.close(), ok());
    };
  }));
  await page.setViewportSize({ width: 1900, height: 1300 });
  await page.evaluate(() => minna.allow("browser", "1"));
  await pages(Array.from({ length: 9 }, (_, i) => `https://b.test/${i}`), "free");
  await until(() => computer.pages() === 5);
  await page.waitForTimeout(1500);
  assert.equal(await page.evaluate(() => computer.pages()), 5);
  assert.equal((await web("open")).length, 5, "none of them comes and goes");
});

test("the browser: only the pictures of pages that are somewhere are read at the start, one that comes back has its own, and very old ones go", async () => {
  await page.evaluate(() => new Promise((ok) => {
    const store = indexedDB.open("browser-pages", 1);
    store.onupgradeneeded = () => store.result.createObjectStore("pictures");
    store.onsuccess = () => {
      const all = store.result.transaction("pictures", "readwrite"), put = (id, days) => all.objectStore("pictures").put({ picture: `data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=#${id}`, at: Date.now() - days * 864e5 }, id);
      put("page0", 100), put("page1", 10), put("old", 100);
      all.oncomplete = () => (store.result.close(), ok());
    };
  }));
  // What is read, and in which order.
  await page.evaluate(() => {
    window.read = [];
    const { get, getAll } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.get = function (id) { return window.read.push(id), get.call(this, id); };
    IDBObjectStore.prototype.getAll = function (...all) { return window.read.push("all"), getAll.apply(this, all); };
  });
  const ids = () => page.evaluate(() => new Promise((ok) => {
    const store = indexedDB.open("browser-pages", 1);
    store.onsuccess = () => (store.result.transaction("pictures").objectStore("pictures").getAllKeys().onsuccess = (e) => (store.result.close(), ok(e.target.result.join())));
  }));
  await pages(["https://a.test/0"], "free");
  await page.evaluate(() => minna.allow("browser", "1"));
  for (let i = 0; (await ids()) !== "page0,page1"; i++) assert.ok(i < 50, await ids()), await page.waitForTimeout(100);
  const read = await page.evaluate(() => window.read);
  assert.ok(!read.includes("all") && read[0] === "page0", read.join());
  // It comes back, and its picture is there although no page can be opened.
  await page.evaluate(() => (minna.core.webOpen = () => new Promise(() => {})));
  await pages(["https://a.test/0", "https://a.test/1"], "free");
  await until(() => document.querySelector('.browser-place img[src$="#page1"]'));
});

const SHOTS = process.env.SHOTS;
const shot = (name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const says = (url, ...all) => page.evaluate(([url, all]) => computer.happens(url, ...all), [url, all]);
const address = (url) => ["address", { url, back: false, forward: false }];
const addresses = async () => (await tabs()).filter((s) => s.form === "web").map((s) => s.data?.address);
/** One page on a wall, and it has loaded. */
async function one(url = "https://a.test/0") {
  await page.evaluate(() => minna.allow("browser", "1"));
  await pages([url], "free");
  await until(() => computer.web.some(([what]) => what === "show"));
  await says(url, address(url), ["loading", { on: false, ok: true }]);
}

test("the browser: a page goes along when its card fills the page and comes back, also in a hurry", async () => {
  await one();
  const fill = () => page.locator("[data-leaf]").getByRole("button", { name: "Fill the page" }).first().click(), back = () => page.keyboard.press("Escape");
  /** It is seen in the whole of the card's place, with nothing cut away. */
  const follows = (wide) => until((wide) => {
    const r = [...document.querySelectorAll(".browser-place")].at(-1).getBoundingClientRect(), last = computer.web.findLast(([what]) => what === "place")[1][0];
    return (r.width > 1000) === wide && last.cut && ["x", "y", "width", "height"].every((k) => Math.abs(last.cut[k] - r[k]) < 2 && Math.abs(last[k] - r[k]) < 2);
  }, wide);
  await fill();
  await follows(true);
  await back();
  await follows(false);
  for (let i = 0; i < 4; i++) {
    await page.evaluate(() => minna.run("fill", document.querySelector("[data-leaf]:has(.browser)").dataset.leaf));
    await page.waitForTimeout(80);
    await back();
    await page.waitForTimeout(80);
  }
  await page.waitForTimeout(1200);
  await follows(false);
  await fill();
  await follows(true);
  assert.equal((await web("open")).length, 1, "it was never made anew");
});

test("the browser: the wheel over a page that somebody has pressed does not move the wall, however long it takes to come", async () => {
  await page.evaluate(() => minna.allow("browser", "1"));
  await pages(["https://slow.test/0", "https://slow.test/1"], "free");
  await until(() => computer.web.filter(([what]) => what === "open").length === 2);
  const place = page.locator('[data-leaf="leaf0"] .browser-place'), at = async () => (await place.boundingBox()).y;
  await place.click({ position: { x: 60, y: 60 } });
  // As when the site has not answered.
  const was = await at();
  await page.mouse.wheel(0, 90);
  await page.waitForTimeout(300);
  assert.equal(await at(), was);
});

test("the browser: chosen words, a link and an address that is written come into the frame that one reads in", async () => {
  await page.evaluate(() => minna.allow("browser", "1"));
  await pages(["https://a.test/0", "https://b.test/1"], "free");
  await until(() => computer.web.filter(([what]) => what === "show").length === 2);
  await page.evaluate(() => minna.changePage("Frames", (p) => (p.data.free = {
    at: { leaf0: { x: 24, y: 24, w: 560, h: 420, z: 1 }, leaf1: { x: 700, y: 24, w: 560, h: 420, z: 2 } },
    areas: [{ id: "k", name: "Food", x: 0, y: 0, w: 608, h: 468, has: ["leaf0"] }, { id: "m", name: "Days", x: 676, y: 0, w: 608, h: 468, has: ["leaf1"] }],
  })));
  await page.waitForTimeout(700);
  await page.evaluate(() => (computer.words.chosen = { html: "<p>Fish soup.</p>", plain: "Fish soup.", title: "Food" }));
  await says("https://a.test/0", address("https://a.test/0"), ["loading", { on: false, ok: true }], ["chosen", true]);
  await page.locator('[data-leaf="leaf0"]').getByRole("button", { name: "Put what is chosen beside the page (Ctrl Shift S)" }).click();
  const food = (n) => until((n) => minna.openPage().data.free.areas.find((a) => a.id === "k").has.length === n, n);
  await food(2);
  const quote = () => page.evaluate(() => { const { root, data } = minna.openPage(), all = (n) => (n.t === "leaf" ? [n] : n.kids.flatMap(all)); const { w, h } = data.free.at[all(root).findLast((l) => l.tabs[0].note).id]; return [w, h]; });
  assert.deepEqual(await quote(), [400, 340], "as small as a note one begins on the wall");
  await says("https://a.test/0", ["new", { id: "other", url: "https://a.test/link" }]);
  await food(3);
  const now = await page.evaluate(() => minna.openPage().data.free);
  assert.deepEqual([now.at.leaf0.x, now.at.leaf0.y], [24, 24], "the page that is read has not moved");
  assert.deepEqual(now.areas[1].has, ["leaf1"]);
  // Written while one looks at it.
  await page.evaluate(() => { const { x, y, w, h } = minna.openPage().data.free.areas[0]; minna.remember("wall", { [minna.app.page]: { x: x + w / 2 - 300, y: y + h / 2 - 200, zoom: 1.5 } }); });
  await page.reload();
  await page.locator('[data-leaf="leaf0"]').waitFor();
  await page.waitForTimeout(700);
  await page.evaluate(() => minna.run("put", JSON.stringify({ form: "web", data: { address: "https://c.test/written" } })));
  await food(4);
  await shot("web-frame");
});

test("the browser: an address is kept although the title never rests", async () => {
  await one();
  await says("https://a.test/0", address("https://a.test/new"));
  for (let i = 0; i < 14; i++) {
    await says("https://a.test/0", ["title", `Left ${i}`]);
    await page.waitForTimeout(300);
  }
  assert.deepEqual(await addresses(), ["https://a.test/new"]);
});

test("the browser: a new address is kept when it is turned off at once, and one that is too long never", async () => {
  await one();
  await says("https://a.test/0", address(`https://a.test/${"x".repeat(2000)}`));
  await page.waitForTimeout(1000);
  assert.deepEqual(await addresses(), ["https://a.test/0"]);
  await says("https://a.test/0", address("https://a.test/last"));
  await until(() => document.querySelector(".browser input").value === "a.test/last");
  await page.evaluate(() => minna.run("settings"));
  await page.locator("#plugin-browser").getByRole("button", { name: "Turn off" }).click();
  await until(() => !document.querySelector(".browser"));
  assert.deepEqual(await addresses(), ["https://a.test/last"]);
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
  assert.deepEqual(await addresses(), ["https://a.test/three"]);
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

const FRONT = /^---[^]*?\n---\n/;
/** What a page on the web may hold, and what it would like to be more than words. */
const HTML = `<article><h1>Tram &lt;28&gt;</h1><p>Runs <b>uphill</b>, see <a href="https://a.test/map">the map</a> or <a href="javascript:alert(1)">this</a>.</p>
<p>Q: Who are you?</p><p>A: Nobody.</p><p>one :: two</p><ul><li>Q: again</li><li>A: no</li></ul><p>&lt;img src=x onerror=alert(1)&gt; and &lt;b&gt; <code>&lt;i&gt;</code> \` &lt;u&gt; \` [[Diary/2026-12-20]] ![x](https://a.test/x.png)</p>
<pre>a :: b\nQ: code</pre><script>alert(1)</script><img src="https://a.test/spy.png" alt="spy"></article>`;

test("the browser: a page becomes a note in one press and one step, and nothing in it is more than words", async () => {
  await one("https://a.test/tram");
  await page.evaluate((html) => (computer.words.page = { html, plain: "", url: "https://me:SECRET@a.test/tram", title: "Tram <28> [x](javascript:1) a :: b" }), HTML);
  await says("https://a.test/tram", ["title", "Tram <28> [x](javascript:1) a :: b"]);
  await until(() => document.querySelector("[data-leaf]").innerText.includes("Tram <28>"));
  const [had, steps] = await page.evaluate(() => [minna.notes.all.length, minna.app.steps.length]);
  await page.locator("[data-leaf]").first().hover();
  await page.getByRole("button", { name: "Save the page as a note (Ctrl S)" }).click();
  await page.locator(".message", { hasText: "is a note now" }).waitFor();
  assert.deepEqual(await page.evaluate(() => [minna.notes.all.length, minna.app.steps.length]), [had + 1, steps + 1]);
  const { folder, text } = await page.evaluate(async () => {
    const { id, folder } = minna.notes.all.find((n) => n.title.includes("28"));
    return { folder, text: (await minna.core.read([id]))[0].text };
  }).then((n) => ({ ...n, text: n.text.replace(FRONT, "") }));
  assert.equal(folder, "inbox");
  assert.match(text, /^# Tram \\<28\\> .*\n\n\[a\.test\/tram\]\(https:\/\/a\.test\/tram\)\n\n!\[Picture of the page\]\(\.\.\/pictures\/[^)]+\)\n\nRuns \*\*uphill\*\*, see \[the map\]\(https:\/\/a\.test\/map\) or this\.\n/);
  assert.doesNotMatch(text, /[^\\]<img|spy|alert\(1\)<|[^\\]\]\(javascript/);
  assert.ok(text.includes("and \\<b> `<i>` \\` \\<u> \\`"), text);
  assert.match(text, /```\na :: b\nQ: code\n```/);
  // As a person sees it.
  await page.locator(".message").getByRole("button", { name: "Open" }).click();
  await until(() => document.body.innerText.includes("<img src=x onerror=alert(1)>"));
  await shot("web-note");
  await page.keyboard.press("Escape");
  await page.evaluate(() => minna.run("undo"));
  await until((had) => minna.notes.all.length === had, had);
});

test("the browser: what is chosen lies beside its page as a note, and only when somebody asks", async () => {
  await one("https://a.test/tram");
  const button = page.getByRole("button", { name: "Put what is chosen beside the page (Ctrl Shift S)" });
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.waitForTimeout(500);
  await page.evaluate(() => (computer.words.chosen = { html: "<p>It runs <i>uphill</i>.</p><p>Every day.</p>", plain: "It runs uphill.\n\nEvery day.", title: "Tram" }));
  assert.equal(await button.count(), 0);
  const was = await page.evaluate(() => JSON.stringify(minna.app.arrangement));
  const had = await page.evaluate(() => minna.notes.all.length);
  await says("https://a.test/tram", ["title", "Tram"], ["chosen", true]);
  await button.waitFor();
  await page.waitForTimeout(1500);
  assert.equal(await page.evaluate(() => minna.notes.all.length), had, "a page does nothing by itself");
  assert.equal((await web("read")).length, 0);
  const wall = await page.evaluate(() => JSON.stringify(minna.app.remembered.wall));
  await button.evaluate((b) => [1, 2, 3].forEach(() => b.click()));
  await until(() => document.querySelectorAll("[data-leaf]").length === 2);
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => minna.notes.all.length), had + 1, "pressed three times quickly it is one note");
  const [sheet] = (await tabs()).filter((s) => s.form === "note");
  assert.equal((await page.evaluate((id) => minna.core.read([id]), sheet.note))[0].text.replace(FRONT, ""), "It runs *uphill*.\n\nEvery day.\n\n[Tram](https://a.test/tram)\n");
  assert.equal(await page.evaluate((id) => minna.notes.all.find((n) => n.id === id).title, sheet.note), "It runs uphill.");
  assert.equal(sheet.from, (await tabs()).find((s) => s.form === "web").id);
  await page.waitForTimeout(300);
  await shot("web-chosen");
  // Whoever reads goes on reading: the wall stands still, and the message leads to the note.
  assert.equal(await page.evaluate(() => JSON.stringify(minna.app.remembered.wall)), wall);
  assert.equal(await page.evaluate((id) => document.activeElement.closest("[data-leaf]") === document.querySelectorAll("[data-leaf]")[1], sheet.id), false);
  await page.locator(".message", { hasText: "beside the page" }).getByRole("button", { name: "Show" }).click();
  await until((was) => JSON.stringify(minna.app.remembered.wall) !== was, wall);
  await page.waitForTimeout(400);
  const [note, box] = await page.evaluate(() => [[...document.querySelectorAll("[data-leaf]")].find((l) => l.innerText.includes("uphill")), document.querySelector(".stage")].map((e) => e.getBoundingClientRect().toJSON()));
  assert.ok(note.left >= box.left - 1 && note.right <= box.right + 1, JSON.stringify([note, box]));
  // One step for both, and the keys do the same.
  await page.evaluate(() => minna.run("undo"));
  await until((had) => minna.notes.all.length === had && document.querySelectorAll("[data-leaf]").length === 1, had);
  assert.equal(await page.evaluate(() => JSON.stringify(minna.app.arrangement).replace(/"title":"Tram",?/, "")).then((s) => s.includes('"form":"note"')), was.includes('"form":"note"'));
  await says("https://a.test/tram", ["key", "Ctrl Shift s"]);
  await until(() => document.querySelectorAll("[data-leaf]").length === 2);
  // Another page: nothing is chosen in it.
  await says("https://a.test/tram", ["loading", { on: true }]);
  await until(() => document.querySelector(".browser-chosen").hidden);
});

test("a name of a page never shows what stands before an @", async () => {
  await pages(["http://www.bank.test:SECRET@a.test/x", "https://www.b.test/y@z"], "free");
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("[data-leaf]")].map((l) => l.innerText.split("\n")[0])), ["a.test/x", "b.test/y@z"]);
  assert.equal(await page.evaluate(() => document.body.innerText.includes("SECRET")), false);
});

/** Saves the page that is open, when it says `html`. Gives what Minna said, and the text of the note. */
async function kept(html) {
  const had = await page.evaluate((html) => {
    computer.words.page = { html, plain: "", title: "Tram" };
    const ids = minna.notes.all.map((n) => n.id);
    document.querySelector(".browser-note").click();
    return ids;
  }, html);
  await page.waitForFunction((had) => minna.notes.all.some((n) => !had.includes(n.id)), had, { timeout: 90_000 });
  const text = await page.evaluate(async (had) => (await minna.core.read([minna.notes.all.find((n) => !had.includes(n.id)).id]))[0].text, had);
  return [(await page.locator(".message").last().innerText()).split("\n")[0], text.replace(FRONT, "")];
}
test("the browser: a name with _ in it is written whole, and stands once in the note", async () => {
  await one("https://a.test/tram");
  await says("https://a.test/tram", ["title", "__init__ in snake_case"]);
  const [, text] = await kept("<h1>__init__ in snake_case</h1><p>Good words</p>");
  assert.equal(text.match(/snake/g).length, 1, text);
  assert.match(text, /Good words/);
  await page.evaluate(() => (computer.words.chosen = { html: "<p>Set max_old_space now</p>", plain: "Set max_old_space now", title: "Tram" }));
  await says("https://a.test/tram", ["chosen", true]);
  await page.getByRole("button", { name: "Put what is chosen beside the page (Ctrl Shift S)" }).click();
  await until(() => minna.notes.all.some((n) => n.title === "Set max_old_space now"));
});

test("the browser: a page is kept with what there is of it, and what is missing is said", async () => {
  await one("https://a.test/tram");
  await says("https://a.test/tram", ["title", "Tram"]);
  assert.match((await kept(""))[0], /inbox, but without its words\./);
  await page.evaluate(() => (minna.core.savePicture = () => Promise.reject(new Error("the folder cannot be written in"))));
  const [said, text] = await kept("<p>Good words</p>");
  assert.match(said, /inbox, but without a picture\./);
  assert.match(text, /Good words/);
});

test("words from the web: hostile ones take no time, and are bounded", async () => {
  await one("https://a.test/tram");
  await says("https://a.test/tram", ["title", "Tram"]);
  let ticks = "";
  for (let i = 1; ticks.length < 100_000; i++) ticks += "`".repeat(i) + " x ";
  const sizes = [], from = Date.now();
  for (const html of [`<p>${ticks}</p>`, `<table>${`<tr>${"<td colspan=50 rowspan=50>padding x</td>".repeat(20)}</tr>`.repeat(300)}</table>`, `<table><tr>${"<td>a</td>".repeat(5000)}</tr>${"<tr><td>b</td></tr>".repeat(5000)}</table>`, `<p>${"<b>x</b><i>y</i>".repeat(9000)}</p>`, `<p>${"*".repeat(200_000)}</p>`]) {
    const at = Date.now();
    sizes.push([(await kept(html))[1].length, Date.now() - at]);
  }
  if (process.env.SHOTS) console.log("letters and ms", JSON.stringify(sizes));
  assert.match(await page.locator(".message").last().innerText(), /but without the last of its words\./);
  assert.ok(Date.now() - from < 120_000);
  assert.ok(sizes.every(([n]) => n > 1000 && n <= 200_300), JSON.stringify(sizes));
  assert.match((await kept("<p>one\u202e two\u{e0041}\u200b three</p>"))[1], /one two three\n/);
});

test("the words of a page: what is seen is there, and what is hidden is not", async () => {
  const script = await readFile("src-tauri/src/web.js", "utf8");
  const words = "Plain words that anybody can read. ".repeat(10);
  const read = async (html, dark) => {
    const page = await context.newPage();
    await page.emulateMedia({ colorScheme: dark ? "dark" : "light" });
    await page.setContent(`<article><p>${words}</p>${html}</article>`);
    const { html: got } = await page.evaluate(`(() => { ${script}; return minnaRead("page"); })()`);
    await page.close();
    return got.replaceAll(/<[^>]*>/g, " ").replaceAll(words, "PLAIN").split(/\s+/).filter(Boolean).join(" ");
  };
  const clip = "background-clip:text;-webkit-background-clip:text";
  assert.equal(await read(`<h2 style="background:linear-gradient(90deg,#f00,#00f);${clip};color:transparent">SEEN <b>too</b></h2>`), "PLAIN SEEN too");
  assert.equal(await read(`<h2 style="background:linear-gradient(90deg,#f00,#00f);${clip};-webkit-text-fill-color:transparent">SEEN</h2>`), "PLAIN SEEN");
  assert.equal(await read(`<h2 style="background:#fff;${clip};color:transparent">HIDDEN</h2>`), "PLAIN");
  assert.equal(await read(`<h2>History<span class="mw-editsection">[edit]</span></h2>`), "PLAIN History");
  assert.equal(await read(`<p style="color:#fff;-webkit-text-stroke:1px #000">SEEN</p>`), "PLAIN SEEN");
  assert.equal(await read(`<p style="color:transparent">HIDDEN</p><p style="color:#fff">HIDDEN</p><p style="-webkit-text-fill-color:#fff">HIDDEN</p>`), "PLAIN");
  // The browser's own dark paper, behind a page that has none of its own.
  const both = `<p style="color:#fff">WHITE</p><p style="color:#121212">BLACK</p>`;
  for (const [how, dark, seen] of [
    [`<meta name="color-scheme" content="dark">`, false, "PLAIN WHITE"],
    [`<meta name="color-scheme" content="light dark">`, true, "PLAIN WHITE"],
    [`<meta name="color-scheme" content="light dark">`, false, "PLAIN BLACK"],
    [`<style>:root { color-scheme: dark; }</style>`, false, "PLAIN WHITE"],
    [`<style>:root { color-scheme: dark; } body { background: #fff; }</style>`, false, "BLACK"], // all other words are white too,
    ["", true, "PLAIN BLACK"],
  ])
    assert.equal(await read(how + both, dark), seen, `${how} ${dark}`);
});

test("the place one reads at is found again when the page is wider, longer or made anew, and nobody who scrolls is held", async () => {
  const script = await readFile("src-tauri/src/web.js", "utf8");
  const words = (n) => Array.from({ length: 40 }, (_, i) => `word${(n * 7 + i * i) % 97}`).join(" ");
  const article = (from = 0) => Array.from({ length: 80 }, (_, n) => `<p>${n % 9 ? "" : "The same beginning. "}<b>Part ${n + from}.</b> ${words(n)}</p>`).join("");
  const styles = "<style>body { margin: 0; font: 16px/1.5 serif; } header { position: sticky; top: 0; height: 40px; background: #eee; }</style>";
  const web = await app.context();
  let html = "";
  await web.route("https://a.test/**", (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html>${html}` }));
  const open = async (width, body) => {
    html = body;
    const page = await web.newPage();
    await page.setViewportSize({ width, height: 500 });
    await page.addInitScript(script);
    await page.goto("https://a.test/");
    return page;
  };
  /** Which part is the first to be seen under the header, and how far down. */
  const seen = (page) => page.evaluate(() => {
    const p = [...document.querySelectorAll("p")].find((p) => p.getBoundingClientRect().bottom > 60);
    return p.querySelector("b").textContent;
  });
  const next = (page) => page.evaluate(() => Promise.race([minnaNext("here"), new Promise((ok) => setTimeout(ok, 8000, "nothing"))]));
  const rest = (page) => page.waitForTimeout(1400);
  /** By hand, so that the script hears of it as it does in a view. */
  const roll = async (page, by) => (await page.mouse.move(100, 200), await page.mouse.wheel(0, by), await page.waitForTimeout(500));

  const page = await open(700, `${styles}<header>The menu that stays</header>${article()}`);
  assert.equal(await next(page), "here 0");
  await roll(page, 4100);
  const at = await next(page), part = await seen(page);
  assert.match(at, /^place \d+ \d+ \d+ -?[\d.]+ 4100$/);
  assert.notEqual(part, "Part 0.");
  // Zoomed out and in again, in steps, as when the wall is seen from further away.
  for (const width of [520, 380, 300, 260]) await page.setViewportSize({ width, height: 500 }), await page.waitForTimeout(60);
  await page.waitForTimeout(300);
  assert.equal(await seen(page), part);
  for (const width of [300, 380, 520, 700]) await page.setViewportSize({ width, height: 500 }), await page.waitForTimeout(60);
  await rest(page);
  assert.equal(await seen(page), part);
  assert.ok(Math.abs(await page.evaluate(() => scrollY) - 4100) < 3);

  // Made anew, narrower, with more before it, and more still that comes late.
  const numbers = at.split(" ").slice(1).map(Number);
  const other = await open(420, `${styles}<header>The menu that stays</header>${article(100).slice(0, 3000)}${article()}`);
  await other.evaluate((to) => minnaPlace(to), numbers);
  assert.equal(await seen(other), part);
  await other.evaluate(() => document.querySelector("header").insertAdjacentHTML("afterend", "<div style='height: 900px'></div>"));
  await other.waitForTimeout(400);
  assert.equal(await seen(other), part);
  // The hand on the wheel decides, also while things still come.
  await other.evaluate((to) => minnaPlace(to), numbers);
  await roll(other, 1500);
  await other.setViewportSize({ width: 420, height: 501 });
  assert.notEqual(await seen(other), part);
  const now = await seen(other);
  await rest(other);
  assert.equal(await seen(other), now);

  // What rolls in a box of its own, and a page where the text is gone.
  const box = await open(500, `${styles}<div class="box" style="height: 100vh; overflow: auto"><header>x</header>${article()}</div>`);
  await next(box);
  await roll(box, 2000);
  const [inBox, there] = [await next(box), await seen(box)];
  const again = await open(400, `${styles}<div class="box" style="height: 100vh; overflow: auto"><header>x</header>${article()}</div>`);
  await again.evaluate((to) => minnaPlace(to), inBox.split(" ").slice(1).map(Number));
  assert.equal(await seen(again), there);
  const gone = await open(700, `${styles}${article(500).replaceAll("word", "other")}`);
  await next(gone);
  await gone.evaluate((to) => minnaPlace(to), numbers);
  assert.equal(await gone.evaluate(() => scrollY), 4100);
  assert.equal(await next(gone), "there");
  // Only a picture is seen: the first text after it is what is remembered.
  const tall = (h) => `${styles}${article(100).slice(0, 6000)}<div class="film" style="height: ${h}px; background: teal"></div>${article()}`;
  const film = await open(500, tall(1500));
  await next(film);
  await film.evaluate(() => scrollTo(0, 0));
  await roll(film, await film.evaluate(() => document.querySelector(".film").getBoundingClientRect().y + 100));
  const top = (page) => page.evaluate(() => Math.round(document.querySelector(".film").getBoundingClientRect().bottom));
  const [inFilm, bottom] = [await next(film), await top(film)];
  const later = await open(500, tall(1500).replace("<div", "<div style='height: 300px'></div><div"));
  await later.evaluate((to) => minnaPlace(to), inFilm.split(" ").slice(1).map(Number));
  assert.ok(Math.abs(await top(later) - bottom) < 3, `${await top(later)} ${bottom}`);
  // Back to the top is no place.
  await roll(page, -9000);
  assert.match(await next(page), /^place 0 0 0 0 0$/);
  // By back it is told that one has been there.
  await page.goto("https://a.test/other");
  await page.goBack();
  assert.match(await next(page), /^(here 1|)$/);
  await web.close();
});

test("words that are chosen in a page are whole words", async () => {
  const script = await readFile("src-tauri/src/web.js", "utf8");
  await page.goto("about:blank");
  await page.setContent("<article><p>There are some options. (Norwegian) food är nyttig.</p><p>And the most important.</p></article>");
  const chosen = (a, from, b, to) => page.evaluate(`(() => { ${script}; const [a, b] = document.querySelectorAll("p"); getSelection().setBaseAndExtent([a, b][${a}].firstChild, ${from}, [a, b][${b}].firstChild, ${to}); const it = minnaRead("chosen"); return [it.plain, it.html.replace(/<[^>]+>/g, "|"), String(getSelection()).length]; })()`);
  const [plain, html, still] = await chosen(0, 17, 1, 15);
  assert.equal(plain.replace(/\s+/g, " "), "options. (Norwegian) food är nyttig. And the most important");
  assert.match(html, /^\|*options\..*important\|*$/);
  assert.ok(still < plain.length, "what is seen to be chosen is as it was");
  assert.equal((await chosen(0, 0, 0, 5))[0], "There");
  assert.equal((await chosen(0, 24, 0, 25))[0], "(");
});

test("the browser: the place in a page is kept beside its address, and given back to it when it is made anew", async () => {
  const url = "https://a.test/0", at = [81920001, 0, 12, -3.5, 1200];
  await one(url);
  const given = async () => (await web("place")).filter((arg) => typeof arg === "string");
  await says(url, ["here", { url, again: false }], ["place", { url, at }]);
  await until(() => minna.openPage().root.tabs?.[0].data.place || minna.openPage().root.kids?.[0].tabs[0].data.place);
  assert.deepEqual((await tabs())[0].data.place, at);
  // Another page in the same card has none, and the first has its own when somebody goes back.
  const two = "https://a.test/two";
  await says(url, address(two), ["here", { url: two, again: false }]);
  await until(() => !(minna.openPage().root.kids?.[0] ?? minna.openPage().root).tabs[0].data.place);
  assert.deepEqual(await given(), []);
  await says(url, address(url), ["here", { url, again: true }]);
  await until(() => computer.web.some(([what, arg]) => what === "place" && typeof arg === "string"));
  assert.deepEqual(await given(), [String(at)]);
  // A press on a link to it begins at the top.
  await says(url, address(two), ["here", { url: two, again: false }], address(url), ["here", { url, again: false }]);
  await page.waitForTimeout(900);
  assert.equal((await given()).length, 1);
  assert.equal((await tabs())[0].data.place, undefined);
  // A new view, as after a restart.
  const three = "https://a.test/three";
  await page.evaluate(([address, place]) => minna.changePage("", (p) => (p.root = { t: "leaf", id: "leaf9", on: 0, tabs: [{ id: "page9", form: "web", data: { address, place } }] })), [three, at]);
  await until((url) => computer.web.some(([what, arg]) => what === "open" && arg === url), three);
  await says(three, address(three), ["here", { url: three, again: false }], ["loading", { on: false, ok: true }]);
  await until(() => computer.web.filter(([what, arg]) => what === "place" && typeof arg === "string").length === 2);
  // It is loaded, but not yet where somebody was reading: until then its picture shows.
  const seen = () => page.evaluate(() => computer.web.findLast(([what, arg]) => what === "place" && typeof arg !== "string")[1][0].cut.width > 0);
  await page.waitForTimeout(700);
  assert.equal(await seen(), false);
  await says(three, ["there", null]);
  await page.waitForTimeout(500);
  assert.equal(await seen(), true);
});

test("the browser: from afar a page has its name and icon, and its picture whole in its width", async () => {
  await page.evaluate(() => {
    const pen = Object.assign(document.createElement("canvas"), { width: 800, height: 500 });
    pen.getContext("2d").fillRect(0, 0, 800, 500);
    computer.picture = pen.toDataURL("image/png");
    minna.core.webAct = ((was) => (id, what, arg) => (/picture|hide|rest/.test(what) ? Promise.resolve(computer.picture) : was(id, what, arg)))(minna.core.webAct);
  });
  await one("https://a.test/tram");
  await says("https://a.test/tram", ["title", "Tram 28 through the old town"], ["icon", "data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA="]);
  await page.waitForTimeout(2500);
  await page.locator(".stage").focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press("-");
  const whole = page.locator("[data-leaf] .whole").first();
  await whole.locator(".seen").waitFor();
  assert.equal((await whole.locator("b").innerText()).trim(), "Tram 28 through the old town");
  assert.equal(await whole.locator("b img").count(), 1);
  const [sheet, picture] = await whole.evaluate((e) => [e.getBoundingClientRect(), e.querySelector(".seen").getBoundingClientRect()].map((r) => ({ x: r.x, w: r.width, h: r.height })));
  assert.ok(Math.abs(sheet.x - picture.x) < 2 && Math.abs(sheet.w - picture.w) < 2, JSON.stringify([sheet, picture]));
  assert.ok(Math.abs(picture.w / picture.h - 1.6) < 0.05, "it keeps its shape");
  await shot("web-afar");
});

test("the browser: a new card is ready to write in, and Ctrl S is never silent", async () => {
  await page.evaluate(() => minna.allow("browser", "1"));
  await pages([], "free");
  await page.evaluate(() => minna.changePage("", (p) => (p.root = null)));
  await page.evaluate(() => minna.run("browser"));
  await until(() => document.activeElement.matches(".browser input"));
  await page.keyboard.type("a.test/tram");
  await page.keyboard.press("Control+s");
  await page.locator(".message", { hasText: "no page to save yet" }).waitFor();
  await page.keyboard.press("Enter");
  await until(() => computer.web.some(([what]) => what === "show"));
  await says("https://a.test/tram", address("https://a.test/tram"), ["loading", { on: false, ok: true }]);
  await page.evaluate(() => (computer.words.page = { html: "<p>Good words</p>", plain: "", title: "Tram" }));
  // The sheet around the page has the focus, as after a press on its name.
  await page.locator("[data-leaf] [data-drag]").first().focus();
  await page.keyboard.press("Control+s");
  const message = page.locator(".message", { hasText: "is a note now" });
  await message.waitFor();
  const [over, tools] = [await message.boundingBox(), await page.locator(".near").boundingBox()];
  assert.ok(over.y + over.height <= tools.y, JSON.stringify([over, tools]));
  await page.waitForTimeout(6500);
  assert.equal(await message.count(), 1);
  await page.evaluate(() => (minna.notes.create = () => Promise.reject(new Error("the folder is gone"))));
  await page.evaluate(() => minna.app.message = null);
  await page.keyboard.press("Control+s");
  await page.locator(".message", { hasText: "could not be saved: the folder is gone" }).waitFor();
});
