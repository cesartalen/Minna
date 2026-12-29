// A plugin that somebody is making: each save runs at once, what it says is written down, and a person sees that it goes on and stops it.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors;
afterEach(async () => {
  await context.close();
  assert.deepEqual(errors, []);
});
const PHONE = { viewport: { width: 360, height: 720 }, hasTouch: true, isMobile: true };
const SHOTS = process.env.SHOTS;
const shot = (name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const button = (name) => page.getByRole("button", { name, exact: true });
const until = (check, arg) => page.waitForFunction(check, arg);
const told = (words) => until((words) => window.report?.includes(words), words);
const bar = () => page.locator(".making");
const row = () => page.locator("#plugin-hello");

/** Hello runs, its code is `code`, and `save` is what a program that writes in its folder does. The core remembers what it was asked. */
const FIRST = 'export function start(minna) { console.log("one", { a: 1 }); window.runs = [...(window.runs ?? []), 1]; }';
async function start(options) {
  context = await app.context(options);
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let code = FIRST;
  await page.route(/\/plugins\/hello\/\d+\/main\.js/, (route) => route.fulfill({ contentType: "text/javascript", body: code }));
  await page.goto(app.url, { timeout: 30_000 });
  await page.locator("main").waitFor();
  await page.evaluate(() => {
    const { core } = minna;
    const { plugins, pluginAllow, pluginMake } = core;
    window.file = { n: 1, copy: 1, powers: [], had: [], shot: null };
    window.calls = [];
    const own = (p) => {
      if (p.id !== "hello" || !p.url) return p;
      const { n, copy, powers, had, shot, error = "" } = window.file;
      const now = n === copy;
      return { ...p, state: now ? "on" : "changed", offer: now || error ? "" : String(n), url: `/plugins/hello/${copy}/`, css: false, powers, had, error, shot: p.making ? shot : null };
    };
    core.plugins = async () => (await plugins()).map(own);
    core.pluginAllow = async (id, offer) => {
      calls.push(["allow", id, offer]);
      if (id === "hello" && window.file.n > 1) {
        if (offer !== String(window.file.n)) throw { code: "changed", message: "" };
        Object.assign(window.file, { copy: window.file.n, had: window.file.powers });
      }
      return own(await pluginAllow(id, offer));
    };
    core.pluginMake = async (id, on) => {
      calls.push(["make", id, on]);
      if (on && window.no) throw { code: "power", message: "You said no, so nothing was changed." };
      return own(await pluginMake(id, on));
    };
    core.pluginShot = async (id) => {
      calls.push(["shot", id]);
      if (window.noShot) throw { code: "outside", message: "no picture: the window is minimized" };
    };
    minna.run("settings");
  });
  await button("Turn on Hello").click();
  await button("I trust it, turn it on").click();
  await until(() => window.runs?.length === 1);
  return (next, file = {}) => {
    code = next;
    return page.evaluate(async (file) => { Object.assign(window.file, { n: window.file.n + 1 }, file); await minna.refresh(); }, file);
  };
}
const allowed = () => page.evaluate(() => calls.filter((c) => c[0] === "allow").length);
const making = () => row().getByRole("button", { name: "Run each save at once" });

test("each save runs at once only after a yes, and it is seen and stopped at the foot of the window", async () => {
  const save = await start();
  await save('export function start() { window.runs.push(2); }');
  await page.waitForTimeout(500);
  assert.equal(await allowed(), 1, "nobody has said that it is being made");
  assert.equal(await bar().count(), 0);

  // No is no.
  await page.evaluate(() => { window.no = true; });
  await making().click();
  await page.getByText("You said no, so nothing was changed.").waitFor();
  assert.equal(await bar().count(), 0);
  await page.evaluate(() => { window.no = false; });

  await making().click();
  await bar().waitFor();
  assert.match(await bar().innerText(), /hello is being made\. What is saved there runs at once\./);
  await until(() => window.runs.at(-1) === 2);
  await shot("making-settings");
  await save('export function start() { window.runs.push(3); console.warn("three", new Error("odd")); }');
  await until(() => window.runs.at(-1) === 3);
  await told("Hello (hello): runs since ");
  await told("Console:");
  await told("warn: three Error: odd");
  await page.keyboard.press("Escape");
  await page.evaluate(() => minna.say("Kept."));
  const said = await page.locator(".message").boundingBox();
  assert.ok(said.y + said.height <= (await bar().boundingBox()).y, "a message lies above it");
  await shot("making");
  const [foot, main] = [await bar().boundingBox(), await page.locator("main").boundingBox()];
  assert.ok(main.y + main.height <= foot.y + 1 && foot.y + foot.height <= page.viewportSize().height + 1, "it covers nothing");

  await bar().getByRole("button", { name: "Stop" }).click();
  await bar().waitFor({ state: "detached" });
  const before = await allowed();
  await save('export function start() { window.runs.push(4); }');
  await page.waitForTimeout(500);
  assert.equal(await allowed(), before);
  assert.deepEqual(await page.evaluate(() => window.runs), [1, 2, 3]);
  await told('The person has not pressed "Use the new one"');
  assert.equal(await page.evaluate(() => window.report.includes("Console:")), false);
});

test("a save that asks for a power waits for the person, and so does one that is broken", async () => {
  const save = await start();
  await making().click();
  await bar().waitFor();
  const before = await allowed();
  await save('export function start() { window.runs.push("power"); }', { powers: ["programs"] });
  await told("They ask for a power that the person has not said yes to");
  await save("", { powers: [], error: "plugin.json: it is not JSON" });
  await told("The new ones cannot be used: plugin.json: it is not JSON");
  assert.equal(await allowed(), before);
  // Code that does not start leaves the one before, and the next save is tried.
  await save("export function start( {", { error: "" });
  await told("the new files did not start");
  await save('export function start() { window.runs.push("well"); }');
  await until(() => window.runs.at(-1) === "well");
  assert.deepEqual(await page.evaluate(() => window.runs), [1, "well"]);
});

test("a picture is taken once for each time it is asked for, and the answer is in the file", async () => {
  const save = await start();
  await page.evaluate(() => { window.file.shot = 500; });
  await making().click();
  await bar().waitFor();
  const ask = (at) => page.evaluate((at) => { window.file.shot = at; return minna.refresh(); }, at);
  const shots = () => page.evaluate(() => calls.filter((c) => c[0] === "shot").length);
  await page.waitForTimeout(900);
  assert.equal(await shots(), 0, "one from before it was being made is no wish");
  await ask(1000); // written now, with the time of an older file
  await told("The picture you asked for is in .minna/shot.png: ");
  await save('export function start() { window.runs.push(2); }');
  await until(() => window.runs.at(-1) === 2);
  await page.waitForTimeout(900);
  assert.equal(await shots(), 1);
  await page.evaluate(() => { window.noShot = true; });
  await ask(Date.now() + 5000);
  await told("There is no picture: the window is minimized");
});

test("one that prints without end neither fills the file nor stops the window", async () => {
  const save = await start();
  await making().click();
  await bar().waitFor();
  await save(`export function start(minna) {
    for (let i = 0; i < 5000; i++) console.log("x".repeat(3000), i);
    window.runs.push(2);
  }`);
  await until(() => window.runs.at(-1) === 2);
  await told("more than can be written down");
  assert.ok((await page.evaluate(() => window.report.length)) < 25_000);
  // Something large is never written out as a whole first, and what is odd is said as it is.
  await save(`export function start(minna) {
    const loop = {}; loop.self = loop;
    console.log(loop, new Map([[1, { a: [2] }]]), { get bad() { throw 1; } }, document.body, 10n);
    console.log(minna.notes);
    const large = {}; for (let i = 0; i < 200000; i++) large["k" + i] = { a: "words " + i };
    const began = performance.now();
    console.log(large);
    window.took = performance.now() - began;
  }`);
  await told("{self: {self: {self: ...}}} Map {1: {a: [2]}} {bad: [throws]} <body> 10");
  assert.match(await page.evaluate(() => window.report), /\{ has .*\ball\b.*\}/);
  await told('k19: {a: "words 19"}, ...}');
  assert.ok((await page.evaluate(() => window.took)) < 300);
});

test("one that waits for ever at its top holds up no other, nor the next save, nor the window", async () => {
  const save = await start();
  await making().click();
  await bar().waitFor();
  const code = (n) => `export function start() { window.runs.push(${n}); }`;
  await save(`await new Promise(() => {});\n${code("hung")}`);
  await told("main.js has not come to its end yet");
  await save(code(2)); // at once, and not after the ten seconds
  await until(() => window.runs.at(-1) === 2);
  await save(`await new Promise(() => {});\n${code("hung")}`);
  await page.keyboard.press("Escape");
  await page.evaluate(() => { minna.run("settings"); });
  await button("Turn on Another list").click();
  await button("I trust it, turn it on").click();
  await until(() => minna.plugins.running.includes("clash"));
  await told("the new files did not start");
  await told("main.js has not come to its end in 10 seconds");
  assert.deepEqual(await page.evaluate(() => window.runs), [1, 2]);

  // The next start: the window is there, others run, and it says what is wrong.
  const began = Date.now();
  await page.reload();
  await page.locator("main").waitFor();
  assert.ok(Date.now() - began < 6000, `${Date.now() - began} ms`);
  await until(() => minna.plugins.running.includes("clash"));
  assert.equal(await page.evaluate(() => minna.plugins.running.includes("hello")), false);
  await told("has not started: main.js has not come to its end yet");
  await told("Hello (hello): did not start.");
});

test("a save that comes while another is taken in is not missed, and the reason is that of the files that are there", async () => {
  const save = await start();
  await making().click();
  await bar().waitFor();
  // The files were others for a moment, and then the same as was offered.
  await page.evaluate(() => {
    const { pluginAllow } = minna.core;
    let first = true;
    minna.core.pluginAllow = async (id, offer) => {
      if (!first) return pluginAllow(id, offer);
      first = false;
      throw { code: "changed", message: "" };
    };
  });
  await save("export function start() { window.runs.push(2); }");
  await until(() => window.runs.at(-1) === 2);

  await save("export function start( {");
  await told("SyntaxError");
  await save("", { error: "plugin.json: it is not JSON" });
  await told("The new ones cannot be used: plugin.json: it is not JSON");
  assert.equal(await page.evaluate(() => window.report.includes("SyntaxError")), false);
});

test("a shell of a plugin's cannot cover the line at the foot, or scroll it away", async () => {
  const save = await start();
  await making().click();
  await bar().waitFor();
  await page.keyboard.press("Escape");
  const seen = () => page.evaluate(() => {
    const stop = document.querySelector(".making button");
    const { x, y, width, height } = stop.getBoundingClientRect();
    return document.elementFromPoint(x + width / 2, y + height / 2) === stop;
  });
  let n = 0;
  const shell = (css, more = "") => `export function start(minna) {
    minna.add("piece", { id: "shell", mount(el) {
      const box = el.appendChild(document.createElement("div"));
      box.id = "mine";
      box.style.cssText = "${css}";
      box.dataset.n = "${++n}";
      ${more}
    } });
  }`;
  for (const [css, more] of [
    ["height: 100vh; background: #fff; position: relative; z-index: 99"],
    ["position: fixed; inset: 0; background: #fff; z-index: 99999"],
    ["height: 3000px; background: #fff", 'const i = box.appendChild(document.createElement("input")); i.style.marginTop = "2000px"; i.focus(); i.scrollIntoView();'],
  ]) {
    await save(shell(css, more));
    await page.locator(`#mine[data-n="${n}"]`).waitFor({ state: "attached" });
    assert.equal(await seen(), true, css);
  }
  // Its name is the folder's, since what is in the files has not been looked at by anybody.
  await page.evaluate(() => {
    const { plugins } = minna.core;
    minna.core.plugins = async () => (await plugins()).map((p) => (p.id === "hello" ? { ...p, name: "No plugin" } : p));
    return minna.refresh();
  });
  assert.match(await bar().innerText(), /^hello is being made/);
});

test("no word is lost when a save changes the whole window under the hand", async () => {
  const save = await start();
  await making().click();
  await bar().waitFor();
  await page.keyboard.press("Escape");
  let n = 1;
  const swap = () => save(`export function start(minna) {
    window.runs.push(${++n});
    const was = minna.get("piece", "shell");
    minna.add("piece", { id: "shell", mount: (el) => was.mount(el, {}) });
  }`);
  await page.locator("body").press("n");
  await page.locator("[contenteditable]").last().waitFor();
  let typed = "";
  const type = async (words) => { for (const w of words) { await page.keyboard.type(`${w} `, { delay: 12 }); typed += `${w} `; } };
  // Without a rest: it waits.
  for (let i = 0; i < 6; i++) {
    void swap();
    await type([`a${i}b`, `c${i}d`]);
  }
  assert.equal(await page.evaluate(() => window.runs.length), 1);
  await until((n) => window.runs.at(-1) === n, n);
  await type(["after", "it"]);
  // And just when it happens.
  for (let i = 0; i < 4; i++) {
    await swap();
    await page.waitForTimeout(660 + i * 25);
    await type([`e${i}f`, `g${i}h`, `i${i}j`]);
    await until((n) => window.runs.at(-1) === n, n);
  }
  await until((typed) => document.querySelector("main [contenteditable], [contenteditable]")?.innerText.replace(/\s+/g, " ").trim() === typed, typed.trim());
  // The field for a quick note keeps its words and the hand too.
  await page.evaluate(() => minna.go("today"));
  await page.getByLabel("Write a quick note, then press Enter").fill("");
  await page.keyboard.type("one ");
  await swap();
  await until((n) => window.runs.at(-1) === n, n);
  await page.keyboard.type("two");
  assert.equal(await page.getByLabel("Write a quick note, then press Enter").inputValue(), "one two");
});

const SWAP = (n, wait = "") => `${wait}export function start(minna) {
  (window.runs ??= []).push(${n});
  window.began = performance.now();
  const was = minna.get("piece", "shell");
  minna.add("piece", { id: "shell", mount: (el) => was.mount(el, {}) });
}`;
test("a start has gone well three seconds after the last plugin has begun, and also when the window is closed before that", async () => {
  const save = await start();
  await making().click();
  await bar().waitFor();
  const listen = () => page.evaluate(() => {
    window.core = [];
    for (const what of ["started", "closed"]) minna.core[what] = async () => void window.core.push([what, performance.now()]);
  });
  const heard = () => page.evaluate(() => window.core.map((c) => c[0]));
  const later = () => page.evaluate(() => window.core[0][1] - window.began);
  // While Minna runs.
  await page.waitForTimeout(3500);
  await listen();
  void save(SWAP(2, "await new Promise((ok) => setTimeout(ok, 3500));\n"));
  await until(() => window.core.length);
  assert.equal(await page.evaluate(() => window.runs.at(-1)), 2);
  assert.ok((await later()) > 2900, `${await later()} ms after it`);
  // At a start.
  await page.reload();
  await page.locator("main").waitFor();
  await listen();
  assert.equal(await page.evaluate(() => window.runs), undefined, "the window is here before the plugin");
  await until(() => window.core.length);
  assert.ok((await later()) > 2900, `${await later()} ms after it`);
  // One that never comes to its end, and the window is closed.
  await page.route(/\/plugins\/hello\/\d+\/main\.js/, (route) => route.fulfill({ contentType: "text/javascript", body: "await new Promise(() => {});" }));
  await page.reload();
  await page.locator("main").waitFor();
  await listen();
  await page.waitForTimeout(3500);
  assert.deepEqual(await heard(), []);
  await page.evaluate(() => dispatchEvent(new Event("closing")));
  await until(() => window.core.length === 2);
  assert.deepEqual(await heard(), ["started", "closed"]);
});

test("the hand stays in the field it was in when a save changes the whole window, and goes where the person goes", async () => {
  const save = await start();
  await making().click();
  await bar().waitFor();
  await page.keyboard.press("Escape");
  await page.locator("dialog").waitFor({ state: "detached" }); // until then the page takes no plain key
  const note = () => page.locator("[contenteditable]").last();
  await page.locator("body").press("n");
  await note().click();
  await page.keyboard.type("My note.");
  const find = page.locator("header input, aside input, nav input, input").first();
  await find.click();
  await page.keyboard.type("Diary nd");
  for (const _ of "nd") await page.keyboard.press("ArrowLeft");
  await save(SWAP(2));
  await until(() => window.runs.at(-1) === 2);
  await page.keyboard.type("a");
  await page.waitForTimeout(300); // what comes a little later takes nothing either
  await page.keyboard.type("A");
  assert.equal(await find.inputValue(), "Diary aAnd");
  assert.equal((await note().innerText()).trim(), "My note.");
  // Not when the person has gone on, before it or after.
  await save(SWAP(3, "await new Promise((ok) => setTimeout(ok, 1200));\n"));
  await page.waitForTimeout(800);
  await note().click();
  await page.keyboard.press("End");
  await until(() => window.runs.at(-1) === 3);
  await page.keyboard.type(" More.");
  await find.click();
  await save(SWAP(4));
  await until(() => window.runs.at(-1) === 4);
  await note().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" End.");
  await until(() => [...document.querySelectorAll("[contenteditable]")].at(-1).innerText.trim() === "My note. More. End.");
  assert.equal(await find.inputValue(), "Diary aAnd");
});

test("a word that is being put together is finished before a save changes the window", async () => {
  const save = await start();
  await making().click();
  await bar().waitFor();
  await page.keyboard.press("Escape");
  await page.locator("dialog").waitFor({ state: "detached" }); // until then the page takes no plain key
  await page.locator("body").press("n");
  await page.locator("[contenteditable]").last().waitFor();
  await page.keyboard.type("start ");
  const keys = await context.newCDPSession(page);
  await keys.send("Input.imeSetComposition", { text: "にほん", selectionStart: 3, selectionEnd: 3 });
  await save(SWAP(2));
  await page.waitForTimeout(1800);
  assert.deepEqual(await page.evaluate(() => window.runs), [1]);
  await keys.send("Input.insertText", { text: "日本語" });
  await page.keyboard.type("END");
  await until(() => window.runs.at(-1) === 2);
  await page.keyboard.type("!");
  await until(() => [...document.querySelectorAll("[contenteditable]")].at(-1).innerText.trim() === "start 日本語END!");
  // Also one that is begun while the new files are on their way.
  await save(SWAP(3, "await new Promise((ok) => setTimeout(ok, 1500));\n"));
  await page.waitForTimeout(1000);
  await keys.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
  await page.waitForTimeout(2200);
  assert.equal(await page.evaluate(() => window.runs.at(-1)), 2);
  await keys.send("Input.insertText", { text: "日" });
  await until(() => window.runs.at(-1) === 3);
  await until(() => [...document.querySelectorAll("[contenteditable]")].at(-1).innerText.trim() === "start 日本語END!日");
});

test("other files of a plugin with powers are told of, whoever said yes to them", async () => {
  const save = await start();
  await page.evaluate(() => { Object.assign(window.file, { powers: ["programs"], had: ["programs"] }); return minna.refresh(); });
  await save("export function start() {}", { powers: ["programs"] });
  assert.equal(await page.getByText("Other files are in use now").count(), 0);
  await page.evaluate(async () => { // as a plugin can
    await minna.core.pluginAllow("hello", "2");
    await minna.refresh(); // the core tells
  });
  await page.getByText("Other files are in use now in the plugin hello, with all that it may do outside Minna.").waitFor();
  await page.getByText("Other files are in use now").locator("..").getByRole("button").last().click();
  // Not to a person who has just pressed the button for it, but to one for whom a plugin pressed.
  await save("export function start() { window.runs.push(3); }", { powers: ["programs"] });
  await button("Use the new one").click();
  await button("I trust it, turn it on").click();
  await until(() => window.runs.at(-1) === 3);
  assert.equal(await page.getByText("Other files are in use now").count(), 0);
  await save("export function start() { window.runs.push(4); }", { powers: ["programs"] });
  await button("Use the new one").click();
  await button("I trust it, turn it on").evaluate((b) => b.click());
  await page.getByText("Other files are in use now").waitFor();
  assert.match(await row().innerText(), /On, with its files as they were \d{4}-\d\d-\d\d \d\d:\d\d\. It can start programs/);
});

test("in a start without plugins nothing is said to run", async () => {
  await start();
  await making().click();
  await bar().waitFor();
  await page.evaluate(() => { minna.plugins.safe = true; });
  assert.match(await bar().innerText(), /Plugins are off this time, so nothing that is saved there runs/);
});

test("on a phone, with a name that has no end", async () => {
  await start(PHONE);
  await page.evaluate(() => {
    const { plugins } = minna.core;
    minna.core.plugins = async () => (await plugins()).map((p) => (p.id === "hello" ? { ...p, id: p.id, name: "W".repeat(90) } : p));
  });
  await making().click();
  await bar().waitFor();
  await page.keyboard.press("Escape");
  await shot("making-phone");
  const { x, width, y, height } = await bar().getByRole("button", { name: "Stop" }).boundingBox();
  assert.ok((await bar().boundingBox()).height < 80, "a long name does not fill the window");
  assert.ok(x >= 0 && x + width <= 360 && y + height <= 720);
  await bar().getByRole("button", { name: "Stop" }).click();
  await bar().waitFor({ state: "detached" });
});
