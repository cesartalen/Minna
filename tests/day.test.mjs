// A person's first day, in the real release window with real files: every area once, by clicks and keys.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { choose, fresh, launch, put, sample, sleep } from "./window.mjs";

const data = fresh("day");
const notes = join(data, "My notes");
const file = (name) => join(notes, name);
/** While a note is saved its name is free for a moment, between two moves. */
const has = (name, text) => {
  try {
    return readFileSync(file(name), "utf8").includes(text);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    return false;
  }
};
/** Until it is so, or a failure that says what was waited for. */
async function until(is) {
  for (let i = 0; i < 300; i++) {
    if (await is()) return;
    await sleep(50);
  }
  assert.fail(`never so: ${is}`);
}

let app, page;
const errors = [];
async function open(...args) {
  app = await launch(data, args);
  page = app.page;
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
}
const button = (name) => page.getByRole("button", { name, exact: true }).first();
const says = (text) => page.getByText(text).first().waitFor();
const beside = () => page.locator("section.beside");
const sheet = (title) => page.locator("[data-leaf]").filter({ has: page.locator("[data-drag^=leaf]", { hasText: title }) }).first();
const titled = (name, title) => until(async () => (await button(name).getAttribute("title")).startsWith(title));
/** Nothing glides any more. */
const still = () => page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"));
/** Pulls something by the mouse, as a hand does. */
async function pull(from, dx, dy) {
  const box = await from.boundingBox();
  const [x, y] = [box.x + Math.min(40, box.width / 2), box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 5 });
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await sleep(150);
  await page.mouse.up();
}
/** Out of writing, out of the note, out of the search. */
async function home() {
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press("Escape");
    await sleep(100);
  }
  await button("Today").click();
}
async function find(words) {
  await home();
  await page.keyboard.press("/");
  await page.keyboard.type(words);
  await page.locator("#found .row").first().click();
  await beside().locator(".ed").waitFor();
}

test("the first day", { timeout: 600_000 }, async (t) => {
  t.after(() => app?.kill());

  await t.test("a first start, and an empty folder", async () => {
    await open();
    await page.getByRole("heading", { name: "Where should your notes live?" }).waitFor();
    await app.close();
    mkdirSync(notes);
    choose(data, notes);
    await open();
    await button("Everything else").waitFor();
    await says("Write the first note");
  });

  await t.test("the first words are a file, and are seen at once", async () => {
    await page.getByPlaceholder("Write anything").first().click();
    await page.keyboard.type("Köp mjölk och ägg");
    await page.keyboard.press("Enter");
    await until(() => has("inbox/Köp mjölk och ägg.md", "Köp mjölk och ägg"));
    await sheet("Everything else").getByText("Köp mjölk och ägg").first().waitFor();
  });

  await t.test("notes that come from elsewhere are on the screen, with their parts", async () => {
    sample(notes);
    await sheet("Italian").waitFor();
    await sheet("The house").getByText("Boiler service").first().waitFor();
  });

  await t.test("writing, and undo and redo over a restart", async () => {
    await sheet("The house").getByText("Boiler service").first().click();
    await beside().getByRole("button", { name: "Edit" }).click();
    await beside().locator(".ed p").first().click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" Written by hand.");
    await until(() => has("The house/Boiler service.md", "Written by hand."));
    await page.keyboard.press("Escape");
    await titled("Undo", "Undo: Writing in “Boiler service”");
    await app.close();
    await open();
    await titled("Undo", "Undo: Writing in “Boiler service”");
    await button("Today").click();
    await page.keyboard.press("Control+z");
    await until(() => !has("The house/Boiler service.md", "Written by hand."));
    await app.close();
    await open();
    await titled("Redo", "Redo: Writing in “Boiler service”");
    await page.keyboard.press("Control+y");
    await until(() => has("The house/Boiler service.md", "Written by hand."));
  });

  await t.test("what is typed when the cross is pressed is saved", async () => {
    await find("sourdough routine");
    await beside().getByRole("button", { name: "Edit" }).click();
    await beside().locator(".ed p").first().click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" The last words.");
    await app.close();
    assert.ok(has("The kitchen/Sourdough routine.md", "The last words."));
    await open();
  });

  await t.test("a change from outside while it is read and written", async () => {
    const name = "The house/Roof tiles.md";
    put(file(name), "# Roof tiles\nTwo tiles are loose.\n");
    await find("roof tiles");
    put(file(name), "# Roof tiles\nTwo tiles are loose.\n\nThe roofer is called.\n");
    await beside().getByText("The roofer is called.").waitFor();
    await beside().getByRole("button", { name: "Edit" }).click();
    await beside().locator(".ed p").first().click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Mine.");
    // Minna may have saved by now, and the other program begins from what is in the file.
    put(file(name), readFileSync(file(name), "utf8").replace("is called", "comes on Monday"));
    await until(() => has(name, "Two tiles are loose. Mine.\n\nThe roofer comes on Monday."));
    await home();
    await button("What changed").click();
    await says("What was changed outside Minna");
    await page.locator("main").getByText("Roof tiles").first().waitFor();
  });

  await t.test("another program writes back what it read before the last words were written", async () => {
    const name = "The house/Gutters.md";
    put(file(name), "# Gutters\nFull of leaves.\n\nA ladder is needed.\n");
    await find("gutters");
    await beside().getByRole("button", { name: "Edit" }).click();
    await beside().locator(".ed p").first().click();
    await page.keyboard.press("End");
    for (const [typed, saved] of [[" Mine.", "leaves. Mine."], ["\nA new line.", "Mine.\n\nA new line."]]) {
      const older = readFileSync(file(name), "utf8");
      await page.keyboard.type(typed);
      await until(() => has(name, saved));
      await sleep(1500);
      put(file(name), older.replace(/A.* ladder/, "A long ladder"));
      await until(() => has(name, saved) && has(name, "A long ladder"));
    }
    await page.keyboard.type(" And more.");
    await until(() => has(name, "Full of leaves. Mine.\n\nA new line. And more.\n\nA long ladder is needed."));
    await page.keyboard.press("Escape");
    await home();
  });

  await t.test("a picture that is pasted lies beside the note", async () => {
    await find("paint colours");
    await beside().getByRole("button", { name: "Edit" }).click();
    await beside().locator(".ed p").first().click();
    // An event in the page, so that the clipboard is left alone.
    await beside().locator(".ed").evaluate(async (ed) => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 40, height: 30 });
      const picture = await new Promise((ok) => canvas.toBlob(ok));
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([picture], "image.png", { type: "image/png" }));
      ed.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    });
    await until(() => beside().locator(".ed img").first().evaluate((e) => e.naturalWidth === 40).catch(() => false));
    await until(() => has("The house/Paint colours.md", "](pictures/"));
    assert.equal(readdirSync(file("The house/pictures")).length, 1);
  });

  await t.test("search by other words, and a picture", async () => {
    await home();
    await page.keyboard.press("/");
    await page.keyboard.type("heating man");
    await page.locator("#found .row", { hasText: "Boiler service" }).first().waitFor();
    await page.keyboard.press("Escape");
    await find("two tides");
    await until(() => beside().locator("img").first().evaluate((e) => e.naturalWidth > 0));
  });

  await t.test("sheets are moved, on the page and on the wall", async () => {
    await home();
    await still();
    const [a, b] = [await sheet("The house").boundingBox(), await sheet("News").boundingBox()];
    await pull(sheet("The house").locator("[data-drag^=leaf]").first(), b.x - a.x - 20, b.y - a.y + b.height / 2);
    await titled("Undo", "Undo: Moving The house");
    await button("Free").click();
    await titled("Undo", "Undo: Making the page a wall");
    await still();
    await pull(sheet("Diary").locator("[data-drag^=leaf]").first(), 100, 120);
    await titled("Undo", "Undo: Moving Diary");
    await button("Tidy").click();
  });

  await t.test("a look, a part and the questions", async () => {
    await button("Make it yours").click();
    await page.getByRole("radio", { name: "Dark" }).click();
    await until(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme === "dark"));
    await page.locator("aside[aria-label='Make it yours']").getByRole("button", { name: "Close" }).click();
    await button("New part").click();
    await page.keyboard.type("Garden");
    await page.keyboard.press("Enter");
    await until(() => has(".minna/parts.md", "## Garden"));
    await button("Settings").click();
    await button("Turn on Five questions").click();
    await page.keyboard.press("Escape");
    await button("Five questions").click();
    await says(/Question 1 of/);
    await button("Show the answer").click();
    await button("Knew it").click();
    await says(/Question 2 of/);
  });

  await t.test("a plugin is asked about, runs, changes and stops", async () => {
    const plugin = (words) => {
      put(file(".minna/plugins/lamp/plugin.json"), '{ "id": "lamp", "name": "Lamp", "api": 1 }');
      put(file(".minna/plugins/lamp/main.js"), `export function start(minna) { minna.say("${words}"); const p = document.body.appendChild(document.createElement("p")); p.id = "lamp"; p.textContent = "${words}"; return () => p.remove(); }`);
    };
    plugin("lit");
    await button("Settings").click();
    await button("Turn on Lamp").click();
    assert.equal(await page.locator("#lamp").count(), 0);
    await until(() => has(".minna/errors.txt", "Lamp (lamp): waits for the person"));
    await app.yes();
    await until(async () => (await page.locator("#lamp").textContent()) === "lit");
    await until(() => has(".minna/errors.txt", "Lamp (lamp): runs."));
    plugin("brighter");
    await until(() => has(".minna/errors.txt", "as it was before the files were last changed"));
    await button("Use the new one").click();
    assert.equal(await page.locator("#lamp").textContent(), "lit");
    await app.yes();
    await until(async () => (await page.locator("#lamp").textContent()) === "brighter");
    await until(() => has(".minna/errors.txt", "Lamp (lamp): runs."));
    const written = readFileSync(file(".minna/errors.txt"), "utf8");
    await sleep(3500); // a start is good when it has stood for three seconds
    await app.close();

    await open("--safe");
    await button("Settings").click();
    await says("Plugins from your folder are off this time");
    assert.equal(await page.locator("#lamp").count(), 0);
    await button("Close").click();
    await sleep(3500);
    assert.equal(readFileSync(file(".minna/errors.txt"), "utf8"), written, "a safe start leaves what broke the window");
    await app.close();

    await open();
    await page.locator("#lamp").waitFor({ state: "attached" });
    await page.keyboard.press("Control+Shift+F12");
    await page.waitForURL(/safe/);
    await button("Settings").click();
    await says("Plugins from your folder are off this time");
    await button("Turn off Lamp").click();
    await button("Turn on Lamp").waitFor();
    await button("Close").click();
  });

  assert.deepEqual(errors, [], "nothing went wrong unseen, and the content policy stopped nothing");

  await t.test("the folder goes away and comes back", async () => {
    await app.close();
    renameSync(notes, `${notes} elsewhere`);
    await open();
    await says("Your notes folder cannot be reached");
    await app.close();
    assert.ok(!existsSync(notes), "nothing is made where the folder was");
    renameSync(`${notes} elsewhere`, notes);
    await open();
    await home();
    await sheet("The house").getByText("Boiler service").first().waitFor();
  });
});
