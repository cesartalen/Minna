// Files that a plugin shows: found, opened, linked to, saved whole, and what is there when nobody shows them.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors;
beforeEach(async () => {
  context = await app.context();
  page = await context.newPage();
  page.setDefaultTimeout(10_000);
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(app.url, { timeout: 30_000 });
  await page.waitForFunction(() => window.minna?.notes.all.length && document.querySelector("[data-leaf]"));
});
afterEach(async () => {
  assert.deepEqual(errors, []);
  await context.close();
});
const allow = (id) => page.evaluate((id) => minna.allow(id, "1"), id);
const deny = (id) => page.evaluate((id) => minna.deny(id), id);
const until = (what, arg) => page.waitForFunction(what, arg);
/** As another program does it. Where a plugin shows such files, the page knows of it afterwards. */
const outside = (id, data) => page.evaluate(([id, data]) => minna.core.writeOther(id, "outside", typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data)), [id, data]);
const read = (id) => page.evaluate(async (id) => new TextDecoder().decode(await minna.core.readOther(id)).replace(/^.*\n/, ""), id);
/** The page knows of it: the list comes a moment after the change. */
const known = async (name) => {
  await page.locator("#find").fill(name);
  await page.locator("#found .row", { hasText: new RegExp(name, "i") }).waitFor();
  await page.locator("#find").fill("");
};
const run = (command, arg) => page.evaluate(([command, arg]) => minna.run(command, arg), [command, arg]);
const plan = {
  nodes: [
    { id: "a", type: "text", text: "Buy flour", x: 0, y: 0, width: 200, height: 80, color: "4", own: { kept: [1, null] } },
    { id: "b", type: "file", file: "The house/Boiler service.md", x: 300, y: 0, width: 200, height: 80 },
  ],
  edges: [{ id: "e", fromNode: "a", fromSide: "right", toNode: "b", toSide: "left" }],
  other: "stays",
};
const beside = "section.beside ";
const card = (name) => page.locator(beside + ".canvas-card", { hasText: name });
async function canvas() {
  await allow("canvas");
  await outside("The house/Kitchen plan.canvas", JSON.stringify(plan));
  await known("kitchen plan.canvas");
}

test("a canvas is found by name, opened, changed and undone, and what the plugin does not know stays", async () => {
  await canvas();
  await page.locator("#find").fill("kitchen pl");
  await page.locator("#found .row", { hasText: "Kitchen plan.canvas" }).click();
  await card("Buy flour").waitFor();
  assert.equal(await page.locator(beside + "h2").first().textContent(), "Kitchen plan.canvas");
  assert.equal(await page.locator(beside + ".canvas-lines path").count(), 1);
  // Moved by the keyboard, and then by the mouse.
  await card("Buy flour").focus();
  await page.keyboard.press("ArrowDown");
  const saved = async () => JSON.parse(await read("The house/Kitchen plan.canvas"));
  await page.waitForFunction(async () => JSON.parse(new TextDecoder().decode(await minna.core.readOther("The house/Kitchen plan.canvas")).replace(/^.*\n/, "")).nodes[0].y === 20);
  assert.deepEqual(await saved(), { ...plan, nodes: [{ ...plan.nodes[0], y: 20 }, plan.nodes[1]] });
  assert.equal(await page.evaluate(() => document.activeElement.dataset.id), "a", "the hand stays on the card");
  const at = await card("Buy flour").boundingBox();
  await page.mouse.move(at.x + 20, at.y + 20);
  await page.mouse.down();
  await page.mouse.move(at.x + 60, at.y + 50, { steps: 4 });
  await page.mouse.up();
  await page.waitForFunction(async () => JSON.parse(new TextDecoder().decode(await minna.core.readOther("The house/Kitchen plan.canvas")).replace(/^.*\n/, "")).nodes[0].x > 0);
  // Written in.
  await card("Buy flour").dblclick();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Buy rye");
  await page.keyboard.press("Escape");
  await card("Buy rye").waitFor();
  assert.equal((await saved()).nodes[0].text, "Buy rye");
  assert.deepEqual((await saved()).nodes[0].own, { kept: [1, null] });
  // Each was one step.
  for (let i = 0; i < 3; i++) await run("undo"), await page.waitForTimeout(200);
  await card("Buy flour").waitFor();
  assert.deepEqual(await saved(), plan);
  // A card leads to its note.
  await card("Boiler").dblclick();
  await page.locator(beside + ".ed").waitFor();
  await run("back");
  await card("Buy flour").waitFor();
});

test("an agent changes the canvas while the person has it open, and neither loses anything", async () => {
  await canvas();
  await run("open", "The house/Kitchen plan.canvas");
  await card("Buy flour").waitFor();
  const theirs = structuredClone(plan);
  theirs.nodes.push({ id: "c", type: "text", text: "From the agent", x: 0, y: 200, width: 200, height: 80 });
  // In the same moment: the plugin has not seen the agent's when it saves.
  await page.evaluate(([text]) => {
    void minna.core.writeOther("The house/Kitchen plan.canvas", "outside", new TextEncoder().encode(text));
    const a = document.querySelector('[data-id="a"]');
    a.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
  }, [JSON.stringify(theirs)]);
  await card("From the agent").waitFor();
  await until(() => document.querySelector('[data-id="a"]').style.left === "20px");
  theirs.nodes[0].x = 20;
  assert.deepEqual(JSON.parse(await read("The house/Kitchen plan.canvas")), theirs);
  // One that is broken says so, and is not written over.
  await outside("The house/Kitchen plan.canvas", '{"nodes": 7');
  await page.locator(beside + ".canvas-bad").waitFor();
  assert.equal(await read("The house/Kitchen plan.canvas"), '{"nodes": 7');
  await outside("The house/Kitchen plan.canvas", JSON.stringify(plan));
  await card("Buy flour").waitFor();
});

test("words written in a card are never lost, whatever an agent does to that card meanwhile", async () => {
  await canvas();
  const name = "The house/Kitchen plan.canvas";
  await run("open", name);
  const texts = async () => JSON.parse(await read(name)).nodes.map((n) => n.text ?? n.file);
  const saved = async (all) => {
    for (let i = 0; i < 50 && `${await texts()}` !== `${all}`; i++) await page.waitForTimeout(100);
    assert.deepEqual(await texts(), all);
  };
  const boiler = plan.nodes[1].file;
  const write = async (old, words) => {
    await card(old).dblclick();
    await page.keyboard.press("Control+a");
    await page.keyboard.type(words);
  };
  const theirs = structuredClone(plan);
  // The card goes.
  await write("Buy flour", "Buy rye");
  theirs.nodes.splice(0, 1);
  await outside(name, JSON.stringify(theirs));
  await page.waitForTimeout(400);
  assert.equal(await page.locator(".canvas-field").inputValue(), "Buy rye");
  await page.keyboard.press("Escape");
  await saved([boiler, "Buy rye"]);
  await card("Buy rye").waitFor();
  // Both change it.
  await write("Buy rye", "Buy oats");
  await outside(name, JSON.stringify({ ...plan, nodes: [plan.nodes[1], { ...plan.nodes[0], text: "Buy corn" }] }));
  await page.waitForTimeout(400);
  await page.keyboard.press("Escape");
  await saved([boiler, "Buy corn", "Buy oats"]);
  await page.getByText("Somebody else changed that card too").waitFor();
  await card("Buy oats").waitFor();
  // The file is broken for a while: the words wait in their field.
  await write("Buy oats", "Buy salt");
  await outside(name, '{"nodes": 7');
  await page.waitForTimeout(400);
  await page.keyboard.press("Escape");
  await page.getByText("The canvas was not saved").waitFor();
  assert.equal(await page.locator(".canvas-field").inputValue(), "Buy salt");
  await outside(name, JSON.stringify(plan));
  await page.locator(".canvas-field").focus();
  await page.keyboard.press("Escape");
  await until(() => document.querySelectorAll(".canvas-card").length === 3 && !document.querySelector(".canvas-field"));
  assert.deepEqual(await texts(), ["Buy flour", boiler, "Buy salt"]);
  // It is broken for good, and the canvas is left.
  await write("Buy salt", "Buy pepper");
  await outside(name, '{"nodes": 7');
  await page.waitForTimeout(400);
  await run("open", "The house/Boiler service");
  await until(() => minna.notes.all.some((n) => n.title === "Words for Kitchen plan.canvas"));
  assert.match(await page.evaluate(async () => (await minna.core.read([minna.notes.all.find((n) => /^Words for/.test(n.title)).id]))[0].text), /Buy pepper/);
  assert.equal(await read(name), '{"nodes": 7');
  await outside(name, JSON.stringify({ ...plan, nodes: [...plan.nodes, { ...plan.nodes[0], id: "s", x: 600, text: "Buy salt" }] }));
  await run("open", name);
  await card("Buy salt").waitFor();
  // The window closes, or the plugin is turned off, in the middle of it. Neither leaves the field.
  await write("Buy salt", "Buy honey");
  await page.evaluate(() => dispatchEvent(new Event("closing")));
  await saved(["Buy flour", boiler, "Buy honey"]);
  await page.keyboard.type(" and salt");
  await deny("canvas");
  await saved(["Buy flour", boiler, "Buy honey and salt"]);
  await allow("canvas");
  await card("Buy honey and salt").waitFor();
  await write("Buy honey and salt", "Buy salt");
  await page.keyboard.press("Control+,");
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await saved(["Buy flour", boiler, "Buy salt"]);
  await card("Buy salt").waitFor();
  // Something else is opened in the middle of it.
  await write("Buy salt", "Buy sugar");
  await run("open", "The house/Boiler service");
  await saved(["Buy flour", boiler, "Buy sugar"]);
});

test("a link in a note leads to a file, on the wall it is a sheet, and without its plugin it says so", async () => {
  await canvas();
  const id = "The house/Boiler service";
  await page.evaluate(async (id) => { const [{ head, text }] = await minna.core.read([id]); await minna.core.write(id, head, `${text.trimEnd()}\n\n[[Kitchen plan.canvas]] and [[gone.canvas]]\n`, "outside"); }, id);
  await run("open", id);
  assert.deepEqual(await page.locator(beside + ".ed a", { hasText: ".canvas" }).evaluateAll((all) => all.map((a) => a.className)), ["", "nowhere"]);
  await page.locator(beside + ".ed a", { hasText: "Kitchen plan" }).click();
  await card("Buy flour").waitFor();
  await run("back");
  await page.locator(beside + ".ed a", { hasText: "gone" }).click();
  await page.getByText("There is no note called “gone.canvas” yet. If it is a file, no plugin that is on shows it.").waitFor();
  await run("back");
  await run("layout", "free");
  await run("put", "file:The house/Kitchen plan.canvas");
  const sheet = page.locator("[data-leaf]", { has: page.locator(".canvas-card") });
  await sheet.waitFor();
  assert.match(await sheet.locator("header").textContent(), /Kitchen plan\.canvas/);
  await deny("canvas");
  await page.getByText("No plugin that is on shows .canvas files.").waitFor();
  assert.equal(await page.evaluate(() => minna.files?.all?.length ?? 0), 0);
  await page.locator("#find").fill("kitchen pl");
  await page.waitForTimeout(600);
  assert.equal(await page.locator('#found [data-drag^="file:"]').count(), 0);
  await run("back");
  await allow("canvas");
  await page.locator(".canvas-card", { hasText: "Buy flour" }).waitFor();
});

/** Plays a sound and shows a picture from bytes, and tries to get the same from the web. */
const SHOWS = async () => {
  const rate = 8000, wav = new DataView(new ArrayBuffer(44 + rate));
  [..."RIFF____WAVEfmt "].forEach((c, i) => wav.setUint8(i, c.charCodeAt(0)));
  [..."data"].forEach((c, i) => wav.setUint8(36 + i, c.charCodeAt(0)));
  for (const [at, n, size] of [[4, 36 + rate, 4], [16, 16, 4], [20, 1, 2], [22, 1, 2], [24, rate, 4], [28, rate, 4], [32, 1, 2], [34, 8, 2], [40, rate, 4]]) size === 4 ? wav.setUint32(at, n, true) : wav.setUint16(at, n, true);
  for (let i = 0; i < rate; i++) wav.setUint8(44 + i, 128);
  const until = (e, good) => new Promise((ok) => { e.addEventListener(good, () => ok("shown")); e.addEventListener("error", () => ok("refused")); setTimeout(() => ok("nothing"), 5000); });
  const load = (tag, good, src) => { const e = document.createElement(tag), done = until(e, good); e.src = src; return done.then((is) => [is, e]); };
  const canvas = Object.assign(document.createElement("canvas"), { width: 9, height: 4 });
  canvas.getContext("2d");
  const [sound, audio] = await load("audio", "loadedmetadata", URL.createObjectURL(new Blob([wav], { type: "audio/wav" })));
  const [picture, img] = await load("img", "load", URL.createObjectURL(await new Promise((ok) => canvas.toBlob(ok))));
  const web = [];
  for (const [tag, good] of [["audio", "loadedmetadata"], ["video", "loadedmetadata"], ["img", "load"]]) {
    const blocked = new Promise((ok) => addEventListener("securitypolicyviolation", (e) => ok(e.effectiveDirective), { once: true }));
    web.push((await load(tag, good, "https://example.invalid/a"))[0], await blocked);
  }
  return [sound, audio.duration, picture, img.naturalWidth, web];
};
test("a plugin shows pictures and plays sound from bytes, and none of it from the web", async () => {
  errors.length = 0;
  assert.deepEqual(await page.evaluate(SHOWS), ["shown", 1, "shown", 9, ["refused", "media-src", "refused", "media-src", "refused", "img-src"]]);
  errors.splice(0, errors.length, ...errors.filter((e) => !/example\.invalid/.test(e)));
});

test("two plugins want the same ending: the last wins, the person can choose, and Minna's own are not given away", async () => {
  await canvas();
  await outside("a.bin", [0, 255, 13, 10, 128]);
  await allow("bytes");
  await known("a.bin");
  await run("open", "a.bin");
  await page.getByText("5: 0 255 13 10 128").waitFor();
  await outside("a.bin", [1, 2]);
  await page.getByText("2: 1 2").waitFor();
  await run("open", "The house/Kitchen plan.canvas");
  await page.locator(beside + ".bytes", { hasText: "123 34 110" }).waitFor();
  await until(() => window.report?.includes('".md" is not an ending') && window.report.includes('".png" is not') && window.report.includes('"bin" is not') && window.report.includes('".env" is not in "files" in plugin.json'));
  await run("settings");
  await page.getByRole("dialog").getByText("Bytes .canvas").or(page.getByRole("dialog").getByText("Canvas", { exact: true })).first().waitFor();
  await page.keyboard.press("Escape");
  await page.evaluate(() => minna.change("The other one", (draft) => void (draft.use["file:.canvas"] = "canvas")));
  await card("Buy flour").waitFor();
  await deny("canvas");
  await page.locator(beside + ".bytes").waitFor();
  await deny("bytes");
  await page.getByText("No plugin that is on shows .canvas files.").waitFor();
  assert.equal(await page.evaluate(() => minna.core.others().then((x) => x.length)), 0, "the core has been told");
});

test("a plugin that asks the core itself sees only files that a person has been told of", async () => {
  await outside("The house/server.env", "password");
  await outside("The house/Plan.canvas", "{}");
  await page.route("**/plugins/hello/*/main.js", (route) => route.fulfill({ contentType: "text/javascript", body: `export function start(minna) {
    window.seen = minna.core.showEndings().then(() => minna.core.others()).then((all) => all.map((f) => f.id));
  }` }));
  await allow("hello");
  await until(() => window.seen);
  assert.deepEqual(await page.evaluate(() => window.seen), []);
  await allow("canvas");
  assert.deepEqual(await page.evaluate(async () => { await minna.core.showEndings(); return (await minna.core.others()).map((f) => f.id); }), ["The house/Plan.canvas"]);
});

test("on a phone the name of the file is above it", async () => {
  await canvas();
  await page.setViewportSize({ width: 360, height: 740 });
  await run("open", "The house/Kitchen plan.canvas");
  await card("Buy flour").waitFor();
  assert.ok(await page.locator(beside + "h2", { hasText: "Kitchen plan.canvas" }).isVisible());
});

test("which files a plugin shows is said in Settings", async () => {
  await run("settings");
  const box = page.getByRole("dialog");
  await box.getByRole("button", { name: "Turn on Bytes" }).click();
  await box.getByText("On. It shows .bin and .canvas files.").waitFor();
});

test("a new canvas is made from the page's menu, and undone it is gone", async () => {
  await allow("canvas");
  await run("canvas-new");
  await card("Enter to write").waitFor();
  await run("canvas-new");
  await page.locator(beside + "h2", { hasText: "Canvas 2.canvas" }).waitFor();
  await run("undo");
  await page.getByText("This file is not in your folder now.").waitFor();
  assert.deepEqual(await page.evaluate(() => minna.core.others().then((x) => x.map((f) => f.id))), ["Canvas.canvas"]);
});

test("a plugin moves and removes files, makes a folder and a note with these very letters, and each is undone by itself", async () => {
  await page.route("**/plugins/hello/*/main.js", (route) => route.fulfill({ contentType: "text/javascript", body: "export const start = (minna) => { window.own = minna; };" }));
  await allow("hello");
  await until(() => window.own);
  await canvas();
  await page.evaluate(() => {
    const { core } = minna;
    window.folders = [];
    const { newFolder } = core;
    core.newFolder = (path) => (folders.push(path), newFolder(path));
  });
  const files = (what, ...args) => page.evaluate(([what, args]) => own.files[what](...args).then(() => "ok", (e) => e.code), [what, args]);
  const all = () => page.evaluate(() => minna.core.others().then((x) => x.map((f) => f.id)));
  const from = "The house/Kitchen plan.canvas", to = "Plans/Kitchen.canvas";
  // Nobody looks at the list meanwhile, and the first who does has it right.
  assert.equal(await files("remove", from), "ok");
  await page.waitForTimeout(200);
  await run("undo");
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate((from) => own.files.get(from)?.id, from), from);
  await run("open", from);
  await card("Buy flour").waitFor();
  assert.equal(await files("move", from, to), "ok");
  assert.deepEqual(await all(), [to]);
  await until((to) => own.files.get("kitchen.canvas")?.id === to, to);
  await run("undo");
  assert.deepEqual(await all(), [from]);
  await card("Buy flour").waitFor();
  assert.equal(await files("move", from, "a.pdf"), "name");
  assert.equal(await files("move", "none.canvas", to), "missing");
  await outside(to, "{}");
  assert.equal(await files("move", from, to), "taken");
  assert.equal(await files("remove", from), "ok");
  assert.deepEqual(await all(), [to]);
  await page.getByText("This file is not in your folder now.").waitFor();
  await run("undo");
  await card("Buy flour").waitFor();
  await run("redo");
  await page.getByText("This file is not in your folder now.").waitFor();
  assert.equal(await files("folder", "Plans/2027"), "ok");
  assert.deepEqual(await page.evaluate(() => folders), ["Plans/2027"]);

  const text = "# Tea\r\n\r\nNo date.  \n";
  const made = await page.evaluate((text) => own.notes.make("Synced/Green tea.md", text), text);
  assert.equal(made.id, "Synced/Green tea");
  assert.equal(await page.evaluate(async () => (await minna.core.read(["Synced/Green tea"]))[0].text), text);
  assert.equal(await page.evaluate(() => own.notes.make("Synced/Green tea", "x").catch((e) => e.code)), "taken");
  await run("undo");
  await until(() => !minna.notes.get("Synced/Green tea"));
});

test("what others do to such files is listed as files, with nothing to see before and after", async () => {
  await canvas();
  await page.evaluate(async () => {
    const change = (id, kind, picture, name) => ({ id, run: 900, at: Date.now(), by: "outside", note: `The house/${name}`, title: name, kind, from: null, pieces: [], cut: false, wrote: "", why: "", undone: null, picture });
    const list = [change("901", "edited", "yes", "Kitchen plan.canvas"), change("902", "removed", "yes", "old.canvas"), change("903", "edited", "big", "huge.canvas")];
    minna.core.changes = async (_, by) => ({ more: false, list: by === "outside" ? list : [], unkept: { count: 1, some: ["The house/huge.canvas"] } });
    minna.core.pictureSides = async () => { throw new Error("no sides for a file"); };
    await minna.core.create("inbox", "Something, so that the list is read again");
    minna.go("form:night");
  });
  await page.getByText("This cannot be undone: Minna keeps no copies of files over 10 MB.").waitFor();
  await page.getByText("Minna keeps copies of your pictures and other files, so that").waitFor();
  await page.getByRole("button", { name: "old.canvas removed" }).click();
  await page.getByText("The file was in The house.").waitFor();
  assert.equal(await page.locator(".night img").count(), 0);
  await page.getByRole("button", { name: "Kitchen plan.canvas" }).first().click();
  await page.getByRole("button", { name: "Open file" }).click();
  await card("Buy flour").waitFor();
});
