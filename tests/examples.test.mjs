// The guide for plugins and the examples it leads to do what they say.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

const guide = ["plugins", "plugins-more"].map((name) => readFileSync(`src-tauri/src/${name}.txt`, "utf8")).join("\n");
const written = (kind) => [...guide.matchAll(new RegExp("```" + kind + "\\r?\\n([^]*?)```", "g"))].map((m) => m[1]);
const serve = (id, body) => page.route(`**/plugins/${id}/*/main.js`, (route) => route.fulfill({ contentType: "text/javascript", body }));

test("every other piece of code in the guide runs, and every name in it is there", async () => {
  const [whole, pieces] = [true, false].map((is) => written("js").filter((code) => code.startsWith("export") === is));
  assert.deepEqual([whole.length, pieces.length], [2, 13]);
  const run = (some) => `export function start(minna) {\nconst el = document.body;\n${some.map((code) => `(window.ran ??= []).push((async () => {\n${code}\n})());`).join("\n")}\nwindow.its = minna;\n}`;
  // What a plugin shows files or listens with is said in its own `plugin.json`.
  const its = (code) => (code.includes('add("file"') ? "bytes" : code.includes("minna.listen") ? "listens" : code.includes("minna.web") ? "web-page" : "outside");
  for (const id of ["bytes", "listens", "web-page"]) await serve(id, run(pieces.filter((code) => its(code) === id)));
  await serve("outside", run(pieces.filter((code) => its(code) === "outside")).replace(/"(git|node)"/g, '"echo"')); // the one program there is here
  await serve("hello", whole[0]);
  for (const id of ["bytes", "listens", "web-page", "outside", "hello"]) await allow(id);
  await page.evaluate(() => Promise.all(window.ran));
  await page.keyboard.press("Control+Alt+m");
  await page.getByText(/^You have \d+ notes$/).waitFor();
  await until(() => /Hello \(hello\): runs/.test(window.report));
  assert.deepEqual((await page.evaluate(() => window.report)).split("\n").slice(2).filter((line) => line && !/: (runs|waits for the person to turn it on)\.$/.test(line)), []);
  const names = [...new Set(guide.match(/\bminna(\.[a-z]\w*)+/gi))].filter((name) => !/minna\.exe/.test(name));
  const missing = await page.evaluate((names) => names.filter((name) => {
    let at = window.its;
    for (const key of name.split(".").slice(1)) {
      if (Array.isArray(at) || typeof at === "string" || at === null || at === window.its.state.remembered) return false; // what is in it is another matter
      if (at === undefined || !(key in at)) return true;
      at = at[key];
    }
  }), names);
  assert.ok(names.length > 50);
  assert.deepEqual(missing, []);
});

test("notes that a plugin makes, saves, moves and removes are one step each to undo", async () => {
  await allow("outside");
  const ran = await page.evaluate(async () => {
    const { notes, core, undo, state } = window.outside;
    const settle = () => new Promise((ok) => setTimeout(ok, 300));
    const all = [];
    const does = async (what, there) => {
      const steps = state.steps.length;
      const done = await what();
      all.push([state.steps.length - steps, !!there()]);
      undo();
      await settle();
      all.push([state.steps.length - steps, !!there()]);
      return done;
    };
    await does(() => notes.create("# A walk\n\nIt snowed.", "Diary"), () => notes.all.some((n) => n.id === "Diary/A walk"));
    const { id } = await notes.create("# Kept\n\nIt snowed.", "Diary");
    const [now] = await core.read([id]);
    await does(() => notes.save(id, now.text + "More.", now.head), () => notes.get(id).start.includes("More"));
    const late = await notes.save(id, "# Mine", 1e6);
    await does(() => notes.rename(id, "The house/Kept"), () => notes.all.some((n) => n.id === "The house/Kept"));
    await does(() => notes.remove(id), () => !notes.all.some((n) => n.id === id));
    return [id, late.ok, "text" in late && "head" in late, all];
  });
  assert.deepEqual(ran, ["Diary/Kept", false, true, Array.from({ length: 4 }, () => [[1, true], [0, false]]).flat()]);
});

test("the form in the guide works as it is written there", async () => {
  const [code, css] = [written("js").find((code) => code.includes("titles")), written("css")[0]];
  await page.route("**/plugins/hello/*/main.*", (route) => {
    const js = route.request().url().endsWith("js");
    return route.fulfill({ contentType: js ? "text/javascript" : "text/css", body: js ? code : css });
  });
  await allow("hello");
  await page.keyboard.press("Control+Shift+t");
  const rows = page.locator(".titles .row");
  await rows.first().waitFor();
  assert.equal(await rows.count(), await page.evaluate(() => minna.notes.all.length));
  await rows.filter({ hasText: "Boiler service" }).click();
  await until(() => document.querySelector(".ed")?.textContent.includes("E4"));
});

test("the forms of plugins are found in the column, under Add, by their name, and for a part", async () => {
  await allow("constellation");
  await page.locator("aside").getByRole("button", { name: "Constellation" }).click();
  await page.locator(".constellation button").first().waitFor();
  await go("part:italian");
  await page.getByRole("button", { name: "Add to this page" }).click();
  await page.getByRole("button", { name: "Constellation" }).last().waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Phrasebook/ }).first().click();
  await page.getByRole("button", { name: "Show as Constellation" }).click();
  await until(() => document.querySelectorAll("main .constellation button").length === minna.notes.of("italian").length);
});

test("what a plugin has is found under Add by words of its own, and an address that is pasted is first of all a page", async () => {
  const fields = { add: () => page.getByLabel("What to add"), jot: () => page.getByLabel("Write a quick note, then press Enter"), find: () => page.locator("#find") };
  const shot = (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
  const lines = () => page.locator(".menu .mi").allInnerTexts();
  const addresses = () => page.evaluate(() => [...JSON.stringify(minna.openPage().root).matchAll(/"address":"([^"]+)"/g)].map(([, address]) => address));
  const add = () => page.getByRole("button", { name: "Add to this page" }).click();
  const TRAM = "https://www.example.org/tram?a=1";
  // Without such a plugin all of it is as it was.
  await add();
  assert.ok(!(await lines()).some((l) => /Browser|A page on the web/.test(l)));
  await fields.add().fill(TRAM);
  await until(() => document.querySelector(".menu .mi"));
  assert.ok(!(await lines()).some((l) => l.startsWith("Open")));
  await page.keyboard.press("Escape");
  await fields.jot().fill(TRAM);
  assert.equal(await page.getByRole("button", { name: "Open it" }).count(), 0);
  await fields.jot().fill("");

  await allow("browser");
  await add();
  await page.locator(".menu .mi", { hasText: "Browser" }).waitFor();
  await shot("add-browser");
  for (const words of ["web", "browser", "page from the internet", "Internet"]) {
    await fields.add().fill(words);
    await until(() => document.querySelector(".menu .mi")?.innerText.startsWith("Browser"));
  }
  await shot("add-words");
  await fields.add().fill("browsers");
  await until(() => !document.querySelector(".menu")?.innerText.includes("A web page"));
  await fields.add().fill(TRAM);
  await until(() => document.querySelector(".menu .mi")?.innerText.startsWith("Open example.org"));
  await page.waitForTimeout(200);
  assert.equal((await lines()).length, 1, "nothing that only resembles it");
  await shot("add-address");
  await page.keyboard.press("Enter");
  await until(() => document.querySelectorAll("main .browser").length === 1);

  await fields.jot().fill("www.example.org/two");
  await page.getByRole("button", { name: "Open it" }).waitFor();
  await shot("jot-address");
  const notes = await page.evaluate(() => minna.notes.all.length);
  await fields.jot().press("Enter");
  await until(() => document.querySelectorAll("main .browser").length === 2);
  assert.equal(await fields.jot().inputValue(), "");

  await fields.find().fill("web page");
  await page.locator("#found").getByRole("button", { name: "Browser: a new page" }).waitFor();
  await fields.find().fill("https://example.org/three");
  await page.getByText("Open example.org as a page beside what is here.").waitFor();
  await shot("find-address");
  await fields.find().press("Enter");
  await until(() => document.querySelectorAll("main .browser").length === 3);
  assert.deepEqual((await addresses()).sort(), ["https://example.org/three", TRAM, "https://www.example.org/two"]);
  assert.equal(await page.evaluate(() => minna.notes.all.length), notes);

  // It can still be kept as a note.
  await fields.jot().fill(TRAM);
  await page.getByRole("button", { name: "Keep", exact: true }).click();
  await until((n) => minna.notes.all.length === n + 1, notes);
});

test("constellation: the same sky each time, and the keyboard goes from star to star", async () => {
  await allow("constellation");
  await go("form:constellation");
  const sky = () => page.locator(".constellation button").evaluateAll((all) => all.map((b) => [b.dataset.note, b.style.left, b.style.top].join()).sort());
  await page.locator(".constellation button").first().waitFor();
  const before = await sky();
  assert.ok(before.length > 20);
  await go("today");
  await go("form:constellation");
  await until((n) => document.querySelectorAll(".constellation button").length === n, before.length);
  assert.deepEqual(await sky(), before);
  // A new title is written at its star, and nothing is made anew for it.
  await page.evaluate(async () => {
    window.star = document.querySelector(".constellation button");
    const [{ head, text }] = await minna.core.read([window.star.dataset.note]);
    await minna.core.write(window.star.dataset.note, head, text.replace(/^# .*/m, "# Another title"));
  });
  await until(() => document.querySelector(`.constellation button[data-note="${window.star.dataset.note}"] span`).textContent === "Another title");
  assert.ok(await page.evaluate(() => window.star.isConnected), "the same star");
  assert.deepEqual(await sky(), before);
  await page.locator(".constellation button[tabindex='0']").focus();
  const seen = new Set();
  for (const key of ["ArrowUp", "ArrowUp", "ArrowLeft", "ArrowDown"]) {
    seen.add(await page.evaluate(() => document.activeElement.dataset.note));
    await page.keyboard.press(key);
  }
  assert.ok(seen.size > 2 && !seen.has(undefined), [...seen].join());
  const title = await page.evaluate(() => minna.notes.get(document.activeElement.dataset.note).title);
  await page.keyboard.press("Enter");
  await until((title) => [...document.querySelectorAll("main h1, main h2")].some((h) => h.textContent.includes(title)), title);
});

test("calendar: a month is turned, and an empty day becomes a day in the diary", async () => {
  await allow("calendar");
  await page.keyboard.press("Control+Shift+k");
  const title = page.locator(".calendar-title");
  const now = await title.textContent();
  await page.locator(".calendar-day[aria-pressed=true]").focus();
  await page.keyboard.press("PageUp");
  assert.notEqual(await title.textContent(), now);
  await page.keyboard.press("Home");
  assert.equal(await title.textContent(), now);
  await go("today");
  await title.waitFor({ state: "detached" });
  await page.evaluate(() => { minna.remember("calendar/day", "2026-10-06"); minna.go("form:calendar"); });
  await page.getByRole("button", { name: "Write in the diary" }).click();
  await until(() => document.activeElement?.closest(".ed[contenteditable=true]"));
  await page.keyboard.type("It rained.");
  await page.keyboard.press("Escape");
  await until(() => minna.notes.all.some((n) => n.date === "2026-10-06" && n.kind === "day" && n.start.includes("It rained.") && !/06It/.test(n.title)));
});

test("reading room: another window, where one reads, writes and finds the way to Settings", async () => {
  await allow("reading-room");
  await page.locator(".reading-room-book[data-book='house']").click();
  await page.locator(".reading-room-line", { hasText: "Boiler service" }).click();
  await page.locator(".reading-room-text .ed p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Read by lamp light.");
  await until(() => minna.notes.text("The house/Boiler service")?.includes("Read by lamp light."));
  await page.getByRole("button", { name: "Make it yours" }).click();
  await page.getByRole("button", { name: "Close" }).click();
  await until(() => minna.app.page.startsWith("note:"));
  const questions = page.getByRole("button", { name: "Questions", exact: true });
  assert.equal(await questions.count(), 0);
  await page.evaluate(() => minna.allow("flashcards", ""));
  await questions.click();
  await page.locator(".reading-room-loose [data-panel], .reading-room-loose .panel").first().waitFor();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Turn off Reading room" }).click();
  await page.locator(".shell").waitFor();
  assert.equal(await page.locator(".reading-room-room").count(), 0);
});

test("word count: it follows what is written, and the goal can be undone", async () => {
  await allow("word-count");
  await page.evaluate(() => minna.run("edit", "The house/Boiler service"));
  const line = page.locator(".word-count-line").last();
  const count = async () => parseInt((await line.textContent()).replace(",", ""));
  await until(() => document.activeElement?.closest(".ed[contenteditable=true]"));
  const before = await count();
  assert.ok(before > 5);
  await page.keyboard.type("Three words more. ");
  await until((n) => parseInt([...document.querySelectorAll(".word-count-line")].at(-1).textContent) > n, before);
  await page.keyboard.press("Escape");
  await go("form:word-count");
  await page.locator(".word-count-goal").fill("400");
  await page.keyboard.press("Tab");
  await until(() => minna.notes.text(".minna/data/word-count/settings.json")?.includes("400"));
  await page.getByRole("button", { name: "Undo" }).click();
  await until(() => document.querySelector(".word-count-goal").value === "250");
});

test("word count: the first words after midnight count as today's", async () => {
  await allow("word-count");
  await until(() => minna.app.remembered["word-count/morning"]);
  await page.evaluate(() => minna.remember("word-count/morning", { day: "2000-01-01", words: 0 })); // it has been open since another day
  await page.evaluate(() => minna.core.create("inbox", "Four words after midnight"));
  await until(() => minna.app.remembered["word-count/morning"].day !== "2000-01-01");
  await go("form:word-count");
  await until(() => document.querySelector(".word-count-big")?.textContent === "4");
});

test("with all of them on, sheets can still be moved, resized and brought back", async () => {
  for (const id of ["constellation", "calendar", "word-count"]) await allow(id);
  await go("today");
  await page.locator("main [data-note]").first().click();
  await page.locator(".word-count-line").first().waitFor();
  await page.keyboard.press("Escape");
  const root = () => page.evaluate(() => JSON.stringify(minna.app.arrangement.pages.find((p) => p.id === "today").root));
  const first = await root();
  await page.keyboard.press("Alt+ArrowRight");
  await page.keyboard.press("Alt+ArrowDown");
  for (const key of ["Alt+Shift+ArrowUp", "Control+Alt+ArrowDown"]) {
    const before = await root();
    await page.keyboard.press(key);
    await until((before) => JSON.stringify(minna.app.arrangement.pages.find((p) => p.id === "today").root) !== before, before);
  }
  await page.evaluate(() => { minna.undo(); minna.undo(); });
  await until((first) => JSON.stringify(minna.app.arrangement.pages.find((p) => p.id === "today").root) === first, first);
});

test("ask my agent: nothing runs before a program is chosen, the note goes in by its input, and the answer into the note only when asked", async () => {
  await allow("ask-agent");
  await page.evaluate(() => {
    window.runs = [];
    const { program, powerWrite } = minna.core;
    minna.core.program = (plugin, id, how) => (runs.push([how.file, how.args]), program(plugin, id, how));
    minna.core.powerWrite = (id, how, bytes) => (how === "end" && window.endless ? Promise.resolve() : powerWrite(id, how, bytes));
  });
  const id = "The house/Boiler service";
  await page.evaluate((id) => minna.run("open", id), id);
  const box = page.locator(".ask-agent"), press = (name) => box.getByRole("button", { name, exact: true }).click();
  const before = await page.evaluate((id) => minna.core.read([id]).then(([n]) => n.text), id);
  assert.equal(await box.isVisible(), false);
  await page.locator("section.beside").getByRole("button", { name: "Ask my agent" }).click();
  assert.equal(await box.getByRole("button", { name: "Ask", exact: true }).isVisible(), false);
  await page.keyboard.type("echo");
  await box.getByLabel("What it is started with").fill("-p\n\ntwo words\n");
  await press("Use this program");
  assert.match(await box.locator("code").textContent(), /^echo -p "two words"$/);
  assert.deepEqual(await page.evaluate(() => runs), []);
  // Enter asks. The question holds signs for a terminal, which the stand-in says back.
  await page.keyboard.insertText("Make it \x1b[31mshort\x1b[0m & \"calm\" | %PATH%");
  await page.keyboard.press("Enter");
  await box.getByText("Done.").waitFor();
  assert.deepEqual(await page.evaluate(() => runs), [["echo", ["-p", "two words"]]]);
  const said = await box.locator(".ask-agent-text").textContent();
  assert.ok(said.includes('["-p","two words"]') && said.includes('Make it short & "calm" | %PATH%\n\nThe note:\n\n') && said.includes(before.trim()), said);
  assert.ok((await box.locator(".ask-agent-side").textContent()).includes("MAKE IT"));
  const text = () => page.evaluate((id) => minna.core.read([id]).then(([n]) => n.text), id);
  assert.equal(await text(), before);
  await press("Put at the end of the note");
  await until(([id, before]) => minna.core.read([id]).then(([n]) => n.text.startsWith(before.trimEnd()) && n.text.includes("Make it short")), [id, before]);
  await page.locator("section.beside h1").first().click();
  await page.keyboard.press("Control+z");
  await until(([id, before]) => minna.core.read([id]).then(([n]) => n.text === before), [id, before]);

  // Also while one writes in the note: what was just typed stays, and Ctrl Z takes the answer first.
  await page.evaluate((id) => minna.run("edit", id), id);
  await page.locator("section.beside .ed[contenteditable=true] p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Typed now.");
  await press("Put it there again");
  await until((id) => minna.core.read([id]).then(([n]) => n.text.includes("Typed now.") && n.text.includes("Make it short")), id);
  await page.locator("section.beside .ed[contenteditable=true] p", { hasText: "Typed now." }).first().click();
  await page.keyboard.press("Control+z");
  await until((id) => minna.core.read([id]).then(([n]) => n.text.includes("Typed now.") && !n.text.includes("Make it short")), id);
  await page.keyboard.press("Escape");

  // One that never ends: it can be stopped, also when its note has been closed and opened again.
  await page.evaluate(() => (window.endless = true));
  await press("Ask");
  await box.getByText("It answers.").waitFor();
  assert.ok(await box.getByRole("button", { name: "Ask", exact: true }).isDisabled());
  await page.evaluate(() => minna.run("close-note"));
  await box.waitFor({ state: "detached" });
  await page.evaluate((id) => minna.run("open", id), id);
  await press("Stop");
  await box.getByText("Stopped.").waitFor();
  assert.ok(await box.locator("textarea").last().evaluate((e) => e === document.activeElement));
  // One that is not there.
  await press("Change");
  await box.getByLabel("Program", { exact: true }).fill("C:/no/such one.exe");
  await press("Use this program");
  await press("Ask");
  await box.getByText(/There is no program called "C:\/no\/such one.exe"/).waitFor();
  await press("Close Ask my agent");
  await box.waitFor({ state: "hidden" });
});

test("ask my agent: what was asked follows its note to another name, and goes away with it", async () => {
  await allow("ask-agent");
  await page.evaluate(async () => {
    minna.remember("ask-agent/how", { file: "echo", args: ["a\u202eb"] });
    for (const name of ["One", "Two"]) await minna.core.create("Trips", `# ${name}\n\nMine.\n`);
    window.endless = true;
    window.stopped = [];
    const { powerWrite, powerStop } = minna.core;
    minna.core.powerStop = (id) => (stopped.push(id), powerStop(id));
    minna.core.powerWrite = (id, how, bytes) => (how === "end" && window.endless ? Promise.resolve() : powerWrite(id, how, bytes));
  });
  const box = page.locator(".ask-agent"), open = (id) => page.evaluate((id) => minna.run("open", id), id), button = (name) => box.getByRole("button", { name, exact: true });
  await until(() => minna.notes.get("Trips/Two"));
  await open("Trips/One");
  await page.evaluate(() => minna.run("ask-agent", "Trips/One"));
  assert.equal(await box.locator("code").textContent(), "echo a\\u{202e}b");
  await button("Ask").click();
  await box.getByText("It answers.").waitFor();
  await box.locator("textarea").last().fill("half a question");
  await page.evaluate(() => minna.core.rename("Trips/One", "Trips/Uno"));
  await until(() => minna.notes.get("Trips/One")?.id === "Trips/Uno");
  await page.waitForTimeout(300);
  assert.ok(await button("Stop").isVisible());
  assert.equal(await box.locator("textarea").last().inputValue(), "half a question");
  // Also when another one is open.
  await open("Trips/Two");
  await box.waitFor({ state: "hidden" });
  await page.evaluate(() => minna.core.rename("Trips/Uno", "Trips/Eins"));
  await until(() => minna.notes.get("Trips/One")?.id === "Trips/Eins");
  await open("Trips/Eins");
  await button("Stop").click();
  await button("Put at the end of the note").click();
  await button("Put it there again").waitFor();
  assert.equal(await page.evaluate(() => minna.core.read(["Trips/Eins"]).then(([n]) => n.text.split('["a').length)), 2);
  // Of a line that cannot be broken only the end is shown, and all of it is put in the note.
  await box.locator("textarea").last().fill("x".repeat(9000));
  await button("Ask").click();
  await box.getByText("letters are not shown").first().waitFor();
  await button("Stop").click();
  await button("Put at the end of the note").click();
  await button("Put it there again").waitFor();
  assert.ok(await page.evaluate(() => minna.core.read(["Trips/Eins"]).then(([n]) => n.text.includes("x".repeat(9000)))));
  assert.ok((await box.locator(".ask-agent-text").textContent()).length < 5000);
  // Removed while it works: it is stopped, and a new one with the name begins from nothing.
  await button("Ask").click();
  await button("Stop").waitFor();
  await page.evaluate(() => (stopped.length = 0));
  await page.evaluate(() => minna.notes.remove("Trips/Eins"));
  await until(() => stopped.length);
  await page.evaluate(() => minna.core.create("Trips", "# Eins\n"));
  await until(() => minna.notes.get("Trips/Eins"));
  await open("Trips/Eins");
  await page.waitForTimeout(300);
  assert.equal(await box.isVisible(), false);
});

test("map: nothing is fetched before a server is chosen, places are found by hand and by key, and a note is given one", async () => {
  await page.evaluate(async () => {
    window.asked = [];
    const { http } = minna.core;
    minna.core.http = (ask, body) => (asked.push(ask), window.offline ? Promise.reject(Object.assign(new Error("no"), { code: "outside" })) : http(ask, body));
    for (const [title, place] of [["Harbour", "57.6352, 18.2801"], ["Bakery", "57.6409, 18.2960"], ["Lisbon stop", "38.7139, -9.1334"]]) await minna.core.create("Trips", `---\nlocation: ${place}\n---\n# ${title}\n`);
  });
  await allow("places");
  await go("form:places");
  const fill = (label, value) => page.getByLabel(label).fill(value), button = (name) => page.getByRole("button", { name, exact: true });
  await page.locator(".places-form").waitFor();
  assert.equal(await page.evaluate(() => asked.length), 0);
  await fill("Address of the pictures", "https://a.test/{z}/{x}.png");
  await fill("Who made the map", "Invented map");
  await button("Use this map").click();
  assert.ok(await page.locator(".places-form").isVisible(), "there is no {y}");
  await page.locator(".places-form input").first().fill("https://a.test/{z}/{x}/{y}.png");
  await button("Use this map").click();
  await page.locator(".places-ground img").first().waitFor();
  assert.equal(await page.locator(".places-credit").textContent(), "Invented map");
  const names = () => page.locator(".places-pins button").evaluateAll((all) => all.map((b) => b.title).sort().join());
  await until(() => document.querySelectorAll(".places-pins button").length === 2);
  assert.equal(await names(), "2 places,Lisbon stop");
  // Counted in pictures drawn, since a busy computer draws few of them.
  const still = () => page.evaluate(async () => { const pins = document.querySelector(".places-pins"); for (let was, same = 0; same < 15; same = was === pins.innerHTML ? same + 1 : 0) { was = pins.innerHTML; await new Promise(requestAnimationFrame); } });
  // By key: into the two, and to a note.
  await page.locator(".places-many").focus();
  await page.keyboard.press("Enter");
  await until(() => document.querySelectorAll(".places-pin").length === 2);
  await still();
  await page.getByRole("button", { name: "Harbour" }).focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.evaluate(() => document.activeElement.title), "Bakery");
  await page.keyboard.press("Enter");
  await page.locator("section.beside", { hasText: "Bakery" }).waitFor();
  await page.evaluate(() => minna.run("close-note"));
  // Two fingers.
  await page.locator(".places-map").focus();
  await page.keyboard.press("Home");
  await still();
  const wide = () => page.locator(".places-pin, .places-many").evaluateAll((all) => { const xs = all.map((b) => new DOMMatrix(b.style.transform).e); return Math.max(...xs) - Math.min(...xs); });
  const before = await wide(), box = await page.locator(".places-map").boundingBox(), cdp = await context.newCDPSession(page);
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2], fingers = (type, by) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: by ? [{ x: x - by, y, id: 0 }, { x: x + by, y, id: 1 }] : [] });
  await fingers("touchStart", 200);
  for (let by = 190; by >= 100; by -= 10) await fingers("touchMove", by);
  await fingers("touchEnd");
  await still();
  const after = await wide();
  assert.ok(Math.abs(after / before - 0.5) < 0.05, `half as wide: ${before} ${after}`);
  // Without internet: said, few tries, and the places are there.
  await page.evaluate(() => { window.offline = true; asked.length = 0; });
  await page.locator(".places-map").focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowUp");
  await page.getByText("The map cannot be reached. Is there internet?").waitFor();
  assert.ok((await page.evaluate(() => asked.length)) <= 2);
  await page.keyboard.press("Home");
  await until(() => document.querySelectorAll(".places-pins button").length === 2);
  await page.evaluate(() => (window.offline = false));
  await button("Try again").click();
  await page.locator(".places-line").waitFor({ state: "hidden" });
  // A note is put on it, and it is one step to undo.
  const id = "The house/Boiler service";
  await page.evaluate((id) => minna.run("open", id), id);
  await page.locator("section.beside").getByRole("button", { name: "Put on the map" }).click();
  await button("Put it here").click();
  const place = () => page.evaluate((id) => minna.core.read([id]).then(([n]) => /^location: .*$/m.exec(n.text)?.[0]), id);
  await until((id) => minna.core.read([id]).then(([n]) => /^location: -?\d+\.\d{5}, /m.test(n.text)), id);
  await page.evaluate(() => minna.undo());
  await until((id) => minna.core.read([id]).then(([n]) => !/^location:/m.test(n.text)), id);
  assert.equal(await place(), undefined);
  // One that is there in words is told of, and the note may get another name meanwhile.
  await page.evaluate(async (id) => { const [now] = await minna.core.read([id]); await minna.core.write(id, now.head, "---\nLocation: Grandma's house\n---\n# Boiler service\n", ""); minna.run("open", id); }, id);
  await page.locator("section.beside").getByRole("button", { name: "Put on the map" }).last().click();
  await page.getByText("This takes the place of what is written there now: “Grandma's house”.").waitFor();
  await page.evaluate((id) => minna.core.rename(id, "The house/Boiler"), id);
  await until((id) => minna.notes.get(id)?.id === "The house/Boiler", id);
  await button("Put it here").click();
  await until(() => minna.core.read(["The house/Boiler"]).then(([n]) => /^---\nlocation: -?\d+\.\d{5}, .*\n---\n#/i.test(n.text)));
  // A server that says a little at a time for ever.
  await page.evaluate(() => { const { timeout } = AbortSignal; AbortSignal.timeout = () => timeout(300); const { http } = minna.core; minna.core.http = (ask, body) => http({ ...ask, url: "https://a.test/never" }, body); });
  await page.locator(".places-map").focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press("+");
  for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowUp");
  await page.getByText("The map's server is too slow to answer.").waitFor();
});

test("map: five thousand places are drawn as a few, and it moves", async () => {
  await page.evaluate(() => { minna.change("A map", (d) => { d.plugins.places = { url: "https://a.test/{z}/{x}/{y}.png", credit: "Invented", link: "", name: "notes-map/1", most: 18 }; }); });
  await page.evaluate(() => {
    // Not saved one by one: the list is what a map reads.
    const { all } = minna.notes;
    const many = Array.from({ length: 5000 }, (_, i) => ({ ...all[0], id: `Far/${i}`, title: `Place ${i}`, meta: { location: `${((i * 7919) % 14000) / 100 - 70}, ${((i * 104729) % 35000) / 100 - 175}` } }));
    Object.defineProperty(minna.notes, "all", { get: () => many, configurable: true });
  });
  await allow("places");
  await go("form:places");
  await page.locator(".places-many").first().waitFor();
  const count = () => page.locator(".places-pins button").count();
  assert.ok((await count()) < 400, `${await count()}`);
  await page.locator(".places-map").focus();
  const slow = await page.evaluate(async () => {
    const times = [];
    let was = performance.now();
    for (let i = 0; i < 60; i++) {
      if (i % 12 === 0) document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: i % 24 ? "-" : "+", bubbles: true, cancelable: true }));
      await new Promise(requestAnimationFrame);
      times.push(performance.now() - was);
      was = performance.now();
    }
    return times.sort((a, b) => a - b)[30];
  });
  assert.ok(slow < 50, `median ${slow} ms`);
  assert.ok((await count()) < 400);
});

test("agenda: events beside the notes of their days, by hand and by key, and one becomes a note", async () => {
  await page.clock.setFixedTime(new Date("2026-12-22T09:00:00"));
  // With a clock that stands still `waitForFunction` waits for ever.
  const until = async (what, arg) => { for (let i = 0; !(await page.evaluate(what, arg)); i++) { assert.ok(i < 100, String(what)); await new Promise((go) => setTimeout(go, 50)); } };
  const event = (...lines) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n");
  const calendar = (name, ...events) => ["BEGIN:VCALENDAR", `X-WR-CALNAME:${name}`, ...events, "END:VCALENDAR", ""].join("\r\n");
  const work = calendar("Work",
    event("UID:1", "SUMMARY:Stand-up", "DTSTART:20261201T091500", "DURATION:PT15M", "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "EXDATE:20261224T091500", "EXDATE:20261225T091500"),
    event("UID:2", "SUMMARY:Closed for the holidays", "DTSTART;VALUE=DATE:20261224", "DTEND;VALUE=DATE:20261227"),
    event("UID:3", "SUMMARY:<img src=x onerror=alert(1)>", "DTSTART:20261222T130000", "DTEND:20261222T140000", "LOCATION:Room 4", "DESCRIPTION:<p>First</p><p>Second &amp\\; <img src=x onerror=alert(1)> last</p>", "URL:https://a.test/room"),
    event("UID:6", "SUMMARY:Call", "DTSTART:20261226T100000Z"),
    event("UID:4", "SUMMARY:Too often", "DTSTART:20261223T160000", "RRULE:FREQ=HOURLY"), event("UID:5", "SUMMARY:Broken", "DTSTART:soon"));
  await page.evaluate((work) => {
    window.asked = [];
    window.answers = { "https://a.test/work.ics?key=private-1": { body: work, headers: { etag: '"1"' } }, "https://a.test/page": { body: "<html>Log in</html>" } };
    computer.site = (url, headers) => { asked.push([url, headers]); return answers[url]; };
  }, work);
  await allow("agenda");
  await go("form:agenda");
  await page.getByText("Write the address of a calendar in Settings").waitFor();
  assert.deepEqual(await page.evaluate(() => asked), []);
  const set = (list) => page.evaluate(async (list) => { const id = ".minna/data/agenda/settings.json", [now] = await minna.core.read([id]); await minna.core.write(id, now?.head ?? 0, JSON.stringify({ addresses: list }), ""); }, list);
  await page.getByRole("button", { name: "Open Settings" }).click();
  await page.locator("details", { has: page.getByLabel("Look for news every") }).locator("summary").click();
  for (const address of ["webcal://a.test/work.ics?key=private-1", "https://a.test/page", "nothing"]) {
    const field = page.getByLabel("Address of a calendar", { exact: true });
    await field.fill(address);
    await page.keyboard.press("Tab");
    await until(() => [...document.querySelectorAll("dialog label, [role=dialog] label")].some((l) => l.textContent === "Address of a calendar") && !document.querySelector("[type=password]").value);
    await page.waitForTimeout(150);
  }
  await page.getByLabel("Calendar 1, Work", { exact: true }).waitFor();
  assert.deepEqual(await page.locator("[type=password]").evaluateAll((all) => all.map((e) => [e.value, e.placeholder])), [["", "Kept, and not shown"], ["", "Kept, and not shown"], ["", "Kept, and not shown"], ["", "Nothing is kept"]]);
  assert.equal(await page.evaluate(() => computer.secrets["agenda/address-1"]), "webcal://a.test/work.ics?key=private-1");
  assert.deepEqual(await page.evaluate(() => minna.core.read([".minna/data/agenda/settings.json"])), [null]);
  await page.keyboard.press("Escape");
  const box = page.locator("main .agenda"), row = (name) => box.locator(".agenda-event", { hasText: name });
  await row("Stand-up").first().waitFor();
  assert.equal(await box.locator(".agenda-title").textContent(), "21 Dec – 27 Dec 2026");
  assert.equal(await row("Stand-up").count(), 3);
  assert.deepEqual(await row("Closed").locator("small").allTextContents(), ["day 1 of 3", "day 2 of 3", "day 3 of 3"]);
  assert.ok((await box.locator(".agenda-note").count()) > 0, "with the notes of those days");
  const lines = await box.locator(".agenda-lines").innerText();
  for (const said of [/Work: 1 event could not be read, and is not shown/, /Work: 1 event has something that is not followed here/, /Calendar 2: what its address leads to is no calendar/, /Calendar 3: its address does not begin with https/]) assert.match(lines, said);
  // The computer is taken to another time zone. What has a zone of its own moves on the wall.
  await page.evaluate(() => { answers["https://a.test/work.ics?key=private-1"].status = 304; });
  const abroad = await page.context().newCDPSession(page), home = await page.evaluate(() => new Intl.DateTimeFormat().resolvedOptions().timeZone);
  const visit = async (timezoneId) => { await abroad.send("Emulation.setTimezoneOverride", { timezoneId }); await page.evaluate(() => dispatchEvent(new Event("focus"))); };
  const call = () => row("Call").first().locator("time").textContent();
  const [there, far] = [await call(), home === "Asia/Tokyo" ? "America/New_York" : "Asia/Tokyo"];
  await visit(far);
  await until((was) => [...document.querySelectorAll(".agenda-event")].some((e) => /Call/.test(e.textContent) && !e.textContent.startsWith(was)), there);
  assert.equal(await call(), far === "Asia/Tokyo" ? "19:00" : "05:00");
  await visit(home);
  await until((was) => [...document.querySelectorAll(".agenda-event")].some((e) => /Call/.test(e.textContent) && e.textContent.startsWith(was)), there);
  // Another plugin asks what there is on a day, and hears when a calendar has come. It gets no address.
  const lent = await page.evaluate(async () => [await minna.get("tool", "agenda").events("2026-12-23", "2026-12-23"), await minna.get("tool", "agenda").events("2026-12-25")]);
  assert.deepEqual(lent, [[{ title: "Stand-up", time: "09:15" }, { title: "Too often ?", time: "16:00" }], [{ title: "Closed for the holidays", time: "" }]]);
  // By key: to the next day, down to its first event, and into it.
  await box.locator(".agenda-day[data-day='2026-12-22'] .agenda-date").focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.at), "2026-12-23/");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  const more = box.locator(".agenda-more");
  assert.deepEqual([await more.locator("h3").textContent(), await more.locator(".agenda-when").textContent(), await more.locator(".agenda-text").textContent()], ["<img src=x onerror=alert(1)>", "22 December, 13:00–14:00", "First\nSecond &  last"]);
  assert.equal(await box.locator("img").count(), 0);
  await page.keyboard.press("Escape");
  assert.match(await page.evaluate(() => document.activeElement.dataset.at), /^2026-12-22\/1 /);
  // A note of it, once, and one step to undo.
  await row("Stand-up").first().click();
  await more.getByRole("button", { name: "Make a note of this" }).click();
  await until(() => minna.notes.all.some((n) => n.title === "Stand-up" && n.date === "2026-12-21"));
  await page.evaluate(() => minna.run("close-note"));
  await box.locator(".agenda-note", { hasText: "Stand-up" }).waitFor();
  await row("Stand-up").first().click();
  await more.getByRole("button", { name: "Make a note of this" }).click();
  assert.equal(await page.evaluate(() => minna.notes.all.filter((n) => n.title === "Stand-up").length), 1);
  await page.evaluate(() => { minna.run("close-note"); minna.undo(); });
  await until(() => !minna.notes.all.some((n) => n.title === "Stand-up"));
  // Day and month.
  await box.getByRole("button", { name: "Month" }).click();
  assert.equal(await box.locator(".agenda-title").textContent(), "December 2026");
  assert.equal(await box.locator(".agenda-day").count(), 35);
  await box.locator(".agenda-day[data-day='2026-12-23'] .agenda-date").click();
  await row("Too often").click();
  await more.getByText("only the first time is shown").waitFor();
  await more.getByRole("button", { name: "Close" }).click();
  await page.keyboard.press("PageDown");
  assert.equal(await box.locator(".agenda-title").textContent(), "Thursday, 24 December 2026");
  // Asked again only about what has changed, and when nobody answers the last is still there, with its age.
  await page.evaluate(() => { asked.length = 0; answers["https://a.test/work.ics?key=private-1"] = { status: 304 }; });
  await page.addInitScript((kept) => (window.kept = kept), await page.evaluate(() => computer.secrets));
  await page.reload();
  await until(() => window.minna?.notes.all.length);
  assert.ok((await page.evaluate(async () => (await (await caches.open("agenda")).keys()).map((r) => r.url).join())).startsWith("https://agenda.invalid/"));
  await page.evaluate(() => { computer.site = () => { throw { code: "outside", message: "secret" }; }; });
  await go("form:agenda");
  await row("Closed").first().waitFor();
  const told = await page.evaluate(() => `${window.report ?? ""} ${document.querySelector(".agenda-lines").innerText}`);
  assert.ok(!/private-1|a\.test/.test(told), told);
  // One that is taken away takes what was kept of it along.
  await page.evaluate(() => minna.run("settings"));
  await page.locator("details", { has: page.getByLabel("Look for news every") }).locator("summary").click();
  for (let left = 3; left; left--) {
    await page.getByRole("button", { name: /^Take away Calendar/ }).first().click();
    await until((n) => document.querySelectorAll("[type=password]").length === n, left);
  }
  await page.keyboard.press("Escape");
  await page.getByText("Write the address of a calendar in Settings").waitFor();
  assert.equal(await row("Closed").count(), 0);
  assert.equal(await page.evaluate(() => JSON.stringify(computer.secrets)), "{}");
  await until(async () => !(await (await caches.open("agenda")).keys()).length);
});

test("agenda: addresses that lie in the notes folder are used, told of, and moved when the person says so", async () => {
  await page.evaluate(async () => {
    computer.site = () => ({ body: ["BEGIN:VCALENDAR", "X-WR-CALNAME:Work", "END:VCALENDAR", ""].join("\r\n") });
    await minna.core.write(".minna/data/agenda/settings.json", 0, JSON.stringify({ addresses: ["https://a.test/one", "https://a.test/two"], every: 30 }), "");
  });
  await allow("agenda");
  await go("form:agenda");
  const line = page.locator(".agenda-lines");
  await line.getByText("2 addresses lie as plain text in a file in your notes folder").waitFor();
  assert.deepEqual(await page.evaluate(() => computer.secrets), {});
  await line.getByRole("button", { name: "Let Windows keep them" }).click();
  await page.getByText("Windows keeps the addresses now.").waitFor();
  assert.deepEqual(await page.evaluate(() => computer.secrets), { "agenda/address-1": "https://a.test/one", "agenda/address-2": "https://a.test/two" });
  assert.deepEqual(JSON.parse(await page.evaluate(() => minna.core.read([".minna/data/agenda/settings.json"]).then(([n]) => n.text))), { every: 30 });
  assert.equal(await line.innerText(), "");
  // Undone, they are in the file again, and that is said. One that is written there later is used too.
  await page.evaluate(() => minna.undo());
  await line.getByText("2 addresses lie as plain text").waitFor();
  const file = (addresses) => page.evaluate(async (addresses) => { const id = ".minna/data/agenda/settings.json", [now] = await minna.core.read([id]); await minna.core.write(id, now.head, JSON.stringify({ addresses, every: 30 }), ""); }, addresses);
  const inFile = () => page.evaluate(() => minna.core.read([".minna/data/agenda/settings.json"]).then(([n]) => JSON.parse(n.text).addresses));
  await file(["https://a.test/one", "https://a.test/three"]);
  await until(() => document.querySelector(".agenda-lines").textContent.includes("2 addresses"));
  const long = `https://a.test/${"x".repeat(2600)}`;
  // Whenever one is written while the others are moved it is still there, and so is one that is too long, which stops no other.
  for (const wait of [0, 20, 60, 200, 400]) {
    await page.evaluate(() => { for (const key of Object.keys(computer.secrets)) delete computer.secrets[key]; });
    await page.reload();
    await until(() => window.minna?.notes.all.length);
    await page.evaluate(() => {
      computer.site = () => ({ body: "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n" });
      const { secretSet } = minna.core;
      minna.core.secretSet = async (...all) => (await new Promise((go) => setTimeout(go, 50)), secretSet(...all));
    });
    await file([long, "https://a.test/one", "https://a.test/two"]);
    await go("form:agenda");
    await line.getByText("3 addresses lie").waitFor();
    await line.getByRole("button", { name: "Let Windows keep them" }).click();
    await page.waitForTimeout(wait);
    await file([long, "https://a.test/one", "https://a.test/two", "https://a.test/late"]);
    await page.getByText(/still in the file/).waitFor();
    await until(() => document.querySelector(".agenda-lines").textContent.includes("lie as plain text"));
    const [left, kept] = [await inFile(), await page.evaluate(() => Object.values(computer.secrets).sort())];
    for (const one of [long, "https://a.test/one", "https://a.test/two", "https://a.test/late"]) assert.ok(left.includes(one) || kept.includes(one), `${wait}: ${one.slice(0, 30)}`);
    assert.deepEqual(kept, ["https://a.test/one", "https://a.test/two"]);
  }
  assert.doesNotMatch(await page.evaluate(() => window.report ?? ""), /a\.test|Did nothing/);
});

test("git-backup: begun, backed up, sent, and what stands against each other is told and both kept", async () => {
  // The Git of this computer, with folders and settings of the test's own.
  const base = mkdtempSync(join(tmpdir(), "minna-page-git-")), at = join(base, "notes"), other = join(base, "other"), between = join(base, "between.git");
  for (const folder of [at, other, between]) mkdirSync(folder);
  writeFileSync(join(base, "settings"), "[user]\n\tname = Tove Test\n\temail = tove@a.test\n[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = false\n");
  const git = (folder, args, more = {}) => new Promise((done) => {
    const env = Object.fromEntries(Object.entries({ ...process.env, ...more, GIT_CONFIG_GLOBAL: join(base, "settings"), GIT_CONFIG_NOSYSTEM: "1", GIT_CEILING_DIRECTORIES: base, HOME: base, USERPROFILE: base }).filter(([, value]) => value !== null));
    execFile("git", args, { cwd: folder, env, encoding: "utf8" }, (error, out, err) => done({ code: error ? error.code ?? 1 : 0, out, err }));
  });
  try {
    writeFileSync(join(at, "One.md"), "one\n");
    mkdirSync(join(at, ".minna/data/x"), { recursive: true });
    writeFileSync(join(at, ".minna/data/x/settings.json"), "private");
    await git(between, ["init", "-q", "--bare"]);
    await page.exposeFunction("runs", (file, args, env) => (assert.equal(file, "git"), git(at, args, env)));
    await page.evaluate(() => (computer.run = runs));
    await allow("git-backup");
    await go("form:git-backup");
    const box = page.locator("main .git-backup"), press = (name) => box.getByRole("button", { name, exact: true }).click(), says = (text) => box.getByText(text).first().waitFor();
    await says("no Git history yet");
    await press("Begin here");
    await says("1 file not backed up yet.");
    await says("is not backed up, since some of it may be private");
    assert.deepEqual(await box.locator(".git-backup-files li").allInnerTexts().then((all) => all.map((t) => t.replace(/\s+/g, " "))), ["new One.md"]);
    await box.getByLabel("What this backup is called").fill("The first <b>");
    await page.keyboard.press("Enter");
    await says("Everything is backed up.");
    await box.locator(".git-backup-last", { hasText: "The first <b>" }).waitFor();
    // Another place, and another computer that has written in the same line.
    await git(at, ["remote", "add", "origin", between]);
    await press("Back up now");
    await says("Here and in origin it is the same.");
    await git(other, ["clone", "-q", between, "."]);
    writeFileSync(join(other, "One.md"), "theirs\n");
    await git(other, ["commit", "-qam", "theirs"]);
    await git(other, ["push", "-q"]);
    writeFileSync(join(at, "One.md"), "ours\n");
    await press("Back up now");
    await says("Changed in the same places here and in origin");
    assert.equal(readFileSync(join(at, "One.md"), "utf8"), "ours\n");
    await press("Keep both");
    await says("Here and in origin it is the same.");
    assert.equal(await box.locator(".git-backup-against").count(), 0);
    const all = readdirSync(at).filter((name) => name.endsWith(".md")).sort();
    assert.deepEqual([all.length, ...all.map((name) => readFileSync(join(at, name), "utf8")).sort()], [2, "ours\n", "theirs\n"]);
    assert.doesNotMatch((await git(between, ["log", "--all", "--name-only", "--format="])).out, /data/);
    // Another computer that has begun a history of its own, and a link that leads out of the notes.
    const [third, apart] = [join(base, "third"), join(base, "apart.git")];
    for (const folder of [third, apart]) mkdirSync(folder);
    await git(apart, ["init", "-q", "--bare"]);
    await git(third, ["init", "-q"]);
    writeFileSync(join(third, "Third.md"), "third\n");
    await git(third, ["add", "."]);
    await git(third, ["commit", "-qm", "third"]);
    await git(third, ["push", "-q", apart, "main"]);
    await git(at, ["remote", "set-url", "origin", apart]);
    symlinkSync(third, join(at, "Link"), "junction");
    await press("Back up now");
    await says("each have a history of their own");
    await says("This is a link to another place, and what is there is not backed up: Link");
    await press("Join them");
    await says("Here and in origin it is the same.");
    assert.equal(readFileSync(join(at, "Third.md"), "utf8"), "third\n");
    assert.match((await git(apart, ["ls-tree", "-r", "--name-only", "main"])).out, /One\.md/);
    // A folder that has history already, on a computer where nobody has said that it is to be used.
    await page.evaluate(() => { minna.remember("git-backup/uses", false); minna.go("notes"); });
    await go("form:git-backup");
    await box.getByRole("button", { name: "Use it" }).waitFor();
    // No Git at all.
    await page.evaluate(() => { computer.run = undefined; minna.go("notes"); });
    await go("form:git-backup");
    await says("Git is not to be found on this computer");
  } finally {
    rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("terminal: started when it is pressed, drawn, typed in, pasted with care, and no code reaches the clipboard", async () => {
  await page.evaluate(() => {
    // The clipboard may be that of whoever runs this, so it is never touched, and every try is written down.
    window.copied = [];
    for (const how of ["read", "readText", "write", "writeText"]) navigator.clipboard[how] = async (...what) => void copied.push([how, ...what]);
    document.execCommand = (how) => (copied.push([how]), true);
    const { core } = minna, letters = (text) => new TextEncoder().encode(text);
    const it = (window.it = { asked: [], got: "", sizes: [], out: [], wake: () => {}, say: (text) => (it.out.push(letters(text)), it.wake()), end: null, opened: [] });
    core.program = async (plugin, id, what) => (it.asked.push(what), (it.end = null), 7);
    core.powerRead = async (id, which) => {
      if (which === "err") return new Uint8Array();
      while (!it.out.length && it.end === null) await new Promise((go) => (it.wake = go));
      return it.out.shift() ?? new Uint8Array();
    };
    core.powerWrite = async (id, how, bytes) => { const text = new TextDecoder().decode(bytes); how === "size" ? it.sizes.push(JSON.parse(text)) : (it.got += text); };
    core.powerWait = async () => { while (it.end === null) await new Promise((go) => setTimeout(go, 20)); return it.end; };
    core.powerStop = async () => { it.end ??= 1; it.wake(); };
    addEventListener("click", (e) => { const a = e.target.closest?.("a"); if (a) (e.preventDefault(), e.stopPropagation(), it.opened.push(a.href)); }, true);
  });
  await allow("terminal");
  await go("form:terminal");
  const box = page.locator("main .terminal"), seen = () => box.locator(".xterm-rows").innerText();
  await box.getByRole("button", { name: "Command Prompt" }).waitFor();
  assert.equal(await page.evaluate(() => it.asked.length), 0, "nothing starts by itself");
  await box.getByRole("button", { name: "Command Prompt" }).click();
  await until(() => it.asked.length === 1 && it.sizes.length);
  const [asked, size] = await page.evaluate(() => [it.asked[0], it.sizes.at(-1)]);
  assert.deepEqual([asked.file, asked.folder, asked.size.length], ["cmd.exe", ".", 2]);
  assert.ok(size[0] > 60 && size[1] > 15, size.join());
  await page.evaluate(() => { document.title = "Minna"; it.say("\x1b[31mred\x1b[m \x1b[38;2;200;30;160mtrue\x1b[m å ä ö 日本\r\nhttps://a.test/page here\r\n"); it.say("\x1b]52;c;c3RvbGVu\x07\x1b]0;stolen title\x07\x1b]8;;https://evil.test/\x07https://bank.test\x1b]8;;\x07\r\n"); });
  await until(() => document.querySelector(".xterm-rows")?.textContent.includes("bank.test"));
  assert.match(await seen(), /red true å ä ö 日本/);
  assert.equal(await page.evaluate(() => getComputedStyle([...document.querySelectorAll(".xterm-rows span")].find((one) => one.textContent === "true")).color), "rgb(200, 30, 160)");
  assert.equal(await page.title(), "Minna");
  assert.deepEqual(await page.evaluate(() => copied), []);
  // Typed. The keys of the terminal are its own, and Shift Escape leaves it.
  await page.keyboard.type("dir å");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+k");
  await until(() => it.got === "dir å\r\x0b");
  await page.keyboard.press("Shift+Escape");
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "End");
  // Pasted: a text of several lines is asked about, and what would end the pasting is taken out.
  const paste = (text) => page.evaluate((text) => { it.got = ""; const data = new DataTransfer(); data.setData("text/plain", text); document.querySelector(".xterm-helper-textarea").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })); }, text);
  await paste("one \x1b[201~line");
  assert.equal(await page.evaluate(() => it.got), "one [201~line");
  await paste("one\ntwo\n");
  await box.getByText("2 lines are done one by one").waitFor();
  assert.equal(await page.evaluate(() => it.got), "");
  await box.getByRole("button", { name: "Paste" }).click();
  await until(() => it.got === "one\rtwo\r");
  await page.evaluate(() => it.say("\x1b[?2004h."));
  await page.waitForTimeout(100);
  await paste("one\ntwo\n");
  assert.equal(await page.evaluate(() => it.got), "\x1b[200~one\rtwo\r\x1b[201~");
  // A link is opened by a press, and one that leads somewhere else than it says shows where first.
  const row = async (text) => { const at = await box.locator(".xterm-rows > div", { hasText: text }).first().boundingBox(); await page.mouse.move(at.x + 30, at.y + at.height / 2); await page.waitForTimeout(150); await page.mouse.click(at.x + 32, at.y + at.height / 2); };
  await row("a.test/page");
  await until(() => it.opened.join() === "https://a.test/page");
  await row("bank.test");
  await box.getByText("https://evil.test/").waitFor();
  assert.equal(await page.evaluate(() => it.opened.length), 1);
  // It goes on while another page is open, and ends when it is told.
  await go("notes");
  await page.evaluate(() => it.say("while away\r\n"));
  await go("form:terminal");
  await until(() => document.querySelector("main .xterm-rows")?.textContent.includes("while away"));
  await page.evaluate(() => { it.end = 3; it.wake(); });
  await box.getByText("It has ended, with the number 3.").waitFor();
  await box.getByRole("button", { name: "Windows PowerShell" }).click();
  await until(() => it.asked.length === 2);
  await box.getByRole("button", { name: "End" }).click();
  await box.getByText(/ended/).waitFor();
});

test("local-server: off until it is turned on, answers with the notes, and writes only when the person says so", async () => {
  await allow("local-server");
  await go("form:local-server");
  const box = page.locator("main .local-server"), says = (text) => box.getByText(text).first().waitFor(), ask = (path, init) => page.evaluate(([path, init]) => computer.ask(path, init), [path, init]);
  await says("Off. When it is on");
  assert.equal(await page.evaluate(() => computer.ask), undefined);
  await box.getByRole("button", { name: "Turn on", exact: true }).click();
  await says("Programs on this computer can ask");
  assert.equal(await box.getByText("made-up-key").count(), 0);
  await box.getByRole("button", { name: "Show" }).click();
  await says("made-up-key");
  await says("Nobody has asked yet.");
  assert.match((await ask("/")).text, /GET {2}\/notes/);
  const all = JSON.parse((await ask("/notes")).text), { path } = all.find((note) => note.title === "Boiler service");
  const one = await ask(`/note?path=${encodeURIComponent(path)}`);
  assert.deepEqual([one.status, /oiler/.test(one.text), /^"\d+"$/.test(one.headers.etag)], [200, true, true]);
  const found = JSON.parse((await ask("/search?q=boiler")).text);
  assert.ok(found.total > 0 && found.notes.some((note) => note.path === path && note.text));
  // Nothing but notes.
  for (const other of [".minna/data/local-server/settings.json", ".minna/arrangement.json", "../x.md", ""]) assert.equal((await ask(`/note?path=${encodeURIComponent(other)}`)).status, 404, other);
  assert.equal((await ask("/other")).status, 404);
  // Writing, first not and then.
  const put = (body, etag) => ask(`/note?path=${encodeURIComponent(path)}`, { method: "PUT", body, headers: etag ? { "if-match": etag } : {} });
  assert.deepEqual([(await ask("/notes", { method: "POST", body: "New one" })).status, (await put("x", one.headers.etag)).status], [403, 403]);
  await box.getByLabel("Programs may write too").check();
  const made = await ask("/notes?folder=Work", { method: "POST", body: "# From a program å\n\nwords" });
  assert.equal(made.status, 201, JSON.stringify(made));
  assert.match((await ask(`/note?path=${encodeURIComponent(JSON.parse(made.text).path)}`)).text, /From a program å/);
  assert.equal((await put("x")).status, 428);
  const now = await put(`${one.text}\nMore.\n`, one.headers.etag);
  assert.equal(now.status, 200);
  assert.equal((await put("over it", one.headers.etag)).status, 412);
  assert.match((await ask(`/note?path=${encodeURIComponent(path)}`)).text, /More\.\n$/);
  // It is not the person who wrote, so it is told and undone where such things are.
  const told = await page.evaluate(async () => (await minna.core.changes(0, "outside")).list.map(({ plugin, note }) => [plugin, note]));
  assert.ok(told.some(([plugin, note]) => plugin === "local-server" && note === path), JSON.stringify(told));
  assert.ok(!(await page.evaluate(() => minna.app.steps.map((s) => s.say))).some((say) => /Writing/.test(say)));
  await says(/^Asked \d+ times/);
  await box.getByRole("button", { name: "Make a new key" }).click();
  await says("new-key");
  await box.getByRole("button", { name: "Turn off" }).click();
  await says("Off. When it is on");
});
