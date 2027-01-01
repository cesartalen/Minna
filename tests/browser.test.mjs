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
afterEach(() => context.close());

const count = (selector) => page.locator(selector).count();
const allow = (...ids) => page.evaluate(async (ids) => { for (const id of ids) await minna.allow(id, "1"); }, ids);
const stop = (id) => page.evaluate((id) => minna.stop(id), id);
/** Every element in the window, and its text. In which order attributes were set says nothing, nor whether what is hidden was a tab stop. */
const html = async () => {
  await page.waitForTimeout(500); // sheets measure themselves, and glide when they have
  return page.evaluate(() => {
    const app = document.querySelector("#app");
    const all = [...app.querySelectorAll("*")].map((e) => e.tagName + [...e.attributes].filter((a) => a.name !== "tabindex" || !e.hidden).map((a) => ` ${a.name}="${a.value}"`).sort().join(""));
    return `${all.join("\n")}\n${app.textContent}`;
  });
};
const style = (selector, name) => page.locator(selector).first().evaluate((e, name) => getComputedStyle(e)[name], name);
const settled = () => page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => setTimeout(ok, 30))));

test("everything is there after a reload", async () => {
  await page.evaluate(() => {
    minna.change("Another hue", (draft) => { draft.look.hue = 27; });
    minna.remember("scroll", { news: 120 });
    minna.go("lisbon");
  });
  await page.getByRole("button", { name: "Edit" }).click();
  await page.locator(".ed p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Written here.");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => minna.app.steps.length === 2);
  const kept = () => page.evaluate(() => JSON.stringify([minna.app.arrangement, minna.app.remembered, minna.app.steps]));
  const before = await kept();
  await page.reload(); // at once, so that leaving is what saves it
  await page.waitForFunction(() => document.querySelector(".ed")?.textContent.includes("Written here."));
  assert.equal(await kept(), before);
  await page.getByRole("button", { name: "Undo" }).click();
  await page.waitForFunction(() => !document.querySelector(".ed").textContent.includes("Written here."));
  await page.getByRole("button", { name: "Undo" }).click();
  await page.waitForFunction(() => minna.app.arrangement.look.hue === 262);
});

test("a plugin replaces the whole window, uses our editor, and leaves nothing behind", async () => {
  const before = await html();
  await allow("atlas");
  await settled();
  assert.deepEqual([await count(".atlas"), await count(".shell")], [1, 0]);
  // Only the keys that do something there, and none makes a step that nobody sees.
  await page.keyboard.press("Control+b");
  assert.equal(await page.evaluate(() => minna.app.steps.length), 0);
  await page.evaluate(() => minna.run("help"));
  await page.getByText("Keys", { exact: true }).click();
  const keys = await page.locator("dl dt").allInnerTexts();
  assert.ok(["Ctrl Z", "Ctrl Y", "/ or Ctrl F", "?"].every((k) => keys.includes(k)), `${keys}`);
  assert.ok(!keys.some((k) => /^(Ctrl B|F|E|Esc|Tab.*|On a.*|.*[←→↑↓])$/.test(k)), `${keys}`);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Boiler service" }).click();
  await page.waitForFunction(() => document.querySelector(".atlas .ed[contenteditable=true]")?.textContent.includes("E4"));
  await stop("atlas");
  await settled();
  assert.equal(await html(), before);
  assert.equal(await count("link[href*=plugins]"), 0);
  assert.deepEqual(errors, []);
});

test("a plugin's forms, keys and undo", async () => {
  await allow("sentence");
  await settled();
  assert.ok((await count(".sentence .row")) > 5);
  await page.keyboard.press("ArrowRight");
  await page.getByRole("heading", { name: "Show house" }).waitFor();
  await page.keyboard.press("Control+z");
  await page.getByRole("heading", { name: "Show diary" }).waitFor();
});

test("two plugins with the same thing: the newest, unless a person has chosen", async () => {
  const before = await html();
  await allow("sentence", "atlas");
  await settled();
  assert.deepEqual(await page.evaluate(() => minna.rivals()), { "piece:shell": ["minna", "sentence", "atlas"] });
  assert.equal(await count(".atlas"), 1);
  await page.evaluate(() => minna.change("Choose", (draft) => { draft.use["piece:shell"] = "sentence"; }));
  await settled();
  assert.equal(await count(".sentence"), 1);
  await stop("sentence");
  await settled();
  assert.equal(await count(".atlas"), 1, "the next in line");
  await stop("atlas");
  await page.evaluate(async () => { await minna.undo(); minna.app.message = null; });
  await settled();
  assert.equal((await html()).replace(/ (disabled|title)="[^"]*"/g, ""), before.replace(/ (disabled|title)="[^"]*"/g, ""));
});

test("a plugin's form inside our window, its CSS and its look", async () => {
  await allow("clash");
  await settled();
  assert.ok((await count(".shell .clash")) > 0);
  assert.equal(await style("nav button", "borderRadius"), "9px", "a plain rule beats our layer");
  await page.locator(".clash li").first().click();
  await settled();
  assert.ok((await count(".clash [data-lit]")) > 0);
  await page.evaluate(() => minna.run("look", "clash/black"));
  await settled();
  assert.equal(await style("body", "backgroundColor"), "rgb(0, 0, 0)");
  await stop("clash");
  await settled();
  assert.equal(await style("body", "backgroundColor"), "oklch(0.975 0.01 262)");
});

test("a view that throws is taken out, and the message names the plugin", async () => {
  await allow("broken");
  await settled();
  assert.equal(await count(".shell"), 1);
  assert.match(await page.locator(".message").innerText(), /Broken has a problem: the shell fell over/);
});

test("turned on by a person in Settings, on after a reload, off in safe mode", async () => {
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Turn on The Atlas" }).click();
  await page.locator(".atlas").waitFor();
  assert.equal(await count("dialog[open]"), 1, "no shell can lose Settings");
  await page.reload();
  await page.locator(".atlas").waitFor();
  await page.keyboard.press("Control+Shift+F12");
  await page.waitForURL(/\?safe/);
  await page.locator(".shell").waitFor();
  assert.equal(await count(".atlas"), 0);
});

test("fifty rounds of starting and stopping leak nothing", async () => {
  const cdp = await context.newCDPSession(page);
  await cdp.send("HeapProfiler.enable");
  const round = (times) =>
    page.evaluate(async (times) => {
      const frame = () => new Promise((ok) => requestAnimationFrame(() => setTimeout(ok)));
      for (let i = 0; i < times; i++) {
        for (const id of ["atlas", "sentence"]) await minna.allow(id, "1");
        await frame();
        for (const id of ["atlas", "sentence"]) minna.stop(id);
        await frame();
      }
    }, times);
  /** When it stands still: what has just gone is still counted for a moment. */
  const read = async () => {
    let now = "", last;
    for (let i = 0; i < 40 && now !== last; i++) {
      last = now;
      await page.waitForTimeout(200);
      await cdp.send("HeapProfiler.collectGarbage");
      const { nodes, jsEventListeners } = await cdp.send("Memory.getDOMCounters");
      now = JSON.stringify({ nodes, jsEventListeners });
    }
    return JSON.parse(now);
  };
  await round(5);
  const before = await read();
  await round(50);
  let after = await read();
  // The browser sometimes holds on to the last window for a while. What leaks is there also after some more rounds.
  for (let i = 0; i < 3 && after.nodes > before.nodes + 5; i++) {
    await round(5);
    after = await read();
  }
  console.log("elements and listeners after 5 and 55 rounds:", before, after);
  assert.ok(after.nodes <= before.nodes + 5 && after.jsEventListeners <= before.jsEventListeners);
});

test("the example for plugins: the focus and the data come with the first look, and with the way back", async () => {
  await allow("hello");
  const hello = page.locator("[data-leaf='form:hello'] input");
  const focused = () => hello.evaluate((e) => document.activeElement === e);
  await page.evaluate(() => minna.run("hello"));
  await hello.waitFor();
  await settled();
  assert.deepEqual([await hello.inputValue(), await focused()], ["Ada", true]);
  await page.evaluate(() => minna.go("lisbon"));
  await hello.waitFor({ state: "detached" });
  await page.evaluate(() => minna.go(null));
  await hello.waitFor();
  await settled();
  assert.deepEqual([await hello.inputValue(), await focused()], ["Ada", true]);
  // On a page among others it is not what somebody asked for.
  await page.evaluate(() => { minna.go("lisbon"); minna.changePage("Hello", (p) => void (p.root = { t: "row", size: [0.5, 0.5], kids: [p.root, { t: "leaf", id: "one", on: 0, tabs: [{ id: "h", form: "hello" }] }] })); });
  await page.locator("[data-leaf='one'] input").waitFor();
  await settled();
  assert.equal(await page.evaluate(() => document.activeElement.closest("[data-leaf='one']")), null);
});

test("coming back to a form at once gives it the focus", async () => {
  await allow("hello");
  const hello = page.locator("[data-leaf='form:hello'] input");
  for (const wait of [30, 60, 90, 120, 160, 250]) {
    await page.evaluate(() => minna.run("hello"));
    await hello.waitFor();
    await settled();
    await page.evaluate(async (wait) => {
      minna.go("lisbon");
      await new Promise((ok) => setTimeout(ok, wait));
      minna.go(null);
    }, wait);
    await page.waitForTimeout(600);
    assert.deepEqual([await hello.count(), await hello.evaluate((e) => document.activeElement === e)], [1, true], `after ${wait} ms`);
    await page.evaluate(() => minna.go("today"));
    await page.waitForTimeout(400);
  }
});

test("a strong colour is there from the first frame when the layout is switched", async () => {
  await page.evaluate(() => minna.allow("flashcards", ""));
  const seen = await page.evaluate(async () => {
    const frame = () => new Promise((ok) => requestAnimationFrame(ok));
    const strong = (all) => [...document.querySelectorAll(`${all} [data-leaf]`)].filter((e) => e.querySelector(".panel")).length;
    const before = strong("");
    minna.run("layout", "free");
    await frame();
    const free = strong(".stage");
    minna.go("form:quiz"); // not seen before
    await frame();
    return [before, free, document.querySelectorAll("[data-leaf='form:quiz'] .panel").length];
  });
  assert.ok(seen[0] > 0);
  assert.equal(seen[1], seen[0]);
  assert.equal(seen[2], 1, "also the first time");
});

test("what goes wrong in a plugin is written down for whoever makes it", async () => {
  const report = async (what) => { await page.waitForFunction((what) => window.report?.includes(what), what); return page.evaluate(() => window.report); };
  await allow("faulty");
  let text = await report("Faulty (faulty): runs.");
  assert.match(text, /add\("widget"\): there is no such kind/);
  assert.match(text, /The key "Ctrl\+Shift\+T" is never pressed/);
  assert.match(text, /The key "Ctrl z" belonged to the command "undo" already/);
  assert.equal(text.match(/The key/g).length, 2, "the good ones are not named");
  assert.match(text, /The Atlas \(atlas\): waits for the person/);
  assert.doesNotMatch(text, /flashcards/);
  await page.evaluate(() => minna.go("form:faulty"));
  const press = (name) => page.waitForFunction((name) => { const b = [...document.querySelectorAll("main button")].find((b) => b.textContent === name); b?.click(); return b; }, name);
  await press("throw");
  text = await report("reading 'span'");
  assert.match(text, /\d\d:\d\d:\d\d TypeError: .*'span'\)\n    at .*\(?main\.js:\d+:\d+\)?/);
  assert.doesNotMatch(text, /http|\/plugins\//);
  await press("style");
  assert.match(await report("Blocked by"), /style-src.*\n    at main\.js:\d+/);
  await press("reject");
  await report("missing: ");
  await press("watch");
  await report("in a watch");
  await press("unknown");
  text = await report("nowhere");
  assert.doesNotMatch(text, /edited in place/);
  assert.match(text, /Did nothing: run: there is no command "openNote"\n    at .*main\.js:\d+/);
  await page.evaluate(() => minna.go("today"));
  await report("at the end");
  await allow("faulty");
  await page.waitForFunction(() => !window.report.includes("span"));
  for (const [name, says] of [["lost", "missing: lost"], ["text", "Error: only words"], ["edit", "was edited in place"], ["page", 'That of a form is "form:faulty"'], ["note", 'run("open"): there is no note "[object Object]"'], ["caught", ""]]) {
    await page.evaluate(() => minna.go("form:faulty"));
    await press(name);
    await report(says);
    await page.evaluate(() => minna.go("today"));
  }
  await page.waitForTimeout(300);
  assert.doesNotMatch(await page.evaluate(() => window.report), /caught/);
  await allow("faulty");
  await page.evaluate(() => minna.go("form:faulty"));
  await allow("hello");
  await press("other");
  text = await report("Cannot destructure");
  assert.match(text, /Faulty \(faulty\): runs\.\n[^]*Cannot destructure.*\n    at .*hello\/main\.js:4/, "whoever gave it the props");
  assert.match(text, /Hello \(hello\): runs\.(\n\n|\n?$)/);
  await page.locator(".faulty-tick").click();
  assert.equal(await page.evaluate(() => minna.app.arrangement.plugins.ticked), true);
  await page.keyboard.press("Control+z");
  await page.waitForFunction(() => minna.app.arrangement.plugins.ticked === undefined);
  // Edited when nobody can know by whom: the one that reads next is not blamed.
  await press("later");
  await page.waitForTimeout(150);
  await page.evaluate(() => minna.run("hello"));
  await page.waitForTimeout(400);
  assert.doesNotMatch(await page.evaluate(() => window.report), /edited in place/);
  // A broken editor goes, also when it is another plugin that shows it, and that one is not blamed.
  await allow("faulty");
  await page.evaluate(() => minna.go("form:faulty"));
  await press("editor");
  await allow("reading-room");
  await page.evaluate(() => minna.go("note:" + minna.notes.all[0].id));
  await page.locator(".ed").first().waitFor();
  text = await report("no editor");
  assert.match(text, /Faulty \(faulty\): runs, but without the piece "editor"/);
  assert.match(text, /Reading room \(reading-room\): runs\.\n\n/);
  await page.evaluate(() => minna.stop("reading-room"));
  await page.evaluate(() => minna.go("form:faulty"));
  await press("props");
  await report("Error: Cannot read");
  assert.equal(await page.evaluate(() => !!minna.get("form", "list")), true, "Minna's own form stays");
  await press("fall");
  text = await report("it fell");
  assert.match(text, /Faulty \(faulty\): runs, but without .*the form "falls", taken away because of an error/);
  await page.waitForTimeout(300);
  assert.doesNotMatch(await page.evaluate(() => window.report), /there is no form "falls"/);
  await page.evaluate(() => minna.go("today"));
  await allow("faulty");
  await page.waitForFunction(() => window.report.includes("Faulty (faulty): runs.") && !window.report.includes("at the end"));
  await page.evaluate(() => minna.go("form:faulty"));
  await press("many");
  await report("number 1");
  await settled();
  assert.equal((await page.evaluate(() => window.report)).split("Faulty (faulty)")[1].split("\n\n")[0].match(/^\d\d:/gm).length, 10);
  assert.ok((await page.evaluate(() => window.report.length)) < 6000);
  errors.length = 0;
});

test("what was not saved is told once in any window, also in one that lies around Minna's own", async () => {
  await page.evaluate(() => { minna.notes.unsaved = [{ key: "a", id: null, text: "Bought a red kite", at: 1 }]; });
  const told = page.getByText("Something you wrote was not saved");
  await told.waitFor();
  assert.equal(await told.count(), 1);
  await allow("atlas");
  await page.locator(".atlas").waitFor();
  await settled();
  assert.equal(await told.count(), 1);
  assert.ok(await told.isVisible());
  await page.evaluate(() => {
    const was = minna.get("piece", "shell");
    window.gone = minna.add("piece", { id: "shell", mount: (el) => was.mount(el, {}) }, "around");
  });
  await settled();
  assert.equal(await told.count(), 1);
  await stop("atlas");
  await page.evaluate(() => window.gone());
  await page.locator(".shell").waitFor();
  assert.equal(await told.count(), 1);
});
