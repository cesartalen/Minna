// The frame around the pages, with real mouse, keyboard and touch.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, afterEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors;
const stub = () => { while (String(minna.get("command", "open").run).includes("Opening ")) minna.drop(minna.get("command", "open")); };
async function start(options, query = "") {
  context = await app.context(options);
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(app.url + query, { timeout: 30_000 });
  await page.locator("main").waitFor();
  await page.evaluate(stub);
}
afterEach(async () => {
  await context.close();
  assert.deepEqual(errors, []);
});
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

const button = (name, exact = true) => page.getByRole("button", { name, exact });
const until = (check, arg) => page.waitForFunction(check, arg);
const names = (list) => page.getByRole("list", { name: list }).locator("li > button:first-child").allInnerTexts();
const focus = () => page.evaluate(() => document.activeElement.innerText || document.activeElement.ariaLabel || document.activeElement.id);
const shape = () =>
  page.evaluate(() => {
    const of = (n) => (!n ? "" : n.t === "leaf" ? n.tabs.map((s) => s.part ?? s.note ?? s.form ?? s.query).join("+") : `${n.t}(${n.kids.map(of)})`);
    return of(minna.openPage().root);
  });
/** Its menu shows when the mouse is over it. */
const more = async (name) => {
  const item = page.locator("aside li", { hasText: name });
  await item.hover();
  await item.getByRole("button", { name: `More for ${name}` }).click();
};
const TODAY = "row(col(news,diary),col(italian,house,rest))";
const say = async (words) => {
  await page.keyboard.press("/");
  await page.keyboard.insertText(words);
};

test("Ctrl F finds too, also from a text, and the help says so", async () => {
  await start();
  await page.keyboard.press("Control+f");
  await until(() => document.activeElement.id === "find");
  await page.keyboard.insertText("boiler");
  await page.locator("#found .row", { hasText: "Boiler service" }).first().waitFor();
  await page.keyboard.press("Control+f");
  assert.equal(await page.evaluate(() => getSelection().toString()), "boiler");
  await page.evaluate(() => (minna.app.dialog = "help"));
  await page.getByText("Keys", { exact: true }).click();
  await page.locator("dt", { hasText: "/ or Ctrl F" }).waitFor();
});

test("a right click never opens the browser's own menu", async () => {
  await start();
  for (const path of ["", "capture.html"]) {
    await page.goto(app.url + path);
    await page.locator(path ? "input" : "main").waitFor();
    await page.evaluate(() => addEventListener("contextmenu", (e) => (window.stopped = e.defaultPrevented)));
    await page.locator(path ? "input" : "main").click({ button: "right" });
    await until(() => window.stopped !== undefined);
    assert.equal(await page.evaluate(() => window.stopped), true);
  }
});

test("finding: why it matches, the page answers, nothing typed is lost", async () => {
  await start();
  await say("boiler");
  await page.locator("#found .row", { hasText: "Boiler service" }).first().waitFor();
  assert.ok((await page.locator("#found mark").allInnerTexts()).every((t) => /^boiler/i.test(t)));
  assert.ok((await page.locator("#found mark").count()) > 2);
  await until(() => document.querySelectorAll("main [data-lit]").length > 1);
  await page.waitForTimeout(500);
  await page.reload();
  await page.locator("main").waitFor();
  await page.evaluate(stub);
  await page.locator("#found .row").first().waitFor();
  assert.equal(await page.locator("#find").inputValue(), "boiler");
  await page.locator("#find").press("ArrowDown");
  assert.match(await focus(), /Boiler service/);
  await page.keyboard.press("ArrowDown");
  assert.match(await focus(), /Warranties/);
  await page.keyboard.press("Escape");
  await page.locator("#found").waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => minna.app.pick), null);
  await say("boiler");
  await page.locator("#found .row").first().click();
  await until(() => minna.app.remembered.open?.beside);
  await page.keyboard.press("Escape");
  await until(() => !minna.app.remembered.open);
  assert.equal(await page.locator("#found").count(), 1, "the note closes before the search");
  await button("Close").first().click();
  await say("zzkite flying");
  await page.getByText("Nothing for “zzkite flying”").waitFor();
  await button("Keep it as a note").click();
  await until(() => minna.notes.all.some((n) => n.title === "zzkite flying"));
});

test("what was searched for is what is kept, as a part and as a sheet", async () => {
  await start();
  await say("boiler");
  await button("Keep as a part").waitFor();
  await button("Keep as a part").click();
  await page.locator("#found").waitFor({ state: "detached" });
  await until(() => minna.app.page.startsWith("part:"));
  const [title, all] = await page.evaluate(() => { const part = minna.notes.part(minna.app.page.slice(5)); return [part.title, minna.notes.of(part.id).length === minna.notes.all.length]; });
  assert.deepEqual([title, all], ["Boiler", false]);
  await page.evaluate(() => minna.go("today"));
  await say("coffee");
  await button("Keep this search here").click();
  await until(() => JSON.stringify(minna.openPage().root).includes('"query":"coffee"'));
  await say("zebra");
  await button("Start a part for “Zebra”").click();
  await until(() => minna.notes.parts.some((p) => p.title === "Zebra"));
});

test("a wish is shown first, done on Enter, and one step to undo", async () => {
  await start();
  await say("diary beside italian");
  await page.getByText("Put Diary beside Italian.").waitFor();
  assert.equal(await page.locator("#found .map .fresh").innerText(), "Diary");
  assert.equal(await shape(), TODAY, "nothing has happened yet");
  await page.keyboard.press("Enter");
  await until(() => document.querySelector("#found") === null);
  assert.equal(await shape(), "row(news,col(row(italian,diary),house,rest))");
  await say("make a page for bread");
  await page.keyboard.press("Enter"); // before the answer is here
  await until(() => minna.openPage().name === "Bread");
  assert.ok((await names("Parts")).includes("Bread"));
  await page.keyboard.press("Control+z");
  await until(() => !minna.notes.parts.some((p) => p.title === "Bread"));
  assert.deepEqual(await names("Pages"), ["Today", "Back to Lisbon"]);
  await say("diary beside xyzzy");
  await page.getByText("Nothing here is called “xyzzy”. Start a part for it?").waitFor();
  await page.keyboard.press("Enter"); // only its button does it
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => minna.app.page), "today");
  await button("Start the part").click();
  await until(() => minna.app.page === "part:xyzzy");
});

test("a part from any word, renamed, moved and removed", async () => {
  await start();
  await button("New part").click();
  assert.equal(await focus(), "What is the part about?");
  await page.keyboard.insertText("kites");
  await page.getByText("Nothing about “kites” yet.").waitFor();
  await page.keyboard.press("Enter");
  await until(() => minna.app.page === "part:kites");
  await more("Kites");
  await button("Move up").click();
  await until(() => minna.notes.parts.at(-2).id === "kites");
  await more("Kites");
  await button("Rename").click();
  await page.keyboard.insertText("Wind");
  await page.keyboard.press("Enter");
  await until(() => minna.notes.part("kites").title === "Wind");
  await more("Wind");
  await button("Remove this part").click();
  await until(() => !minna.notes.part("kites"));
  assert.equal(await page.evaluate(() => minna.app.page), "today");
  await button("Undo").first().click();
  await until(() => minna.notes.part("kites")?.title === "Wind");
});

test("a part of the folder is removed from its own page, its notes go to Everything else, and undo brings it back", async () => {
  await start();
  await page.evaluate(() => minna.go("part:diary"));
  const [notes, rest] = await page.evaluate(() => [minna.notes.of("diary").length, minna.notes.of("rest").length]);
  assert.ok(notes);
  await button("More for this page").click();
  await button("Remove this part").click();
  await until(() => !minna.notes.part("diary") && minna.app.page === "today");
  assert.equal(await page.evaluate(() => minna.notes.of("rest").length), rest + notes);
  assert.equal(await shape(), "row(news,col(italian,house,rest))");
  await button("Undo").first().click();
  await until(() => minna.notes.part("diary"));
  assert.equal(await page.evaluate(() => minna.notes.of("diary").length), notes);
});

test("pages: a copy, a new name in the bar, removed, and another opened from the column", async () => {
  await start();
  await button("More for this page").click();
  await button("Make a copy of this page").click();
  await until(() => minna.openPage().name === "Today, copy");
  assert.equal(await shape(), TODAY);
  const title = page.getByLabel("Name of this page");
  await title.fill("Evenings");
  await title.press("Enter");
  assert.deepEqual(await names("Pages"), ["Today", "Back to Lisbon", "Evenings"]);
  await title.fill("not this");
  await title.press("Escape");
  assert.equal(await title.inputValue(), "Evenings");
  await button("More for this page").click();
  await button("Remove this page").click();
  await until(() => minna.app.page === "today");
  await button("Back to Lisbon").click();
  await until(() => minna.app.page === "lisbon");
});

test("dragging in the column: order, and a page copied to a page", async () => {
  await start();
  const item = (name) => page.locator("aside li", { hasText: name }).first();
  const drag = async (from, to, where) => {
    const [a, b] = [await item(from).boundingBox(), await item(to).boundingBox()];
    await page.mouse.move(a.x + 60, a.y + 18);
    await page.mouse.down();
    await page.mouse.move(a.x + 70, a.y + 30, { steps: 3 });
    await page.mouse.move(b.x + 60, b.y + b.height * where, { steps: 6 });
    await page.waitForTimeout(60);
    const says = await page.locator(".card").innerText();
    await page.mouse.up();
    return says;
  };
  assert.match(await drag("Italian", "News", 0.2), /above News/);
  await until(() => minna.notes.parts[0].id === "italian");
  assert.match(await drag("Back to Lisbon", "Today", 0.5), /copies its sheets to Today, and stays/);
  assert.deepEqual(await names("Pages"), ["Today", "Back to Lisbon"]);
  assert.match(await shape(), /Lisbon/);
  await page.keyboard.press("Control+z");
  assert.equal(await shape(), TODAY);
  assert.match(await drag("The house", "Back to Lisbon", 0.5), /goes to Back to Lisbon/);
  assert.equal(await shape(), TODAY, "the open page keeps its own");
});

test("the keyboard: skip to the page, and one stop for each list", async () => {
  await start();
  await page.keyboard.press("Tab");
  assert.equal(await focus(), "Skip to page");
  const stops = [];
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press("Tab");
    stops.push(await focus());
  }
  assert.deepEqual(stops.slice(1), ["Find anything, or say what you want", "New page", "Today", "New part", "News", stops[6], "Name of this page"]);
  await page.locator("aside").getByRole("button", { name: "News", exact: true }).focus();
  await page.keyboard.press("ArrowDown");
  assert.equal(await focus(), "Italian");
  await page.keyboard.press("ArrowRight");
  assert.equal(await focus(), "More for Italian");
  await page.keyboard.press("Enter");
  await button("Rename").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await focus(), "More for Italian");
});

test("looks: the panel makes room, a look and a colour, one step each", async () => {
  await start();
  const width = () => page.locator("main").evaluate((e) => e.offsetWidth);
  const before = await width();
  await button("Make it yours").click();
  assert.equal(await width(), before - 296);
  await button("Night").click();
  await until(() => document.documentElement.dataset.theme === "dark");
  await page.getByRole("radio", { name: "Larger" }).click();
  const slider = page.getByRole("slider", { name: "Colour" });
  await slider.focus();
  await slider.fill("90");
  await Promise.all(Array.from({ length: 10 }, () => page.keyboard.press("ArrowRight"))); // together, so that a slow computer makes no pause
  await until(() => minna.app.arrangement.look.hue === 100);
  assert.deepEqual(await page.evaluate(() => [minna.app.arrangement.look.size, minna.app.arrangement.look.hue, minna.app.steps.length]), [3, 100, 3]);
  await page.waitForTimeout(1100);
  await slider.press("ArrowRight");
  await page.keyboard.press("Control+z"); // also while it has the keyboard
  await until(() => minna.app.arrangement.look.hue === 100);
  await slider.press("ArrowRight");
  assert.equal(await page.evaluate(() => { dispatchEvent(new Event("pagehide")); return JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => localStorage[k].includes('"settings"')))).settings.app.arrangement.look.hue; }), 101, "kept at once");
  await page.keyboard.press("Escape"); // the keyboard goes to the page
  assert.equal(await width(), before - Math.round(228 * 0.17), "the column has the larger text too");
  await until(() => minna.app.arrangement.look.hue === 101 && document.activeElement.matches(".place"));
  await page.keyboard.press("Control+z");
  await until(() => minna.app.arrangement.look.hue === 100);
  await page.keyboard.press("Control+Shift+z");
  await until(() => minna.app.arrangement.look.hue === 101);
});

test("each choice in the panel is one stop, with the arrows inside", async () => {
  await start();
  await button("Make it yours").click();
  await button("Close").focus();
  const stops = [];
  for (let i = 0; i < 11; i++) {
    await page.keyboard.press("Tab");
    stops.push(await focus());
  }
  assert.deepEqual(stops, ["Clear", "Colour", "Use colour", "A colour for every part", "Auto", "Plain", "Book", "Normal", "Normal", "Show the left column", stops[10]]);
  await page.getByRole("radio", { name: "Auto" }).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await until(() => minna.app.arrangement.look.mode === "dark");
});

test("text can be read in every look, light and dark", async () => {
  await start();
  await button("Make it yours").click();
  await say("boiler");
  await page.locator("#found mark").first().waitFor();
  const low = () =>
    page.evaluate(() => {
      const c = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
      const over = (colours) => {
        for (const colour of colours) (c.fillStyle = colour), c.fillRect(0, 0, 1, 1);
        return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3);
      };
      const light = (rgb) => rgb.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      const all = [...document.querySelectorAll("aside *, .bar *")].filter((e) => e.offsetParent && !e.closest(":disabled, .looks") && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()));
      return all.flatMap((e) => {
        const behind = [];
        for (let p = e; p; p = p.parentElement) behind.unshift(getComputedStyle(p).backgroundColor);
        const [a, b] = [light(over(behind)), light(over([...behind, getComputedStyle(e).color]))].sort((x, y) => y - x);
        const ratio = (a + 0.05) / (b + 0.05);
        return ratio < 4.5 ? [`${e.innerText.slice(0, 20)} ${ratio.toFixed(2)}`] : [];
      });
    });
  for (const id of ["clear", "press", "garden", "evening", "ink", "night"])
    for (const mode of ["light", "dark"]) {
      await page.evaluate(([id, mode]) => { minna.run("look", id); minna.change("Light", (d) => { d.look.mode = mode; }); }, [id, mode]);
      await page.waitForTimeout(220);
      assert.deepEqual(await low(), [], `${id} ${mode}`);
    }
});

test("a plugin asks first, and a person chooses who draws what", async () => {
  await start();
  await page.evaluate(() => minna.run("settings"));
  await button("Turn on Another list").click();
  await page.locator(".clash").first().waitFor();
  await page.getByRole("radiogroup", { name: "List" }).getByRole("radio", { name: "Minna" }).click();
  await page.locator(".clash").first().waitFor({ state: "detached" });
  await button("Turn off Another list").click();
  await page.getByRole("radiogroup", { name: "List" }).waitFor({ state: "detached" });
});

test("what a plugin may do outside Minna is told in Settings, and it can no more when it is off", async () => {
  await start();
  await page.evaluate(() => {
    const { plugins } = minna.core;
    minna.core.plugins = async () => (await plugins()).map((p) => (p.id === "outside" ? { ...p, ...window.other } : p));
    minna.run("settings");
  });
  const row = page.locator("#plugin-outside");
  assert.match(await row.innerText(), /It asks to start programs on this computer, use the internet, read and write any file on this computer, read what you copy and show windows over other programs and keep passwords and keys on this computer\./);
  assert.equal(await page.evaluate(() => typeof window.outside), "undefined");
  await button("Turn on Outside").click();
  await until(() => window.outside);
  const said = await page.evaluate(async () => {
    const { out } = await outside.programs.run("echo", ["hi"]);
    const answer = await (await outside.internet.fetch("https://a.test/")).json();
    window.program = await outside.programs.start("echo");
    return [out, answer.method];
  });
  assert.deepEqual(said, ['["hi"] \n', "GET"]);
  // Also when the answer breaks: the browser itself would only say that it failed to fetch.
  const codes = await page.evaluate(() => Promise.all(["text", "json", "blob", "arrayBuffer", "bytes", "formData"].flatMap((how) => [(a) => a, (a) => a.clone()].map(async (which) => which(await outside.internet.fetch("https://a.test/cut"))[how]().catch((e) => e.code)))));
  assert.deepEqual(codes, Array(12).fill("outside"));
  assert.match(await row.innerText(), /On, with its files as they were \d{4}-\d\d-\d\d \d\d:\d\d\. It can start programs on this computer, use the internet, read and write any file on this computer, read what you copy and show windows over other programs and keep passwords and keys on this computer\./);

  await button("Turn off Outside").click();
  assert.equal(await page.evaluate(() => window.program.exit), null, "what it had going has stopped");
  assert.match(await page.evaluate(() => outside.programs.run("echo").catch((e) => e.name)), /AbortError/);
  // The core asks them, outside the page, and they said no.
  await page.evaluate(() => { minna.core.pluginAllow = async () => { throw { code: "power", message: "You said no, so nothing was changed." }; }; });
  await button("Turn on Outside").click();
  await page.getByText("You said no, so nothing was changed.").waitFor();
});

test("a plugin that got its yes while the page was loaded again begins by itself, and only once", async () => {
  await start();
  await page.evaluate(() => minna.run("settings"));
  // The page before asked for it, and only the core knows.
  await page.evaluate(() => minna.core.pluginAllow("outside", "1"));
  await until(() => window.outside);
  await button("Turn off Outside").waitFor();
  const first = await page.evaluateHandle(() => window.outside);
  await page.evaluate(() => minna.core.pluginAllow("clash", "1"));
  await button("Turn off Another list").waitFor();
  assert.ok(await first.evaluate((x) => x === window.outside), "the others go on as they were");
  // Turned on here, it is started once, although the core tells of it too.
  await button("Turn off Outside").click();
  await page.evaluate(() => { window.times = 0; Object.defineProperty(window, "outside", { configurable: true, set: () => window.times++ }); });
  await button("Turn on Outside").click();
  await button("Turn off Outside").waitFor();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.times), 1);
});

test("a picture and a font from the internet are shown, and neither a page nor a note can fetch any itself", async () => {
  await start();
  const asked = [];
  await page.route("https://**", (route) => (asked.push(route.request().url()), route.abort()));
  await page.evaluate(() => minna.core.pluginAllow("outside", "1"));
  await until(() => window.outside);
  const face = readFileSync("public/fonts/head.woff2").toString("base64");
  const got = await page.evaluate(async (face) => {
    const shown = async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode().catch(() => {});
      return img.naturalWidth;
    };
    const { http } = minna.core;
    window.calls = 0;
    minna.core.http = (...ask) => (window.calls++, http(...ask));
    const picture = await outside.internet.picture("https://a.test/dot.png");
    const codes = await Promise.all(["x", "missing", "huge.png", "cut"].map((p) => outside.internet.picture(`https://a.test/${p}`).catch((e) => e.code)));
    const font = new FontFace("Tide", Uint8Array.from(atob(face), (c) => c.charCodeAt(0)).buffer);
    await font.load();
    document.fonts.add(font);
    const calls = window.calls;
    return { start: picture.slice(0, 22), wide: await shown(picture), codes, font: font.status, calls, straight: await shown("https://a.test/dot.png") };
  }, face);
  assert.deepEqual(got, { start: "data:image/png;base64,", wide: 1, codes: ["outside", "outside", "big", "outside"], font: "loaded", calls: 5, straight: 0 });

  assert.ok(errors.length && errors.every((e) => /policy/i.test(e)), errors.join());
  errors.length = 0;

  // What an agent has written in a note is only text, whatever it looks like.
  const evil = ["![a](https://a.test/dot.png)", '<img src="https://a.test/dot.png">', "![[https://a.test/dot.png]]", '<iframe src="https://a.test"></iframe>', "<style>@import url(https://a.test/x.css);</style>", "![a](//a.test/dot.png)"].join("\n\n");
  const id = await page.evaluate(async (text) => (await minna.notes.create(text)).id, `Odd pictures\n\n${evil}\n`);
  await page.evaluate((id) => minna.run("open", id), id);
  await page.getByText("Odd pictures").first().waitFor();
  await page.waitForTimeout(500);
  assert.deepEqual([asked, await page.evaluate(() => window.calls)], [[], 5]);
});

test("starting over can be undone", async () => {
  await start();
  await page.evaluate(() => { minna.run("look", "night"); minna.run("settings"); });
  await button("Start over").click();
  await until(() => minna.app.arrangement.look.id === "clear" && minna.app.arrangement.pages.length === 1);
  await page.getByRole("status").getByRole("button", { name: "Undo" }).click();
  await until(() => minna.app.arrangement.look.id === "night" && minna.app.arrangement.pages.length === 2);
});

test("an empty column or bar from a plugin takes no room", async () => {
  await start();
  const box = () => page.locator(".stage").first().evaluate((e) => Object.values(e.getBoundingClientRect().toJSON()).slice(0, 4).map(Math.round));
  await page.evaluate(() => { for (const id of ["column", "bar"]) minna.add("piece", { id, mount() {} }, "test"); });
  await until(() => !document.querySelector("aside"));
  assert.deepEqual(await box(), [0, 0, 1280, 800]);
});

test("the first start: a folder, what is in it, and then the notes", async () => {
  await start({}, "?first");
  await page.getByRole("heading", { name: "Where should your notes live?" }).waitFor();
  await button("Choose a folder").click();
  await page.getByText("45 notes found.").waitFor();
  await button("Use this folder").click();
  await page.getByRole("navigation", { name: "Pages and parts" }).waitFor();
  assert.equal(await page.evaluate(() => minna.notes.all.length), 45);
});

test("calm words when the folder is away, while reading, and for what was not saved", async () => {
  await start();
  await page.evaluate(() => { minna.notes.status = { phase: "reading", done: 1000, total: 5000 }; });
  await page.getByText("4,000 notes left, newest first.").waitFor();
  await page.evaluate(() => { minna.notes.status = { phase: "away", done: 0, total: 0 }; });
  await page.getByText("Your notes folder is away.").waitFor();
  await page.evaluate(() => {
    minna.notes.status = { phase: "ready", done: 0, total: 0 };
    minna.notes.unsaved = [{ key: "a", id: null, text: "Bought a red kite", at: 1 }];
  });
  await button("Keep it as a note").click();
  await until(() => minna.notes.all.some((n) => n.title === "Bought a red kite") && !minna.notes.unsaved.length);
});

test("a phone: pages below, the column over the page, menus from below", async () => {
  await start(PHONE);
  await page.getByRole("navigation", { name: "Pages", exact: true }).getByRole("button", { name: "Back to Lisbon" }).tap();
  assert.equal(await page.evaluate(() => minna.app.page), "lisbon");
  await button("Everything").tap();
  await page.locator("aside").getByRole("button", { name: "Diary", exact: true }).tap();
  assert.equal(await page.evaluate(() => minna.app.page), "part:diary");
  assert.equal(await page.locator("aside").isVisible(), false);
  await button("More for this page").tap();
  await page.waitForTimeout(300);
  const menu = await page.locator(".menu").boundingBox();
  assert.deepEqual([menu.x, menu.width, Math.round(menu.y + menu.height)], [0, 390, 844]);
  await page.touchscreen.tap(200, 100);
  await page.locator(".menu").waitFor({ state: "detached" });
  await button("Find").tap();
  await page.keyboard.insertText("sardines");
  await page.locator("#found .row").first().waitFor();
  assert.equal((await page.locator("aside").boundingBox()).width, 390);
  assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 390);
});

// ------------------------------------------------------------------ when something fails, or is slow

/** Replaces something of the core in the page. `how`: "busy" and "changed" fail, a number is so many milliseconds slower. */
const having = (name, how) =>
  page.evaluate(([name, how]) => {
    const was = minna.core[name];
    minna.core[name] = async (...args) => {
      if (typeof how === "string") throw { code: how, message: "" };
      await new Promise((ok) => setTimeout(ok, how));
      return was(...args);
    };
    window.usual = () => { minna.core[name] = was; };
  }, [name, how]);
const usual = () => page.evaluate(() => window.usual());
/** Holds a key: one press, then what the keyboard repeats. */
const hold = async (key) => {
  for (let i = 0; i < 8; i++) {
    await page.keyboard.down(key);
    await page.waitForTimeout(30);
  }
  await page.keyboard.up(key);
};
/** Failures are also written in the console. Those that were meant are no errors here. */
const meant = () => { errors.length = 0; };

test("a start with the folder away keeps every page, and goes on when it is back", async () => {
  await start();
  await page.evaluate(() => minna.change("A page", (d) => { d.pages.push({ id: "kept", name: "Kept", layout: "tidy", root: null }); }));
  await page.waitForTimeout(400);
  await page.goto(app.url + "?away");
  await page.getByRole("heading", { name: "Your notes could not be opened" }).waitFor();
  assert.equal(await page.getByText("Where should your notes live?").count(), 0);
  await page.keyboard.press("Control+b");
  await page.keyboard.press("Control+,");
  await page.waitForTimeout(400);
  assert.equal(await page.locator("dialog").count(), 0);
  await page.evaluate(() => dispatchEvent(new Event("plugged")));
  await page.locator("aside").waitFor();
  assert.deepEqual(await names("Pages"), ["Today", "Back to Lisbon", "Kept"]);
  meant();
});

test("a folder that is open already is no first start, and the reason stays", async () => {
  await start({}, "?running");
  await page.waitForTimeout(5500);
  await page.getByText("Minna already has this folder open.").first().waitFor();
  assert.equal(await page.getByText("Where should your notes live?").count(), 0);
  await button("Try again").waitFor();
  meant();
});

test("yes is only for the code the question was about", async () => {
  await start();
  await page.evaluate(() => {
    minna.run("settings");
    const { plugins, pluginAllow } = minna.core;
    window.offer = "1";
    window.allowed = [];
    minna.core.plugins = async () => (await plugins()).map((p) => (p.id === "clash" ? { ...p, offer: window.offer } : p));
    minna.core.pluginAllow = async (id, offer) => {
      if (offer !== window.offer) throw { code: "changed", message: "" };
      window.allowed.push(offer);
      return pluginAllow(id, offer);
    };
  });
  const yes = button("Turn on Another list");
  await page.evaluate(() => { window.offer = "2"; }); // the window has not been told
  await yes.click();
  await page.getByText("The files of Another list have just changed.").waitFor();
  assert.deepEqual(await page.evaluate(() => window.allowed), []);
  await yes.click();
  await until(() => minna.plugins.running.includes("clash"));
  assert.equal(await focus(), "Turn off");
  assert.deepEqual(await page.evaluate(() => window.allowed), ["2"]);
});

test("nothing is said to be done that was not", async () => {
  await start();
  const said = () => page.locator(".message span").innerText();
  const make = async (words) => {
    await button("New part").click();
    await page.keyboard.insertText(words);
    await page.locator(".menu .mi").first().waitFor();
    await page.keyboard.press("Enter");
    await page.locator(".message").waitFor();
  };
  await having("setParts", "busy");
  await make("kites");
  assert.match(await said(), /Another program is using the file/);
  await more("Everything else");
  assert.equal(await button("Remove this part").count(), 0);
  await page.keyboard.press("Escape");
  await usual();
  await make("bread");
  assert.match(await said(), /Bread is a part now/);
  await having("setParts", "busy");
  await more("Bread");
  await button("Remove this part").click();
  await page.locator(".message", { hasText: "Another program" }).waitFor();
  assert.ok(await page.evaluate(() => !!minna.notes.part("bread")));
  assert.equal(await page.locator(".message").getByRole("button", { name: "Undo" }).count(), 0);
  await usual();
  await having("gather", "busy");
  await make("sails");
  assert.match(await said(), /Another program is using the file/);
  assert.equal(await page.evaluate(() => minna.notes.parts.some((p) => p.about === "sails")), false);
  meant();
});

test("undoing a new part goes back to the page before, with the keyboard on the page", async () => {
  await start();
  await button("New part").click();
  await page.keyboard.insertText("kites");
  await page.locator(".menu .mi").first().waitFor();
  await page.keyboard.press("Enter");
  await until(() => minna.app.page === "part:kites" && document.activeElement !== document.body);
  await page.keyboard.press("Control+z");
  await until(() => minna.app.page === "today");
  await page.getByText("A part that is gone").waitFor({ state: "detached" });
  await say("diary beside italian");
  await page.keyboard.press("Enter");
  await until(() => document.activeElement.matches(".place, main *"));
});

test("a held Enter and a double click do a thing once", async () => {
  await start();
  await button("New part").focus();
  await hold("Enter");
  await page.locator(".menu").waitFor();
  assert.equal(await page.evaluate(() => minna.app.steps.length), 0);
  await page.keyboard.press("Escape");
  await having("create", 200);
  await say("zzkite flying");
  await button("Keep it as a note").dblclick();
  await until(() => minna.notes.all.some((n) => n.title === "zzkite flying"));
  await page.evaluate(() => { minna.notes.unsaved = [{ key: "a", id: null, text: "Bought a red kite", at: 1 }]; });
  await button("Keep it as a note").dblclick();
  await until(() => !minna.notes.unsaved.length);
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => minna.notes.all.filter((n) => /zzkite|red kite/.test(n.title)).length), 2);
});

test("Enter in Add never takes what was found for other words", async () => {
  await start();
  await button("Add to this page").click();
  await page.keyboard.insertText("boiler service");
  await page.locator(".menu .mi", { hasText: "Boiler service" }).last().waitFor();
  await having("search", 300);
  await page.getByLabel("What to add").fill("sardines cac");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
  assert.equal(await shape(), TODAY);
});

test("one word and Enter opens what was found, and changes nothing", async () => {
  await start();
  await say("light");
  await page.getByText("Use light colours.").waitFor();
  await page.locator("#found .row").first().waitFor();
  await page.keyboard.press("Enter");
  await until(() => minna.app.remembered.open?.beside);
  assert.equal(await page.evaluate(() => minna.app.steps.length), 0);
});

test("a message can be used while a dialog is open, and the dialog has a name", async () => {
  await start();
  await page.evaluate(() => { minna.run("settings"); minna.say("Something", { title: "Do", run: () => { window.done = true; } }); });
  await page.getByRole("dialog", { name: "Settings" }).waitFor();
  await button("Do").click();
  assert.equal(await page.evaluate(() => window.done), true);
});

test("a search is not there the next time Minna starts", async () => {
  await start();
  await say("boiler");
  await page.locator("#found .row").first().waitFor();
  await page.waitForTimeout(400);
  const next = await context.newPage(); // a window of its own, as a new start is
  await next.goto(app.url);
  await next.getByRole("list", { name: "Pages" }).waitFor({ timeout: 10_000 });
});

test("text of any size: the frame follows, and nothing is cut or outside the window", async () => {
  await start();
  const height = (name) => page.getByText(name, { exact: true }).last().evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().height; });
  const all = async () => {
    const got = [await height("Index")];
    await button("More for this page").click();
    got.push(await height("Make a copy of this page"));
    await page.keyboard.press("Escape");
    await page.evaluate(() => minna.run("settings"));
    got.push(await height("Your notes"));
    await page.keyboard.press("Escape");
    return got;
  };
  const size = (n) => page.evaluate((n) => minna.change("", (d) => { d.look.size = n; }), n);
  const before = await all();
  await size(3);
  for (const [i, now] of (await all()).entries()) assert.ok(now > before[i] * 1.1 && now < before[i] * 1.25, `${i}: ${before[i]} and ${now}`);
  for (const [width, height] of [[1024, 700], [768, 700], [390, 844], [360, 480]]) {
    await page.setViewportSize({ width, height });
    const within = async (what) => {
      await page.waitForTimeout(300);
      // On a busy computer a menu may still be on its way in.
      await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect.getComputedTiming().endTime < Infinity).map((a) => a.finished.catch(() => {}))));
      const out = await page.evaluate(() => [...document.querySelectorAll("main > .slot > .bar button, main > .slot > .bar input, .menu, .menu .mi, dialog, dialog button, .message")].filter((e) => e.checkVisibility()).flatMap((e) => {
        const r = e.getBoundingClientRect();
        return r.left < -1 || r.right > innerWidth + 1 || (e.matches(".menu, dialog, .message") && (r.top < -1 || r.bottom > innerHeight + 1)) ? [e.ariaLabel ?? e.innerText ?? e.className] : [];
      }));
      assert.deepEqual(out, [], `${what} at ${width}`);
    };
    await within("the bar");
    for (const name of ["Add to this page", "More for this page"]) {
      await button(name).click();
      await within(name);
      await page.keyboard.press("Escape");
    }
    for (const id of ["settings", "help"]) {
      await page.evaluate((id) => minna.run(id), id);
      await within(id);
      assert.ok(await page.locator("dialog").evaluate((e) => [...e.querySelectorAll("li")].every((li) => li.scrollWidth <= li.clientWidth) && e.scrollWidth <= e.clientWidth), `a row is wider than the others in ${id} at ${width}`);
      await page.keyboard.press("Escape");
    }
  }
  // On a phone the bar and the pages below follow too.
  await page.setViewportSize({ width: 390, height: 844 });
  const bars = async () => {
    await page.waitForTimeout(300);
    return page.evaluate(() => ["main > .slot > .bar", "nav[aria-label=Pages]"].map((q) => document.querySelector(q).getBoundingClientRect().height));
  };
  const large = await bars();
  await size(1);
  for (const [i, small] of (await bars()).entries()) assert.ok(large[i] > small * 1.12, `${i}: ${small} and ${large[i]}`);
});

test("words of the app are not marked, but what one reads, and what a plugin shows, are", async () => {
  await start();
  const marked = async (what, options) => {
    await what.dblclick(options);
    return page.evaluate(() => String(getSelection()).trim());
  };
  assert.equal(await marked(page.locator("aside").getByText("Minna", { exact: true }).first()), "");
  await page.evaluate(() => {
    minna.add("piece", { id: "help", title: "Help", mount: (el) => void (el.textContent = "Theirs") }, "test");
    minna.run("help");
  });
  assert.equal(await marked(page.getByText("Theirs", { exact: true }), { position: { x: 20, y: 10 } }), "Theirs");
  await page.keyboard.press("Escape");
  await page.evaluate(() => minna.run("open", "The house/Boiler service"));
  await page.locator("section.beside").waitFor();
  await page.waitForTimeout(500);
  const { x, y } = await page.locator("section.beside .ed p").first().boundingBox();
  await page.mouse.move(x + 1, y + 12);
  await page.mouse.down();
  await page.mouse.move(x + 200, y + 12, { steps: 5 });
  await page.mouse.up();
  const words = await page.evaluate(() => String(getSelection()).trim());
  assert.match(words, /^The boiler showed/);
  await page.evaluate(() => addEventListener("copy", () => (window.copied = String(getSelection()).trim())));
  await page.keyboard.press("Control+c");
  assert.equal(await page.evaluate(() => window.copied), words);
  await page.mouse.click(120, 540); // beside it, among the app's own
  assert.equal(await page.evaluate(() => String(getSelection())), "");
  await page.keyboard.press("Control+a");
  assert.doesNotMatch(await page.evaluate(() => String(getSelection())), /Make it yours|Settings/);
  await page.evaluate(() => minna.run("settings"));
  assert.equal(await marked(page.getByText("Plugins change what Minna")), "");
  assert.notEqual(await marked(page.locator("dialog .path")), "");
});

test("Five questions is off until somebody wants it, and off it leaves no button", async () => {
  await start();
  const quiz = button("Five questions").first();
  await until(() => minna.questions.ready && minna.notes.status.phase === "ready");
  for (const go of ["today", "part:italian", "note:The house/Boiler service"]) {
    await page.evaluate((go) => minna.go(go), go);
    await until(() => document.querySelector("main [data-leaf] .slot")?.innerText.trim());
    assert.equal(await page.getByRole("button", { name: /^(Five questions|Question)$/ }).count(), 0, go);
  }
  // A page of its own that was open the last time shows the notes instead.
  await page.evaluate(() => minna.go("form:quiz"));
  await page.locator("main [data-note]").first().waitFor();
  await page.evaluate(() => minna.run("settings"));
  await button("Turn on Five questions").click();
  await button("Turn off Five questions").click();
  await button("Turn on Five questions").click();
  await button("Turn off Five questions").waitFor();
  await page.keyboard.press("Escape");
  await quiz.waitFor();
});

test("Five questions is listed when there is a question, from the first moment of the next start", async () => {
  await start();
  await page.evaluate(() => minna.allow("flashcards", ""));
  const quiz = page.locator('.foot [data-drag="form:quiz"]');
  await quiz.waitFor();
  const ask = (some) => page.evaluate((some) => {
    window.all ??= minna.questions.all;
    minna.core.questions = async () => (some ? window.all.slice(0, 1) : []);
    minna.notes.apply({ seq: 9e9, by: "outside", renamed: [], files: [], notes: [], removed: [], parts: null, stale: { questions: true, index: false, changes: false, plugins: false } });
  }, some);
  await page.waitForTimeout(500);
  await page.addInitScript(() => {
    window.lacked = 0;
    new MutationObserver(() => { const foot = document.querySelector(".foot"); if (foot && !foot.querySelector('[data-drag="form:quiz"]')) window.lacked++; }).observe(document, { childList: true, subtree: true });
  });
  await page.reload();
  await quiz.waitFor();
  await until(() => minna.questions.ready);
  assert.equal(await page.evaluate(() => window.lacked), 0);
  await page.evaluate(stub);

  await ask(false);
  await quiz.waitFor({ state: "detached" });
  await say("quiz me");
  await page.getByText("There are no questions yet. Write one in any note").waitFor();
  await page.keyboard.press("Escape");
  await page.evaluate(() => minna.go("form:quiz"));
  await page.getByText("No questions yet.").waitFor();
  await ask(true);
  await quiz.waitFor();
  await page.getByText("Question 1 of 1").waitFor();
});

test("quick capture is off until somebody wants it, and then a line from its small window is a note in the inbox", async () => {
  await start();
  const inbox = () => page.evaluate(() => minna.notes.all.filter((n) => n.folder === "inbox").map((n) => n.title));
  const before = await inbox();
  assert.deepEqual(await page.evaluate(() => Object.keys(computer.windows)), []);
  await page.evaluate(() => minna.run("settings"));
  await button("Turn on Quick capture (Alt Shift N)").click();
  await until(() => computer.windows["capture.html"] === "hide");
  // The key shows it and takes it away again. "Another program" may have it.
  for (const how of ["show", "hide", "show"]) {
    await page.evaluate(() => computer.press("Alt Shift N"));
    await until((how) => computer.windows["capture.html"] === how, how);
  }
  const small = await context.newPage();
  small.on("pageerror", (e) => errors.push(e.message));
  await small.setViewportSize({ width: 620, height: 96 });
  await small.goto(`${app.url}capture.html`);
  await small.getByText("Enter keeps it in your inbox.").waitFor();
  const field = small.locator("input");
  assert.equal(await field.evaluate((e) => e === document.activeElement), true);
  await small.waitForFunction((look) => document.documentElement.style.cssText === look, await page.evaluate(() => document.documentElement.style.cssText));

  await page.evaluate(() => { window.create = minna.core.create; minna.core.create = async () => { throw { code: "full", message: "the disk is full" }; }; });
  await field.fill("Ask Noor about Porto");
  await field.press("Enter");
  await small.getByText("This was not kept: the disk is full").waitFor();
  assert.equal(await field.inputValue(), "Ask Noor about Porto");
  await page.evaluate(() => void (minna.core.create = window.create));
  await field.press("Enter");
  await small.waitForFunction(() => document.querySelector("input").value === "");
  await until(() => computer.windows["capture.html"] === "hide");
  assert.deepEqual(await inbox(), ["Ask Noor about Porto", ...before]);

  // What is typed while a line is on its way stays, and so does the window.
  await page.evaluate(() => {
    computer.press("Alt Shift N");
    minna.core.create = async (...all) => (await new Promise((go) => (window.goOn = go)), window.create(...all));
  });
  await until(() => computer.windows["capture.html"] === "show");
  for (const [sent, then, left] of [["Buy rye", " Call Noor", " Call Noor"], ["Pay the rent", "", ""]]) {
    await field.fill(sent);
    await field.press("Enter");
    await until(() => window.goOn);
    await field.pressSequentially(then);
    await page.evaluate(() => (window.goOn(), void (window.goOn = null)));
    await until((title) => minna.notes.all.some((n) => n.title === title), sent);
    await small.waitForTimeout(300);
    assert.equal(await field.inputValue(), left);
    assert.equal(await page.evaluate(() => computer.windows["capture.html"]), left ? "show" : "hide");
  }
  await page.evaluate(() => { minna.core.create = window.create; });
  for (const _ of [1, 2]) await page.evaluate(() => minna.undo());
  await until((n) => minna.notes.all.filter((x) => x.folder === "inbox").length === n, before.length + 1);

  await field.fill("Half a thou");
  await field.press("Escape");
  await small.waitForTimeout(100);
  assert.equal(await field.inputValue(), "Half a thou");
  await button("Turn off Quick capture (Alt Shift N)").click();
  await until(() => !Object.keys(computer.windows).length);
  assert.equal((await inbox()).length, before.length + 1);
  await page.keyboard.press("Escape");
  await page.evaluate(() => minna.undo());
  await until((n) => minna.notes.all.filter((x) => x.folder === "inbox").length === n, before.length);
});

test("a plugin that waits for a yes is told of in a quiet line, until it is answered or put away", async () => {
  await start();
  const line = page.locator(".waits");
  const told = () => line.getByText("is off until you say what it may do.").waitFor();
  const gone = () => line.waitFor({ state: "detached" });
  const upgraded = () => page.evaluate(() => computer.upgraded("quick-capture"));
  assert.equal(await line.count(), 0);
  // It comes while one writes in the search, and takes neither the keyboard nor a letter.
  await page.keyboard.press("Control+f");
  await page.keyboard.type("boil");
  await upgraded();
  await told();
  await page.keyboard.type("er ");
  assert.equal(await page.evaluate(() => document.activeElement.value), "boiler ");
  assert.equal(await page.locator("dialog").count(), 0);
  await page.evaluate(() => minna.run("settings"));
  await page.locator("#plugin-quick-capture").getByText("Off until you say what it may do. It can read what you copy").waitFor();
  await page.keyboard.press("Escape");
  // A question that went away without an answer leaves it.
  await page.evaluate(() => { window.real = minna.core.pluginAllow; minna.core.pluginAllow = async () => { throw { code: "power", message: "The question went away." }; }; });
  await button("See what it asks").click();
  await page.getByText("The question went away.").waitFor();
  await told();
  // Put away, also after a new start, and in the settings all the time.
  await line.getByRole("button", { name: "Not now" }).click();
  await gone();
  await page.waitForTimeout(600);
  await page.reload();
  await page.waitForFunction(() => window.minna?.notes.all.length);
  await page.evaluate(() => computer.upgraded("quick-capture"));
  await page.evaluate(() => minna.run("settings"));
  await page.locator("#plugin-quick-capture").getByText("Off until you say what it may do").waitFor();
  assert.equal(await line.count(), 0);
  await button("Turn on Quick capture (Alt Shift N)").click();
  await page.locator("#plugin-quick-capture").getByText("Comes with Minna. It can").waitFor();
  await until(() => computer.windows["capture.html"] === "hide");
  // A yes from the line itself.
  await start();
  await upgraded();
  await button("See what it asks").click();
  await gone();
  await until(() => computer.windows["capture.html"] === "hide");
});

test("a dialog closes when one presses outside it, not inside it or while marking words", async () => {
  await start();
  const dialog = page.locator("dialog");
  for (const id of ["settings", "help", "agent", "find", "yours"]) {
    await page.evaluate((id) => (minna.app.dialog = id), id);
    await dialog.waitFor();
    const { x, y, width } = await dialog.boundingBox();
    await page.mouse.click(x + 6, y + 6);
    await page.mouse.move(x + width - 20, y + 20);
    await page.mouse.down();
    await page.mouse.move(x + width + 60, y + 20, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    assert.equal(await dialog.count(), 1, id);
    await page.mouse.click(x + width + 60, y + 20);
    await dialog.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => minna.app.dialog), null);
  }
});

test("what to say to an agent is one press away, and copied with the real folder", async () => {
  await start();
  await page.evaluate(() => { window.copied = []; navigator.clipboard.writeText = async (text) => void window.copied.push(text); });
  const dialog = page.getByRole("dialog", { name: "Let an agent help" });
  await button("Let an agent help").focus();
  await page.keyboard.press("Enter");
  await dialog.waitFor();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await dialog.getByText("Copied", { exact: true }).waitFor();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("ArrowDown");
  await dialog.getByText("Copied", { exact: true }).waitFor({ state: "detached" });
  assert.match(await dialog.locator("blockquote").innerText(), /AGENTS.md there first.* up to ten questions .* don't change my own words\.$/);
  await button("Copy").click();
  await until(() => window.copied.length === 2);
  assert.equal(await page.evaluate(() => window.copied[1]), await dialog.locator("blockquote").innerText());
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("ArrowUp");
  const [text] = await page.evaluate(() => window.copied);
  assert.ok(text.startsWith(`My notes are in ${await page.evaluate(() => minna.notes.folder)}. Read AGENTS.md there first`));
  assert.equal(await dialog.locator("blockquote").innerText(), text);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.equal(await focus(), "Let an agent help");
  await page.keyboard.press("?");
  await page.getByRole("dialog", { name: "How this works" }).getByRole("button", { name: "Let an agent help" }).click();
  await dialog.waitFor();
  await context.close();
  await start(PHONE);
  await button("Everything").click();
  await button("How this works").waitFor();
  assert.equal(await button("Let an agent help").count(), 0);
});

test("a plugin is asked for in one's own words, from Settings too", async () => {
  await start();
  await page.evaluate(() => { window.copied = []; navigator.clipboard.writeText = async (text) => void window.copied.push(text); minna.run("settings"); });
  await button("Make one with an agent").click();
  const dialog = page.getByRole("dialog", { name: "Let an agent help" });
  const field = dialog.getByLabel("What would you like to change?");
  await until(() => document.activeElement.placeholder === "Show my recipes as cards with big pictures");
  assert.equal(await dialog.getByRole("radio", { name: "Change how Minna looks or works" }).isChecked(), true);
  assert.equal(await button("Copy").isDisabled(), true);
  assert.match(await dialog.locator("p").innerText(), /does nothing until you turn it on in Settings/);
  await page.keyboard.type("  ");
  assert.equal(await button("Copy").isDisabled(), true);
  await field.fill("Show the time in the bar.");
  assert.match(await dialog.locator("blockquote").innerText(), /, shown by an app called Minna\. Read \.minna\/PLUGINS\.md .* does this: Show the time in the bar\. Don't change my notes\./);
  await button("Copy").click();
  await dialog.getByText("Copied", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.copied[0]), await dialog.locator("blockquote").innerText());
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await button("Let an agent help").click();
  assert.equal(await dialog.getByRole("radio", { name: "Tidy my notes" }).isChecked(), true);
  assert.match(await dialog.locator("p").innerText(), /Everything it changes can be undone\.$/);
  await dialog.getByText("Change how Minna looks or works").click();
  assert.equal(await page.evaluate(() => document.activeElement.type), "radio");
  assert.equal(await field.inputValue(), "Show the time in the bar.", "nothing typed is lost");
});

test("a dialog that is opened as another closes stays open", async () => {
  await start();
  await page.evaluate(() => minna.run("settings"));
  await page.locator("dialog").waitFor();
  await page.evaluate(() => { document.querySelector("dialog").close(); minna.run("help"); });
  await page.waitForTimeout(200);
  await page.getByRole("dialog", { name: "How this works" }).waitFor();
  await page.keyboard.press("Escape");
  await page.locator("dialog").waitFor({ state: "detached" });
});

test("what is new since one last looked, and how much waits, is told in the column", async () => {
  await start();
  const sign = (id) => page.locator(`.foot [data-drag="form:${id}"] small`);
  assert.equal(await sign("night").innerText(), "new");
  assert.equal(await sign("index").count(), 0);
  await button("What changed").click();
  await sign("night").waitFor({ state: "detached" });
  await page.waitForTimeout(400);
  await page.reload();
  await button("What changed").waitFor();
  await until(() => minna.changes.all.length);
  assert.equal(await sign("night").count(), 0);
  await page.evaluate(() => minna.allow("flashcards", ""));
  await page.evaluate(() => minna.add("form", { ...minna.get("form", "quiz"), waits: () => 12 }, "test"));
  await until(() => document.querySelector('.foot [data-drag="form:quiz"] small')?.innerText === "12");
});

test("Settings and Help close with a cross, and the keys are a second step", async () => {
  for (const options of [{}, PHONE]) {
    await start(options);
    for (const id of ["settings", "help"]) {
      await page.evaluate((id) => minna.run(id), id);
      await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
    }
    if (options === PHONE) return;
    await page.evaluate(() => minna.run("help"));
    assert.equal(await page.locator("dt").first().isVisible(), false);
    await page.getByText("Keys", { exact: true }).click();
    assert.equal(await page.locator("dt").first().isVisible(), true);
    await context.close();
  }
});

test("a message lies at the foot of the window, above the phone's bar, and its Undo can be pressed", async () => {
  for (const [options, size] of [[{}, 1], [{ viewport: { width: 768, height: 800 } }, 3], [PHONE, 3]]) {
    await start(options);
    await page.evaluate((size) => {
      minna.change("", (d) => { d.look.size = size; });
      minna.say("Boiler service is in The house now.", { title: "Undo", run: () => { window.undone = true; } });
    }, size);
    await page.waitForTimeout(300);
    const [message, foot, width] = await page.evaluate(() => [document.querySelector(".message").getBoundingClientRect().toJSON(), document.querySelector("nav[aria-label=Pages]")?.getBoundingClientRect().top ?? innerHeight, innerWidth]);
    assert.ok(message.bottom < foot && message.bottom > foot - 40, JSON.stringify([message, foot]));
    assert.ok(Math.abs(message.left + message.right - width) < 3, JSON.stringify(message));
    if (size === 1) assert.ok(message.height < 44);
    await page.locator(".message").getByRole("button", { name: "Undo" }).click();
    assert.ok(await page.evaluate(() => window.undone));
    if (options !== PHONE) await context.close();
  }
});

test("a second quick note can be written while a message shows, and pressing it does not move the field", async () => {
  await start();
  const field = page.getByPlaceholder("Write anything");
  await field.click();
  for (const words of ["", "Figs"]) {
    await field.fill(words);
    await page.evaluate(() => { window.undone = false; minna.say("Kept in your inbox.", { title: "Undo", run: () => { window.undone = true; } }); });
    await page.locator(".message").getByRole("button", { name: "Undo" }).click();
    assert.ok(await page.evaluate(() => window.undone));
    assert.ok(await field.evaluate((e) => e === document.activeElement));
  }
});

test("the name of a page is whole in every window, with any size of text", async () => {
  await start();
  for (const size of [1, 3])
    for (const width of [768, 900, 1024, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate((size) => minna.change("", (d) => { d.look.size = size; }), size);
      for (const id of ["today", "part:house"]) {
        await page.evaluate((id) => minna.go(id), id);
        await page.waitForTimeout(300);
        assert.ok(await page.locator("#page-name").evaluate((e) => e.scrollWidth <= e.clientWidth), `${id} at ${width}, size ${size}`);
        const [pencil, bar] = [await button("A whole page to write on").boundingBox(), await page.locator("main > .slot > .bar").boundingBox()];
        assert.ok(Math.abs(pencil.y + pencil.height / 2 - bar.y - bar.height / 2) < 3, JSON.stringify([pencil, bar]));
      }
    }
});

test("the card of a look has the colours of the look, and names have room", async () => {
  await start();
  await button("Make it yours").click();
  const paper = (q) => page.locator(q).first().evaluate((e) => { const c = new OffscreenCanvas(1, 1).getContext("2d"); c.fillStyle = getComputedStyle(e).backgroundColor; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data].join(); });
  for (const name of ["Clear", "Evening", "Night", "Garden"]) {
    await button(name).click();
    await page.waitForTimeout(300);
    assert.equal(await paper(`.looks button:has-text("${name}")`), await paper(name === "Garden" ? ".tint" : "main"), name);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme === "dark"), name === "Evening" || name === "Night", `${name} is light or dark`);
  }
  assert.ok(await button("Evening").evaluate((e) => e.querySelector("i").getBoundingClientRect().left - e.querySelector("b").getBoundingClientRect().right >= 8));
  assert.ok(await page.getByRole("radio", { name: "Like the rest" }).evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return e.clientWidth - r.getBoundingClientRect().width >= 12; }));
});

test("a quick note goes into the part whose page is open, and shows there at once", async () => {
  await start();
  const field = page.getByLabel("Write a quick note, then press Enter");
  const written = (title) => page.evaluate((title) => minna.notes.all.find((n) => n.title === title)?.folder, title);
  await page.evaluate(() => minna.go("part:diary"));
  await page.getByPlaceholder("Write in Diary").fill("Walked in the snow");
  await field.press("Enter");
  await page.locator(".message", { hasText: "Kept in Diary." }).waitFor();
  assert.equal(await written("Walked in the snow"), "Diary");
  await page.locator(".place").getByText("Walked in the snow").first().waitFor();
  await page.locator(".message").getByRole("button", { name: "Undo" }).click();
  await until(() => !minna.notes.all.some((n) => n.title === "Walked in the snow"));
  // No folder of its own, or several parts: the inbox.
  for (const id of ["part:lisbon", "part:rest", "today"]) {
    await page.evaluate((id) => minna.go(id), id);
    await page.getByPlaceholder("Write anything").fill(`A thought on ${id.replace(":", " ")}`);
    await field.press("Enter");
    await page.locator(".message", { hasText: "Kept in your inbox." }).waitFor();
    assert.equal(await written(`A thought on ${id.replace(":", " ")}`), "inbox", id);
  }
});

test("the pen in the field and N write in the part that is open, and the page says so", async () => {
  await start();
  const place = (where) => page.locator(".write .quiet", { hasText: `Kept while you write, ${where}` }).waitFor();
  const pen = button("A whole page to write on");
  const ways = [["part:diary", () => pen.click(), "in Diary."], ["part:house", () => page.keyboard.press("n"), "in The house."], ["part:lisbon", () => pen.click(), "in your inbox."], ["today", () => page.keyboard.press("n"), "in your inbox."]];
  for (const [id, write, where] of ways) {
    await page.evaluate((id) => minna.go(id), id);
    await until((id) => minna.app.page === id, id);
    await write();
    await place(where);
    await page.locator(".write [contenteditable]").first().click();
    await page.keyboard.type(`Words from ${id.replace(":", " ")}`);
    await until((title) => minna.notes.all.some((n) => n.title === title), `Words from ${id.replace(":", " ")}`);
  }
  assert.deepEqual(await page.evaluate(() => minna.notes.all.filter((n) => n.title.startsWith("Words from")).map((n) => n.folder).sort()), ["Diary", "The house", "inbox", "inbox"]);
  await context.close();
  await start(PHONE);
  await page.evaluate(() => minna.go("part:diary"));
  await button("Write").click();
  await place("in Diary.");
});

/** So many days with a heron, the newest last. */
const herons = (count) => page.evaluate((count) => {
  const ids = Array.from({ length: count }, (_, i) => `Diary/Heron ${i}`);
  const first = minna.notes.all.find((n) => n.kind === "day");
  const notes = ids.map((id, i) => ({ ...first, id, title: `A walk by the lake ${i}`, date: new Date(Date.UTC(2025, 11, 1 + i)).toISOString().slice(0, 10) }));
  minna.notes.apply({ seq: 1e6, by: "outside", renamed: [], removed: [], files: [], notes, parts: null, stale: { questions: false, index: false, changes: false, plugins: false } });
  const hits = ids.toReversed().slice(0, 50).map((note) => ({ note, question: null, text: "Saw the heron again.", marks: [[8, 13]], at: null }));
  minna.core.search = async () => ({ hits, total: count, via: null, loose: false });
}, count);

test("what is found says its day, and the bar says how many there are", async () => {
  await start();
  await herons(31);
  await say("heron");
  const row = page.locator("#found .row");
  await row.nth(30).waitFor();
  assert.equal(await row.first().locator("time").innerText(), "31 December 2025, Diary");
  await page.locator(".picked .sum", { hasText: /^31 days$/ }).waitFor();
  assert.ok(await page.evaluate(() => minna.app.pick.notes.includes("Diary/Heron 30")));
  await context.close();
  await start();
  await herons(300);
  await say("heron");
  await page.locator(".picked .sum", { hasText: "300 notes, the best 50 marked" }).waitFor();
});

test("the day of what is found takes nothing from its name or its reason", async () => {
  for (const options of [PHONE, { viewport: { width: 1024, height: 700 } }]) {
    await start(options);
    await page.evaluate(() => (minna.app.look.size = 3));
    await herons(3);
    if (options === PHONE) await button("Find").click();
    else await page.keyboard.press("/");
    await page.keyboard.insertText("heron");
    await page.locator("#found .row").nth(2).waitFor();
    const [row, name, reason, day] = await page.locator("#found .row").first().evaluate((e) => [e, ...["b", "span", "time"].map((s) => e.querySelector(s))].map((x) => ({ width: x.clientWidth || x.getBoundingClientRect().width, cut: x.scrollWidth > x.clientWidth + 1, y: x.getBoundingClientRect().y })));
    assert.ok(name.width > row.width - 30 && reason.width > row.width - 30, JSON.stringify([row, name, reason]));
    assert.ok(day.y > reason.y && !day.cut, JSON.stringify(day));
    if (options === PHONE) await context.close();
  }
});

test("a new part gathers by itself, or has notes put in it", async () => {
  await start();
  const make = async (name, kind) => {
    await button("New part").click();
    await page.keyboard.type(name);
    await button(kind).click();
    await until((name) => minna.notes.parts.some((p) => p.title === name) && minna.app.page.startsWith("part:"), name);
    return page.evaluate((name) => { const { about, folders } = minna.notes.parts.find((p) => p.title === name); return [about, folders]; }, name);
  };
  assert.deepEqual(await make("Bread", "Gathers notes by itself"), ["Bread", []]);
  assert.deepEqual(await make("Choir", "You put notes in yourself"), ["", ["Choir"]]);
  await page.getByPlaceholder("Write in Choir").fill("Rehearsal on Monday");
  await page.keyboard.press("Enter");
  await until(() => minna.notes.all.some((n) => n.id === "Choir/Rehearsal on Monday"));
});

test("nothing is new before something outside Minna has changed", async () => {
  await start();
  await page.evaluate(async () => {
    const { list } = await minna.core.changes(0, "outside");
    window.list = [];
    minna.core.changes = async () => ({ list: window.list, more: false });
    window.tell = (some) => { window.list = some; minna.notes.apply({ seq: 9e9, by: "outside", renamed: [], removed: [], files: [], notes: [], parts: null, stale: { questions: false, index: false, changes: true, plugins: false } }); };
    window.tell([]);
    window.one = list.slice(0, 1);
  });
  const sign = page.locator('.foot [data-drag="form:night"] small');
  await sign.waitFor({ state: "detached" });
  await page.evaluate(() => window.tell(window.one));
  await sign.waitFor();
});

test("the field for writing has room for its words, or is only its pencil", async () => {
  await start({ viewport: { width: 768, height: 800 } });
  assert.equal(await page.getByPlaceholder("Write anything").isVisible(), false);
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.getByPlaceholder("Write anything").waitFor();
  assert.ok(await page.locator(".jot :is(input, textarea)").first().evaluate((e) => {
    const c = new OffscreenCanvas(1, 1).getContext("2d");
    const s = getComputedStyle(e);
    c.font = s.font;
    return c.measureText(e.placeholder).width <= e.clientWidth; // of a field that is without its padding
  }));
});

test("the ring around a row lies inside it, and the greys have the hue of the look", async () => {
  await start();
  await say("boiler");
  await page.locator("#found .row").first().waitFor();
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).outlineOffset), "-2px");
  const column = () => page.locator("aside").first().evaluate((e) => { const c = new OffscreenCanvas(1, 1).getContext("2d"); c.fillStyle = getComputedStyle(e).backgroundColor; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data]; });
  const [red, , blue] = await column();
  assert.ok(blue > red);
  await page.evaluate(() => minna.run("look", "press"));
  await until(() => document.documentElement.style.getPropertyValue("--h") === "27");
  const [r, , b] = await column();
  assert.ok(r > b);
});

test("the first day: a folder is made, one that is there is asked about, and an empty one is a friendly beginning", async () => {
  await start({}, "?first");
  await page.evaluate(() => { minna.core.makeFolder = async () => ({ path: "Documents/Minna", made: false }); });
  await button("Make a folder for me").click();
  await page.getByText("You have a folder called Minna already, with 45 notes. Use it?").waitFor();
  await page.reload();
  await button("Make a folder for me").click();
  await page.getByRole("navigation", { name: "Pages and parts" }).waitFor();
  await page.evaluate(() => { const none = { questions: false, index: false, changes: false, plugins: false }; minna.notes.apply({ seq: 9e9, by: "outside", renamed: [], files: [], notes: [], removed: minna.notes.all.map((n) => n.id), parts: null, stale: none }); });
  await page.getByText("One line is enough.").waitFor();
  await page.locator("main").getByRole("button", { name: "Let an agent help" }).click();
  await page.getByRole("dialog", { name: "Let an agent help" }).waitFor();
  await page.keyboard.press("Escape");
  for (const id of ["form:quiz", "form:night"]) {
    await page.evaluate((id) => minna.go(id), id);
    await page.getByText("One line is enough.").waitFor({ state: "detached" });
    assert.equal(await page.getByText("AGENTS.md").count(), 0);
  }
  await page.evaluate(() => minna.go("today"));
  await button("Use a folder I have").click();
  await button("Use this folder").waitFor();
  await page.reload();
  await button("Write the first note").waitFor({ state: "detached" });
  await page.evaluate(() => { window.shown = []; minna.core.showFolder = async (which) => void window.shown.push(which); minna.run("settings"); });
  await button("Open the folder").click();
  await button("Open the plugin folder").click();
  assert.deepEqual(await page.evaluate(() => window.shown), ["notes", "plugins"]);
});

test("finding works when the column is a plugin's", async () => {
  await start();
  await page.evaluate(() => { minna.add("piece", { id: "column", mount() {} }, "test"); });
  await until(() => !document.querySelector("aside"));
  await say("boiler");
  await page.locator("dialog .row").first().waitFor();
  await page.keyboard.press("Enter");
  await page.locator("dialog").waitFor({ state: "detached" });
  await until(() => minna.app.remembered.open?.beside);
});

test("only one sheet, while another fills the page", async () => {
  await start();
  await say("only news");
  await page.keyboard.press("Enter");
  await until(() => minna.app.remembered.open?.fill);
  const first = await page.evaluate(() => minna.app.remembered.open.fill);
  await say("only diary");
  await page.keyboard.press("Enter");
  await until((first) => minna.app.remembered.open?.fill !== first, first);
  assert.ok(await page.evaluate(() => minna.app.remembered.open?.fill));
});

test("a failed search says so where the answers would be", async () => {
  await start();
  await having("search", "busy");
  await say("boiler");
  await page.locator("#found").getByText("The search did not work this time").waitFor();
  await usual();
  await page.keyboard.insertText(" service");
  await page.locator("#found .row").first().waitFor();
  assert.equal(await page.getByText("The search did not work").count(), 0);
  meant();
});

test("on a phone: a wall nobody has seen, and long names", async () => {
  await start(PHONE);
  await page.evaluate(() => { minna.run("layout", "free"); });
  await button("Find").tap();
  await page.keyboard.insertText("make news bigger");
  await page.getByText("Make News bigger.").waitFor();
  await page.keyboard.press("Enter");
  await until(() => minna.app.steps.at(-1).say === "Make News bigger");
  await page.evaluate(() => minna.change("Long", (d) => { d.pages[0].name = "A very long name for a page that goes on and on"; }));
  const lisbon = page.getByRole("navigation", { name: "Pages", exact: true }).getByRole("button", { name: "Back to Lisbon" });
  assert.ok((await lisbon.boundingBox()).x < 200);
});

test("Enter on an answer opens nothing, and the keyboard stays", async () => {
  await start();
  for (const words of ["new part", "make it bigger", "rename news to italian", "diary beside boiler xyzzy"]) {
    await page.locator("#find").fill(words);
    await page.locator("#found .wish").waitFor();
    await page.locator("#found .row, #found .via").first().waitFor();
    await page.waitForTimeout(150);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(150);
    assert.deepEqual(await page.evaluate(() => [minna.app.remembered.open ?? null, document.activeElement.id, minna.app.steps.length]), [null, "find", 0], words);
  }
});

test("without notes no key does anything", async () => {
  await start({}, "?first");
  for (const key of ["/", "n", "?", "Control+,"]) await page.keyboard.press(key);
  await page.waitForTimeout(200);
  assert.deepEqual(await page.evaluate(() => [minna.app.dialog, minna.app.page]), [null, "today"]);
});

test("a key pressed just after a window was closed is heard, before the browser has told that it is", async () => {
  await start();
  await page.evaluate(() => minna.run("settings"));
  await page.locator("dialog").waitFor();
  await page.evaluate(() => {
    document.querySelector("dialog").close();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true, cancelable: true }));
  });
  await page.locator("main [contenteditable]").first().waitFor();
  assert.equal(await page.locator("dialog").count(), 0);
});

test("the search finds commands, those of plugins too, without coming in the way of notes", async () => {
  await start();
  await page.evaluate(() => {
    window.ran = [];
    minna.add("command", { id: "hello", title: "Zing hello", key: "Alt Shift ArrowUp", run() { ran.push([this.id, arguments.length, document.activeElement.id]); } });
    minna.add("command", { id: "hello-note", title: "Zing hello to a note", run: (note) => ran.push(note) });
  });
  const can = page.getByRole("group", { name: "What can be done" });
  await say("hello");
  await can.waitFor();
  assert.deepEqual(await can.getByRole("button").allTextContents(), ["Zing helloAlt Shift ↑"], "one that waits for a note is not there");
  await page.waitForTimeout(400);
  assert.equal(await page.getByText("Nothing for").count(), 0);
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.evaluate(() => document.activeElement.textContent.startsWith("Zing hello")), true);
  await page.keyboard.press("Enter");
  await until(() => window.ran.length === 1);
  await say("zing hel");
  await page.keyboard.press("Enter");
  await until(() => window.ran.length === 2);
  assert.deepEqual(await page.evaluate(() => ran), [["hello", 0, ""], ["hello", 0, ""]]);
  assert.equal(await page.locator("#found").count(), 0);
  // Minna's own, and a wish that is the same is said once.
  await say("same size");
  await can.getByRole("button", { name: "Make all sheets the same size" }).waitFor();
  await page.locator("#find").fill("undo");
  await page.locator("#found .wish").waitFor();
  assert.equal(await can.count(), 0);
  // The notes come first, for Enter and the arrows alike.
  await page.evaluate(() => minna.add("command", { id: "boil", title: "Boiler on", run: () => ran.push("no") }));
  await page.locator("#find").fill("boiler");
  await can.waitFor();
  await page.locator("#found .row").first().waitFor();
  await page.keyboard.press("ArrowDown");
  assert.ok(await page.evaluate(() => document.activeElement.matches(".row")));
  await page.locator("#find").focus();
  await page.keyboard.press("Enter");
  await page.locator("section.beside").waitFor();
  assert.equal(await page.evaluate(() => ran.length), 2);
});

test("a command is found on a phone too, and fits", async () => {
  await start(PHONE);
  await page.evaluate(() => minna.add("command", { id: "hello", title: `Say hello ${"to everybody ".repeat(9)}`, key: "Alt h", run: () => (window.ran = true) }));
  await page.evaluate(() => minna.run("find"));
  await page.locator("#find").fill("hello");
  const own = page.getByRole("group", { name: "What can be done" }).getByRole("button");
  await own.waitFor();
  assert.ok(!(await own.innerText()).includes("Alt"));
  const { x, width, height } = await own.boundingBox();
  assert.ok(x >= 0 && x + width <= 390 && height >= 40, `${x} ${width} ${height}`);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/commands.png` });
  await own.tap();
  await until(() => window.ran);
});
