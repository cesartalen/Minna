// What plugins add beside what is there, and in the text: side by side, gone when turned off, and never in the way of the words.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, afterEach, beforeEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors;
beforeEach(() => start());
async function start(options) {
  await context?.close();
  context = await app.context(options);
  page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.setDefaultNavigationTimeout(30_000);
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(app.url);
  await page.waitForFunction(() => window.minna?.notes.all.length && document.querySelector("[data-leaf]"));
}
afterEach(() => assert.deepEqual(errors, []));

const boiler = "The house/Boiler service";
const allow = (...ids) => page.evaluate(async (ids) => { for (const id of ids) await minna.allow(id, "1"); }, ids);
const deny = (id) => page.evaluate((id) => minna.deny(id), id);
const until = (what, arg) => page.waitForFunction(what, arg);
const inFolder = (id = boiler) => page.evaluate(async (id) => (await minna.core.read([id]))[0]?.text ?? null, id);
const told = () => page.evaluate(() => (window.told ?? []).splice(0));
const beside = "section.beside ";
/** Opens a note with this text after its own. */
async function show(more = "", id = boiler) {
  if (more) await page.evaluate(async ([id, more]) => { const [{ head, text }] = await minna.core.read([id]); await minna.core.write(id, head, text.trimEnd() + "\n\n" + more, "outside"); }, [id, more]);
  if (more) await until(([id, more]) => minna.notes.text(id)?.endsWith(more), [id, more]);
  await page.evaluate((id) => minna.run("open", id), id);
  await page.locator(beside + ".ed").waitFor();
  await page.waitForTimeout(400);
}
/** Begins writing on a new line at the end. */
async function write() {
  await page.locator(beside).getByRole("button", { name: "Edit" }).click();
  await page.locator(beside + ".ed").focus();
  await page.keyboard.press("Control+End");
}
const has = async (words, id) => {
  for (let i = 0; i < 80; i++) {
    if ((await inFolder(id))?.includes(words)) return;
    await page.waitForTimeout(100);
  }
  assert.fail(`“${words}” never reached the file: ${await inFolder(id)}`);
};
const reported = async (words) => {
  await until((words) => window.report?.includes(words), words).catch(async () => assert.fail(`no “${words}” in ${await page.evaluate(() => window.report)}`));
};
const inks = (name) => page.evaluate((name) => [...(CSS.highlights.get(name) ?? [])].map(String), name);

for (const order of [["adds-a", "adds-b"], ["adds-b", "adds-a"]])
  test(`two plugins add to the same places, ${order.join(" before ")}, and one leaves nothing behind`, async () => {
    await allow(...order);
    await show("The word bar stands here.");
    const look = async (letters) => {
      for (const l of ["A", "B"]) {
        const n = letters.includes(l) ? 1 : 0;
        const id = `adds-${l.toLowerCase()}`;
        await until(([id, n]) => document.querySelectorAll(`section.beside .adds.${id}`).length === n && document.querySelectorAll(`.bar .adds.${id}`).length === n, [id, n]);
        assert.equal(await page.locator(".bar").getByRole("button", { name: `bar ${l}`, exact: true }).count(), n);
        assert.equal(await page.locator(beside + "footer").getByRole("button", { name: `note ${l}`, exact: true }).count(), n);
        assert.deepEqual(await inks(id), n ? ["bar", "bar", "bar"] : [], id);
      }
    };
    await look("AB");
    assert.equal(await page.locator(beside + ".adds.adds-a").textContent(), `A note ${boiler}`);
    await page.locator(beside + "footer").getByRole("button", { name: "note A" }).click();
    await page.locator(".bar").getByRole("button", { name: "bar B" }).click();
    assert.deepEqual(await told(), [["adds-a", "note", boiler, null], ["adds-b", "bar", null, null]]);
    await page.getByRole("button", { name: "More for this page" }).click();
    for (const l of ["A", "B"]) assert.equal(await page.getByRole("dialog").getByRole("button", { name: `page ${l}` }).count(), 1);
    await page.getByRole("dialog").getByRole("button", { name: "page B" }).click();
    await page.locator("main section:not(.beside)").getByRole("button", { name: /^More for / }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: "sheet A" }).click();
    const [[, first], [, second, sheet]] = await told();
    assert.deepEqual([first, second, typeof sheet], ["page", "sheet", "string"]);
    await deny(order[0]);
    await look(order[1].at(-1).toUpperCase());
    await allow(order[0]);
    await look("AB");
    await deny(order[1]);
    await look(order[0].at(-1).toUpperCase());
    await deny(order[0]);
    await look("");
  });

test("a note in a list, a link, a tag and a part have the lines of plugins, by the right button and the menu key", async () => {
  const menu = page.locator("[popover]:popover-open");
  const pick = async (name) => { await menu.getByRole("button", { name, exact: true }).click(); await menu.waitFor({ state: "detached" }); };
  const note = page.locator(".sheets [data-note], [data-leaf] [data-note]").first();
  const id = await note.getAttribute("data-note");
  const own = "Copy a link for other programs"; // Minna's
  await note.click({ button: "right" });
  assert.deepEqual(await menu.getByRole("button").allTextContents(), [own]);
  await page.keyboard.press("Escape");
  await allow("adds-a", "adds-b");
  await note.click({ button: "right" });
  assert.deepEqual(await menu.getByRole("button").allTextContents(), [own, "list A", "list B"]);
  await pick("list B");
  assert.deepEqual(await told(), [["adds-b", "list", id, null]]);
  await note.focus();
  await page.keyboard.press("Shift+F10");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  assert.deepEqual(await told(), [["adds-a", "list", id, null]]);

  await show(`See [[${id}|it]] and [[No such note]], [a site](https://example.com/a#b), #home/heat or \`#code\` and #12. Or x#y.`);
  const text = page.locator(beside + ".ed");
  const last = text.locator("p").last();
  const args = async (at) => (await told()).map(([, place, arg]) => (assert.equal(place, at), arg));
  const links = last.locator("a");
  const hit = async (which, at) => { await which.click({ button: "right" }); await pick(`${at} A`); return (await args(at))[0]; };
  assert.deepEqual(await hit(links.nth(0), "link"), { to: id, leads: id, note: boiler });
  assert.deepEqual(await hit(links.nth(1), "link"), { to: "No such note", leads: undefined, note: boiler });
  assert.deepEqual(await hit(links.nth(2), "link"), { to: "https://example.com/a#b", leads: undefined, note: boiler });
  /** The middle of these letters. */
  const spot = (words) => last.evaluate((el, words) => {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode()); ) if (n.data.includes(words)) {
      const r = new Range();
      r.setStart(n, n.data.indexOf(words));
      r.setEnd(n, n.data.indexOf(words) + words.length);
      const b = r.getBoundingClientRect();
      return [b.x + b.width / 2, b.y + b.height / 2];
    }
  }, words);
  const right = async (words) => page.mouse.click(...(await spot(words)), { button: "right" });
  await right("#home/heat");
  await pick("tag A");
  assert.deepEqual(await args("tag"), [{ tag: "home/heat", note: boiler }]);
  for (const words of ["#code", "#12", "x#y", "and"]) { await right(words); assert.equal(await menu.count(), 0, words); }
  // While somebody writes, by the menu key with the caret in the tag. Nothing in the text is touched.
  const before = await inFolder();
  await write();
  await page.mouse.click(...(await spot("#home/heat")));
  await page.keyboard.press("Shift+F10");
  await pick("tag B");
  assert.deepEqual(await args("tag"), [{ tag: "home/heat", note: boiler }]);
  assert.ok(await text.evaluate((el) => el === document.activeElement)); // the hand is in the text again
  // One after another: the second takes the place of the first. Escape closes it and nothing more.
  await links.nth(0).click({ button: "right" });
  await right("#home/heat");
  assert.deepEqual(await menu.getByRole("button").allTextContents(), ["tag A", "tag B"]);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  assert.equal(await text.count(), 1);
  assert.equal(await inFolder(), before);

  const part = await page.evaluate(() => minna.notes.here[0].title);
  await page.locator("aside li").filter({ hasText: part }).last().hover();
  await page.locator("aside").getByRole("button", { name: `More for ${part}`, exact: true }).click();
  await pick("part A");
  assert.deepEqual((await told()).map((x) => x.slice(0, 2)), [["adds-a", "part"]]);
  // A plugin with a menu of its own, and a plugin that is turned off.
  await page.evaluate((id) => document.querySelector(`[data-leaf] [data-note="${CSS.escape(id)}"]`).addEventListener("contextmenu", (e) => e.preventDefault(), { once: true }), id);
  const again = page.locator(`[data-leaf] [data-note="${id}"]`).first();
  await again.click({ button: "right" });
  assert.equal(await menu.count(), 0);
  await deny("adds-a");
  await again.click({ button: "right" });
  assert.deepEqual(await menu.getByRole("button").allTextContents(), [own, "list B"]);
});

test("buttons by chosen words and by an empty line, and own keys while writing, write in the text", async () => {
  await allow("adds-a", "adds-b");
  await show("Some **bold** words");
  const before = await inFolder();
  await write();
  await page.keyboard.press("Control+Shift+ArrowLeft");
  await page.keyboard.press("Control+Shift+ArrowLeft");
  const bar = page.getByRole("toolbar", { name: "What to do with these words" });
  await bar.getByRole("button", { name: "words B" }).click();
  await has("Some ==**bold** words==");
  assert.deepEqual((await told()).map((x) => x.slice(0, 3)), [["adds-b", "words", boiler]]);
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Alt+q");
  await page.keyboard.press("F7");
  await has("Some **bold** words(A)(B)");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Add a table, a picture or something else" }).click();
  await bar.getByRole("button", { name: "line A" }).click();
  await has("(A)(B)\n\n- [ ] from A");
  await page.keyboard.type(" and me");
  await has("- [ ] from A and me");
  for (let i = 0; i < 12; i++) await page.keyboard.press("Control+z");
  await until((text) => minna.notes.text("The house/Boiler service") === text, before);
  assert.equal(await inFolder(), before);
});

test("a button elsewhere writes where the caret was, and in no note that is only read", async () => {
  await allow("adds-a");
  await show("The last line");
  await page.evaluate(() => minna.run("adds-a-key"));
  await write();
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowLeft");
  await page.locator(".bar").getByRole("button", { name: "bar A" }).focus();
  await page.evaluate(() => minna.run("adds-a-key"));
  await has("The last(A) line");
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "bar A", "the focus is left where it is");
  await page.locator(beside + ".ed").focus();
  await page.keyboard.type("!");
  await has("The last(A)! line");
  await page.locator(".bar").getByRole("button", { name: "bar A" }).click();
  await page.keyboard.type("?"); // a press does not take it
  await has("The last(A)!? line");
  await page.keyboard.press("Escape");
  await page.evaluate(() => minna.run("adds-a-key"));
  await page.waitForTimeout(700);
  assert.equal((await inFolder()).split("(A)").length, 2);
});

test("a caret that moves right before the hand leaves the text is where a button writes", async () => {
  await allow("adds-a");
  await show("The last line");
  await write();
  // The browser tells of a moved caret a little later, and here there is no later.
  await page.evaluate(() => {
    for (let i = 0; i < 5; i++) getSelection().modify("move", "backward", "character");
    [...document.querySelectorAll(".bar button")].find((b) => b.textContent.trim() === "bar A").focus();
    minna.run("adds-a-key");
  });
  await has("The last(A) line");
  await page.locator(beside + ".ed").focus();
  await page.evaluate(() => {
    getSelection().modify("move", "forward", "character");
    document.querySelector("header input, .side input, input").focus(); // a field takes the caret with it
    minna.run("adds-a-key");
  });
  await has("The last(A) (A)line");
});

test("suggestions of several plugins: one is taken by the keyboard, one by the pointer, and Escape puts them away", async () => {
  await allow("adds-a", "adds-b");
  await show("Well");
  await write();
  const list = page.getByRole("listbox", { name: "What it may be" });
  await page.keyboard.type(" :sm");
  await list.getByRole("option", { name: "smile B" }).waitFor();
  assert.equal(await list.getByRole("option").count(), 4);
  await page.keyboard.press("Enter");
  await has("Well **A**");
  await list.waitFor({ state: "detached" });
  await page.keyboard.press("Alt+q"); // no part of what was bold
  await has("Well **A**(A)");
  await page.keyboard.press("Control+z");
  await page.keyboard.type(" and :x");
  await list.getByRole("option", { name: "act B" }).click();
  await until(() => window.told?.length);
  assert.deepEqual(await told(), [["adds-b", "suggest", boiler, "Well A and "]]);
  await page.keyboard.type(":y");
  await list.waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.type("z");
  await page.waitForTimeout(200);
  assert.equal(await list.count(), 0);
  await page.keyboard.type(" :q");
  await list.waitFor();
  await page.keyboard.press("Control+Home"); // moving away is no question
  await list.waitFor({ state: "detached" });
  await page.keyboard.press("Control+End");
  await page.waitForTimeout(200);
  assert.equal(await list.count(), 0);
  // Written fast, Enter is a new line and not an answer to what stood there before.
  await page.keyboard.type(" :a!");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Next");
  await has(":yz :q :a!\n\nNext");
  await page.keyboard.type(" :b");
  await list.waitFor();
  await deny("adds-a");
  await deny("adds-b");
  await page.keyboard.type("c");
  await list.waitFor({ state: "detached" });
});

/** A plugin that is only this code. */
async function own(code) {
  await page.route("**/plugins/hello/*/main.js", (route) => route.fulfill({ contentType: "text/javascript", body: `export function start(minna) { window.M = minna;\n${code}\n}` }));
  await allow("hello");
}
/** Somebody else changes the file. */
const others = (from, to) => page.evaluate(async ([id, from, to]) => {
  const [{ head, text }] = await minna.core.read([id]);
  await minna.core.write(id, head, text.replace(from, to), "outside");
}, [boiler, from, to]).then(() => page.waitForTimeout(400));
const WRAP = `minna.add("command", { id: "hello-wrap", title: "Wrap", at: "bar", key: "Alt w", run() { const w = minna.writing; w.put("==" + w.chosen + "=="); } });`;

test("what a plugin writes goes just where it was asked for, whatever has happened since", async () => {
  await own(WRAP);
  await show("alpha\n\nbeta gamma\n\ndelta words");
  await write();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Home");
  for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowRight");
  await page.locator(".bar").getByRole("button", { name: "Wrap" }).focus();
  await others("alpha", "new words\n\nalpha");
  assert.equal(await page.evaluate(() => M.writing.chosen), "beta");
  await page.keyboard.press("Enter");
  await has("new words\n\nalpha\n\n==beta== gamma\n\ndelta words");
  // Answers that come bit by bit, while the person writes somewhere else and others change the file.
  await page.locator(beside + ".ed").focus();
  await page.keyboard.type("!");
  await has("==beta==! gamma");
  await page.evaluate(() => { window.at = M.writing; at.put(" one"); });
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" mine");
  await page.evaluate(() => at.put(" **two**"));
  await page.keyboard.type(" too");
  await others("new words", "newer\n\nwords");
  await page.evaluate(() => at.put(" three"));
  await page.keyboard.type(".");
  await has("newer\n\nwords\n\nalpha\n\n==beta==! one **two** three gamma\n\ndelta words mine too.");
  // Gone, changed, or not open any more: nothing is written, and it is told.
  const fault = () => page.evaluate(() => { try { at.put("LATE"); } catch (e) { return e.message; } });
  await page.locator(beside + ".ed p", { hasText: /^alpha$/ }).click();
  await page.evaluate(() => (window.at = M.writing));
  await others("alpha\n\n", "");
  assert.match(await fault(), /gone or changed/);
  await page.locator(beside + ".ed p", { hasText: /^words$/ }).dblclick({ position: { x: 12, y: 12 } });
  assert.equal(await page.evaluate(() => (window.at = M.writing).chosen), "words");
  await others("\n\nwords", "\n\nwords and more");
  await page.evaluate(() => at.put("WORDS"));
  await has("WORDS and more");
  await page.locator(beside + ".ed p", { hasText: /^newer$/ }).dblclick({ position: { x: 12, y: 12 } });
  await page.evaluate(() => (window.at = M.writing));
  await others("newer", "news");
  assert.match(await fault(), /gone or changed/);
  await page.evaluate(() => (window.at = M.writing));
  await page.keyboard.press("Escape");
  await page.evaluate(() => minna.run("close-note"));
  await until(() => !document.querySelector("section.beside .ed"));
  assert.match(await fault(), /not open for writing/);
  assert.doesNotMatch(await inFolder(), /LATE/);
});

test("what is written inside together is one step to undo: bit by bit, in many places, and with a person writing between", async () => {
  await own("");
  await show("alpha words\n\nbeta\n\n" + Array.from({ length: 300 }, (_, i) => `Line ${i} has cat and cat`).join("\n\n") + "\n\nfinish");
  const before = await inFolder();
  await write();
  const text = () => page.evaluate(() => document.querySelector("section.beside .ed").innerText);
  const same = async (want) => { await page.waitForTimeout(1200); assert.equal(await inFolder(), want); };
  // Bit by bit, over several paragraphs and a list.
  const answer = "One **two** three\n\nfour five\n\n- six\n- seven\n\neight";
  await page.evaluate(async (answer) => {
    const w = M.writing;
    await M.together("An answer", async () => {
      w.put("\n\nOne");
      for (const bit of [" **two**", " three", "\n\nfour", " five", "\n\n- six\n- seven", "\n\neight"]) { await new Promise((ok) => setTimeout(ok, 30)); w.put(bit); }
    });
    w.put("!");
  }, answer);
  await has("eight!");
  const all = await inFolder();
  await page.keyboard.press("Control+z");
  await same(all.replace("eight!", "eight"));
  await page.keyboard.press("Control+z");
  await same(before);
  await page.keyboard.press("Control+y");
  await same(all.replace("eight!", "eight"));
  await page.keyboard.press("Control+z");
  // More places than there are steps to go back, all at once and quick enough.
  await page.keyboard.type("?");
  await page.waitForTimeout(800);
  const took = await page.evaluate(async () => {
    const start = performance.now(), w = M.writing;
    const places = w.lines.flatMap(({ text }, line) => [...text.matchAll(/cat/g)].map((m) => w.at({ line, at: m.index }, { line, at: m.index + 3 })));
    window.many = places.length;
    await M.together("Dogs", () => places.forEach((at) => at.put("**dog**")));
    return performance.now() - start;
  });
  assert.equal(await page.evaluate(() => window.many), 600);
  assert.ok(took < 5000, `${took} ms`);
  await same(before.replace("finish", "finish?").replaceAll("cat", "**dog**"));
  await page.keyboard.press("Control+z");
  await same(before.replace("finish", "finish?"));
  await page.keyboard.press("Control+z");
  await same(before);
  // What a person writes between is a step of its own, and undone in the middle the answer comes to its end.
  await page.evaluate(async () => {
    const w = M.writing;
    window.done = M.together("Slow", async () => {
      w.put(" a1");
      await new Promise((ok) => (window.more = ok));
      w.put(" a2");
      await new Promise((ok) => (window.more = ok));
      w.put(" a3");
    }).then(() => "written", (e) => e.message);
  });
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("X");
  await page.evaluate(() => more());
  await until(() => document.querySelector("section.beside .ed").innerText.includes("finish a1 a2"));
  await page.keyboard.press("Control+z");
  assert.match(await text(), /X[^]*finish a1$/);
  await page.evaluate(() => more());
  assert.match(await page.evaluate(() => window.done), /gone or changed/);
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await same(before);
});

// Several carets, by what every plugin has: places that stay with their words, where they are in the window, and together.
const CARETS = `
  let carets = [], own;
  const layer = document.body.appendChild(Object.assign(document.createElement("div"), { className: "carets" }));
  const draw = () => layer.replaceChildren(...carets.map((c) => c.box).filter(Boolean).map(({ x, y, height }) => Object.assign(document.createElement("i"), { style: "position: fixed; z-index: 99; width: 2px; background: red; left: " + x + "px; top: " + y + "px; height: " + height + "px" })));
  const text = (e) => e.target.closest?.(".ed[contenteditable=true]");
  addEventListener("mousedown", (e) => {
    if (!text(e)) return;
    if (e.altKey) { if (!carets.length) carets = [minna.writing]; own = true; }
    else carets = [];
    draw();
  }, { capture: true, signal: minna.signal });
  addEventListener("mouseup", () => { if (!own) return; own = false; carets.push(minna.writing); draw(); }, { capture: true, signal: minna.signal });
  addEventListener("beforeinput", (e) => {
    if (!carets.length || !text(e)) return;
    const back = e.inputType === "deleteContentBackward";
    if (!back && e.inputType !== "insertText") return;
    e.preventDefault(); e.stopImmediatePropagation();
    minna.together("Writing in several places", () => {
      carets = carets.map((c) => {
        if (!back) return c.put(e.data.replace(/[\\\\\`*_[\\]<>#+|~$&-]/g, "\\\\$&")), c;
        const { from } = c;
        const gone = c.at({ line: from.line, at: from.at - 1 }, from);
        return gone.put(""), gone;
      });
    });
    draw();
  }, { capture: true, signal: minna.signal });
  minna.signal.addEventListener("abort", () => layer.remove());`;
test("a plugin writes at several carets at once, each letter as one step, and knows where they are in the window", async () => {
  await own(CARETS);
  await show("red apple\n\nred **pear** tree\n\n- red plum\n\n\n\nend");
  const before = await inFolder();
  await write();
  const at = async (css, text, x) => { const b = await page.locator(beside + ".ed " + css, { hasText: text }).boundingBox(); return [b.x + x, b.y + 12]; };
  const red = await page.evaluate(() => { const e = [...document.querySelectorAll("section.beside .ed p")].find((e) => e.textContent === "red apple"), r = new Range(); r.setStart(e.firstChild, 0); r.setEnd(e.firstChild, 3); return r.getBoundingClientRect().width; });
  await page.mouse.click(...(await at("p", "red apple", red)));
  await page.keyboard.down("Alt");
  await page.mouse.click(...(await at("p", "pear", red)));
  await page.mouse.click(...(await at("li > div", "plum", red)));
  await page.keyboard.up("Alt");
  await until(() => document.querySelectorAll(".carets i").length === 3);
  await page.keyboard.type("dish, *x");
  await has("reddish, \\*x apple\n\nreddish, \\*x **pear** tree\n\n- reddish, \\*x plum");
  // Each caret is drawn just after its own last letter.
  const off = await page.evaluate(() => [...document.querySelectorAll("section.beside .ed :is(p, li > div)")].filter((e) => e.textContent.startsWith("reddish")).map((e, i) => { const r = new Range(), c = document.querySelectorAll(".carets i")[i].getBoundingClientRect(); const all = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); let n = all.nextNode(); while (!n.data.includes("x")) n = all.nextNode(); r.setStart(n, n.data.indexOf("x")); r.setEnd(n, n.data.indexOf("x") + 1); const b = r.getBoundingClientRect(); return Math.max(Math.abs(b.right - c.left), Math.abs(b.top - c.top)); }));
  assert.ok(off.length === 3 && off.every((x) => x < 1.5), `${off}`);
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await has("reddish,  apple\n\nreddish,  **pear** tree\n\n- reddish,  plum");
  for (let i = 0; i < 2; i++) await page.keyboard.press("Control+z");
  await has("reddish, \\*x apple\n\nreddish, \\*x **pear** tree\n\n- reddish, \\*x plum");
  for (let i = 0; i < 8; i++) await page.keyboard.press("Control+z");
  await until((text) => minna.notes.text("The house/Boiler service") === text, before);
  // An empty line has a place in the window too, and what is gone has none.
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  const [box, line] = await page.evaluate(() => { const r = document.querySelector("section.beside .ed").lastElementChild.getBoundingClientRect(); window.at = M.writing; return [at.box, { x: r.x, y: r.y, height: r.height }]; });
  assert.ok(Math.abs(box.x - line.x) < 2 && Math.abs(box.y - line.y) < 2 && Math.abs(box.height - line.height) < 2 && !box.width, JSON.stringify([box, line]));
  await page.evaluate(() => minna.run("close-note"));
  await until(() => !document.querySelector("section.beside .ed"));
  assert.equal(await page.evaluate(() => window.at.box), null);
});

test("text beside a word is seen and is never in the note, and the paragraph with the caret has none", async () => {
  await own(`
    minna.add("mark", { id: "hello-km", find(text) { return [...text.matchAll(/(\\d+) miles/g)].map((m) => [m.index, m.index + m[0].length, "= " + Math.round(m[1] * 1.609) + "\\n km"]); } });
    minna.add("mark", { id: "hello-end", find: (text, type) => (type === "li" ? [[text.length, text.length, "end"]] : []) });`);
  const text = "Go 3 miles, then **5 miles** and [[Lena|7 miles]] on\n\nPlain words\n\n- item 2 miles\n\n| 1 miles | b |\n|---|---|\n| c | 4 miles |\n\nLast words";
  await show(text);
  const seen = () => page.locator(beside + ".ed .beside").evaluateAll((all) => all.map((e) => e.dataset.says));
  const all = ["= 5 km", "= 8 km", "= 11 km", "= 3 km", "end", "= 2 km", "= 6 km"];
  const are = async (want, why) => { for (let i = 0; i < 40 && JSON.stringify(await seen()) !== JSON.stringify(want); i++) await page.waitForTimeout(50); assert.deepEqual(await seen(), want, why); };
  await are(all, "read");
  assert.equal(await page.locator(beside + ".ed p", { hasText: "Go 3" }).evaluate((e) => e.textContent), "Go 3 miles, then 5 miles and 7 miles on");
  await write();
  await are(all, "the caret is in the last one");
  // With the arrows into each of them and out again, letter by letter.
  const line = () => page.evaluate(() => { const w = M.writing; return [w.lines[w.from.line].text, w.from.at]; });
  for (let i = 0; i < 12 && !(await line())[0].startsWith("Go 3"); i++) await page.keyboard.press("ArrowUp");
  await are(all.slice(3), "in the first");
  await page.keyboard.press("Home");
  for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.type("X");
  await has("Go 3 milesX, then");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("End");
  for (let i = 0; i < 2; i++) await page.keyboard.press("ArrowRight");
  await are(all, "in the plain one");
  assert.deepEqual(await line(), ["Plain words", 1]);
  // A press just after the words puts the caret there, whatever stands beside them.
  await page.locator(beside + ".ed li").click({ position: { x: 60, y: 10 } });
  await are(all.filter((x) => x !== "= 3 km" && x !== "end"), "in the item");
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await has("- item 2 miles!");
  await page.locator(beside + ".ed td").last().click();
  await are(["= 5 km", "= 8 km", "= 11 km", "= 3 km", "end"], "in the table");
  // A press on, just after, or far beside what is shown is in its own line.
  for (const [css, words] of [["td", "4 miles"], ["th", "1 miles"], ["li > div", "item"], ["p", "Go 3"]])
    for (const at of [0.02, 0.3, 0.6, 0.98]) {
      await page.locator(beside + ".ed p", { hasText: "Plain" }).click({ position: { x: 4, y: 10 } });
      await are(["= 5 km", "= 8 km", "= 11 km", "= 3 km", "end", "= 2 km", "= 6 km"], "all again");
      const e = page.locator(beside + ".ed " + css, { hasText: words });
      const { width } = await e.boundingBox();
      await e.click({ position: { x: width * at, y: 12 } });
      assert.match((await line())[0], new RegExp(words), `${words} at ${at}`);
    }
  // Chosen over several, and copied: only the text.
  await page.keyboard.press("Control+a");
  assert.doesNotMatch(await page.evaluate(() => M.writing.chosen), /km|end/);
  await page.locator(beside + ".ed p", { hasText: "Go 3" }).click({ position: { x: 4, y: 10 } });
  for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowDown");
  const before = await inFolder();
  await page.keyboard.press("Delete");
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(700);
  assert.equal(await inFolder(), before);
  assert.doesNotMatch(before, /km|beside/);
  await page.keyboard.press("Control+End");
  await are(all);
  await deny("hello");
  await are([], "the plugin is off");
});

test("a plugin lists the headings and goes to one, mends the word before the caret, and ticks a box", async () => {
  await own(`
    minna.add("command", { id: "hello-short", title: "Long", at: "bar", key: "Alt w", run() {
      const w = minna.writing, word = /\\S+$/.exec(w.before)[0];
      w.at({ line: w.to.line, at: w.to.at - word.length }, w.to).put("by the way");
    } });
    minna.add("command", { id: "hello-next", title: "Next heading", at: "bar", key: "Alt j", run() {
      const w = minna.writing, lines = w.lines, to = lines.findIndex((l, i) => i > w.from.line && l.type === "h");
      w.at({ line: to, at: lines[to].text.length }).go();
    } });`);
  await show(`first btw\n\n- [x] bought\n\n${"long\n\n".repeat(60)}## Far away\n\nend`);
  await write();
  await page.evaluate(() => { const w = M.writing; w.at({ line: w.lines.findIndex((l) => l.text === "first btw"), at: 9 }).go(); });
  await page.keyboard.press("Alt+w");
  await page.keyboard.type(", yes");
  await has("first by the way, yes\n\n- [x] bought");
  assert.deepEqual(await page.evaluate(() => M.writing.lines.filter((l) => l.type !== "p").map(({ type, text, level, depth, done }) => [type, text, level, depth, done])).then((all) => all.slice(-2)), [["li", "bought", undefined, 0, true], ["h", "Far away", 2, undefined, undefined]].map((l) => l.map((x) => x)));
  await page.keyboard.press("Alt+j");
  await page.keyboard.type("!");
  await has("## Far away!\n\nend");
  const box = await page.locator(beside + ".ed h2", { hasText: "Far away" }).boundingBox();
  assert.ok(box.y > 0 && box.y < 800, `it is in sight: ${box.y}`);
  // Not from where a plugin only answers.
  await page.evaluate(() => { window.at = M.writing; M.add("mark", { id: "hello-mark", find() { try { at.go(); } catch (e) { window.why = e.message; } return []; } }); });
  await until(() => /from a command/.test(window.why));
});

test("a plugin writes without taking the focus from a field", async () => {
  await own(`${WRAP} minna.add("extra", { id: "hello-field", at: "note", mount(el) { el.append(Object.assign(document.createElement("input"), { className: "field" })); } });`);
  await show("The end");
  await write();
  await page.locator(beside + ".field").click();
  await page.keyboard.type("abc");
  await page.keyboard.press("Alt+w");
  await page.keyboard.type("def");
  await has("The end====");
  assert.equal(await page.locator(beside + ".field").inputValue(), "abcdef");
});

for (const [kind, code] of [
  ["mark", `find() { minna.writing?.put("X"); return []; }`],
  ["drawing", `fits() { minna.writing?.put("X"); return false; }, mount() {}`],
  ["suggest", `offer() { minna.writing?.put("X"); }`],
])
  test(`a ${kind} that writes when it is asked is taken out, and the app goes on`, async () => {
    await own(`minna.add("${kind}", { id: "hello-x", ${code} });`);
    await show("\`\`\`c\nx\n\`\`\`\n\nCalm");
    await write();
    await page.keyboard.type(" words");
    await reported("nothing can be written from");
    await page.keyboard.type(" on");
    await has("Calm words on");
    assert.doesNotMatch(await inFolder(), /X/);
    errors = [];
  });

test("a drawing that says later that it does not fit is told, and folds no text away", async () => {
  await own(`minna.add("drawing", { id: "hello-x", fits: async () => false, mount(el) { el.textContent = "EMPTY"; } });`);
  await show("\`\`\`c\nx\n\`\`\`\n\nCalm");
  await write();
  await page.keyboard.type(" words");
  await reported('drawing "hello-x"');
  assert.equal(await page.locator(beside + "aside.drawn").count(), 0);
  errors = [];
});

test("additions in the bar without room are among the dots, and not on the way of Tab", async () => {
  await start({ viewport: { width: 780, height: 800 } });
  // From the moment they are there, and not only when the next frame is drawn.
  await page.evaluate(() => {
    new MutationObserver((_, own) => {
      const more = document.querySelector(".bar .more");
      if (!more) return;
      own.disconnect();
      const { bottom } = more.getBoundingClientRect();
      window.early = [...more.children].filter((x) => !x.inert && x.getBoundingClientRect().top > bottom - 1).length;
    }).observe(document.body, { childList: true, subtree: true });
  });
  await own(`for (let i = 0; i < 4; i++) minna.add("command", { id: "hello-" + i, title: "Long button " + i, at: "bar", run() {} });
    for (const i of ["first", "second"]) minna.add("extra", { id: "hello-" + i, at: "bar", mount(el) { el.append(Object.assign(document.createElement("button"), { textContent: i + " extra", className: "tool" })); } });`);
  await page.locator(".bar .more").getByText("first extra").waitFor();
  assert.equal(await page.evaluate(() => window.early), 0);
  const reached = new Set();
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    const now = await page.evaluate(() => { const e = document.activeElement, m = e.closest(".more"); return m && [e.textContent, e.getBoundingClientRect().top < m.getBoundingClientRect().bottom - 1]; });
    if (now) reached.add(now[0]), assert.ok(now[1], `${now[0]} can be seen`);
  }
  assert.ok(reached.size && reached.size < 6, [...reached].join());
  await page.getByRole("button", { name: "More for this page" }).click();
  const menu = page.getByRole("dialog", { name: "More for this page" });
  for (const name of ["first extra", "second extra", "Long button 3"]) assert.ok(reached.has(name) || (await menu.getByRole("button", { name }).count()), name);
  await page.keyboard.press("Escape");
  // What is searched for needs the room more.
  await page.evaluate(() => minna.choose({ label: "Boiler", notes: ["The house/Boiler service"] }));
  await page.locator(".bar .more").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "More for this page" }).click();
  await menu.getByRole("button", { name: "first extra" }).waitFor();
  await page.keyboard.press("Escape");
  await page.evaluate(() => minna.choose(null));
  await page.setViewportSize({ width: 1900, height: 800 });
  await until(() => !document.querySelectorAll(".bar .more > :nth-child(2)")[0].inert);
});

test("Escape leaves nothing over the words, and a list goes with its plugin", async () => {
  await own(`minna.add("suggest", { id: "hello-s", offer: (before) => (/:\\w*$/.test(before) ? { instead: "", options: [{ title: "runs", run() { window.ran = true; } }] } : null) });`);
  await show("Well");
  await write();
  const bar = page.getByRole("toolbar", { name: "What to do with these words" });
  const lists = page.getByRole("listbox");
  for (const words of [" :s", " [[Pa"]) {
    await page.keyboard.type(words);
    await lists.waitFor();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(150);
    assert.deepEqual([await bar.count(), await lists.count()], [0, 0], words);
  }
  await page.keyboard.type("]] :s");
  await lists.waitFor();
  await deny("hello");
  await lists.waitFor({ state: "detached" });
  assert.equal(await bar.count(), 0);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Next");
  await has(":s\n\nNext");
  assert.equal(await page.evaluate(() => window.ran), undefined);
});

test("the search offers a plugin's commands, except those that wait for an argument", async () => {
  await own(`minna.add("command", { id: "hello-a", title: "Greet all", run() { window.greeted = this.title; } }); minna.add("command", { id: "hello-b", title: "Greet one", run(who) {} });`);
  await page.locator("#find").fill("greet");
  const can = page.getByRole("group", { name: "What can be done" });
  await can.waitFor();
  assert.deepEqual(await can.getByRole("button").allInnerTexts(), ["Greet all"]);
  await can.getByRole("button").click();
  await until(() => window.greeted === "Greet all");
  await page.locator("#find").fill("greet");
  await can.waitFor();
  await deny("hello");
  await can.waitFor({ state: "detached" });
});

test("one thing in the front matter is changed while somebody writes in the note, as one step", async () => {
  await own("");
  await show("Well");
  const was = await inFolder();
  await write();
  await page.keyboard.type(" begun");
  const steps = () => page.evaluate(() => minna.app.steps.length);
  assert.equal(await page.evaluate(async (id) => (await M.notes.set(id, "read", true)).ok, boiler), true);
  await page.keyboard.type(" and done");
  await has("Well begun and done");
  const now = await inFolder();
  assert.match(now, /^---\n(?:.*\n)*?read: true\n(?:.*\n)*?---\n/);
  assert.equal(now.replace("read: true\n", "").replace(" begun and done", "").replace(/^---\n---\n/, "").trimEnd(), was.trimEnd());
  await until((id) => minna.notes.get(id).meta.read === "true", boiler);
  const before = await steps();
  await page.evaluate(async (id) => { await M.notes.set(id, "read", true); }, boiler);
  assert.equal(await steps(), before, "the same again is no step");
  await page.evaluate(async (id) => { await M.notes.set(id, "stars", 4); }, boiler);
  assert.equal(await steps(), before + 1);
  await page.evaluate(() => minna.undo());
  await until((id) => minna.notes.get(id).meta.stars === undefined, boiler);
  assert.ok((await inFolder()).includes("read: true"));
  // Many at once do not lose each other.
  await page.evaluate(async (id) => { await Promise.all(["a", "b", "c", "d"].map((x) => M.notes.set(id, x, x))); }, boiler);
  const all = await inFolder();
  for (const x of ["a", "b", "c", "d"]) assert.ok(all.includes(`\n${x}: ${x}\n`), x);
  assert.equal(await page.evaluate(() => M.notes.set("Nowhere/None", "a", 1).catch((e) => e.code)), "missing");
  // The whole text, with a name of one's own for the step, and a file of one's own that is not there yet.
  const other = "The house/Warranties and receipts";
  const words = await page.evaluate(async (id) => {
    await Promise.all(["one", "two", "three"].map((x) => M.notes.change(id, (text) => `${text}\n${x}\n`, `Adding ${x}`)));
    const steps = minna.app.steps.length;
    await M.notes.change(id, () => undefined, "Nothing");
    await M.notes.change(".minna/data/sort/list.json", (text) => `${text}[1]`, "The list");
    return [minna.app.steps.slice(-4).map((s) => s.say), minna.app.steps.length - steps];
  }, other);
  assert.deepEqual(words, [["Adding one", "Adding two", "Adding three", "The list"], 1]);
  assert.match(await inFolder(other), /\none\n\ntwo\n\nthree\n$/);
  assert.equal(await page.evaluate(() => M.core.read([".minna/data/sort/list.json"]).then(([now]) => now.text)), "[1]");
});

test("a plugin reads and writes front matter with types and levels, also while somebody writes", async () => {
  await own("");
  await show("Well");
  const was = await inFolder();
  await write();
  await page.keyboard.type(" begun");
  await page.evaluate((id) => { window.seen = []; M.watch(() => M.notes.properties(id)?.reminders, (now) => seen.push(now)); }, boiler);
  const add = (at) => page.evaluate(([id, at]) => M.notes.set(id, "Reminders", (now) => [...(now ?? []), { at, days: ["mon"], on: true }]).then((r) => r.ok), [boiler, at]);
  assert.deepEqual(await Promise.all([add("09:30"), add("10:00")]), [true, true]); // none is lost
  const both = [{ at: "09:30", days: ["mon"], on: true }, { at: "10:00", days: ["mon"], on: true }];
  await until((both) => JSON.stringify(seen.at(-1)) === JSON.stringify(both), both);
  assert.ok((await inFolder()).includes("Reminders:\n  - at: 09:30\n    days: [mon]\n    on: true\n  - at: 10:00\n"));
  await until((id) => "reminders" in minna.notes.get(id).meta, boiler);
  await has("Well begun");
  await page.evaluate((id) => M.notes.set(id, "reminders", null), boiler);
  await until(() => seen.at(-1) === undefined);
  assert.equal((await inFolder()).replace(" begun", "").trimEnd(), was.trimEnd());
  assert.deepEqual(await page.evaluate(() => M.notes.properties("Nowhere/None") ?? null), null);
  await until(() => JSON.stringify(M.notes.properties("Nowhere/None")) === "{}");
});

test("what is dragged can be let go of in a form of a plugin's, which says what it would do", async () => {
  await own(`minna.add("form", { id: "hello-f", title: "Shelves", mount(el) {
    el.innerHTML = '<button class="row">One</button><div class="hello-a">A</div><div class="hello-b">B</div>';
    for (const d of el.querySelectorAll("div")) d.style.height = "120px";
    el.firstChild.dataset.note = minna.notes.all[0].id;
    window.got = [];
    const stop = minna.drop(el, (what, x, y) => {
      const on = document.elementsFromPoint(x, y).find((e) => /^hello-[ab]$/.test(e.className));
      if (window.bad) throw new Error("no shelf");
      return on && what.startsWith("note:") && { says: "to shelf " + on.textContent, at: on, drop: () => got.push([what.slice(5), on.textContent]) };
    });
    return { stop };
  } });`);
  await page.evaluate(() => minna.go("form:hello-f"));
  const row = page.locator("main .row", { hasText: "One" });
  await row.waitFor();
  await page.waitForTimeout(400);
  const pull = async (to) => {
    const [a, b] = [await row.boundingBox(), await page.locator(to).boundingBox()];
    await page.mouse.move(a.x + 20, a.y + 10);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 6 });
    await page.waitForTimeout(100);
    return b;
  };
  const b = await pull(".hello-b");
  assert.match(await page.locator(".card").innerText(), /to shelf B/);
  await page.waitForTimeout(200);
  const slot = await page.locator("body > .slot").boundingBox();
  assert.ok(Math.abs(slot.y - b.y) < 2 && Math.abs(slot.height - b.height) < 2, JSON.stringify([slot, b]));
  await page.mouse.up();
  const first = await page.evaluate(() => minna.notes.all[0].id);
  assert.deepEqual(await page.evaluate(() => got), [[first, "B"]]);
  assert.equal(await page.locator(beside).count(), 0, "it was no press");
  await pull(".hello-a");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal(await page.evaluate(() => got.length), 1);
  // One that throws is told of once, and the drag goes on without it.
  await page.evaluate(() => (window.bad = true));
  await pull(".hello-a");
  await page.mouse.up();
  await reported("no shelf");
  assert.equal(await page.evaluate(() => got.length), 1);
  errors.splice(0);
});

test("Ctrl Z in an empty field undoes what was done last, but brings back what was emptied in it", async () => {
  await own(`minna.add("form", { id: "hello-f", title: "Add", mount(el) { const i = el.appendChild(document.createElement("input")); i.id = "hello-i"; i.onkeydown = async (e) => { if (e.key !== "Enter") return; const { value } = i; i.value = ""; await minna.notes.create("# " + value, "Diary"); window.made = value; }; } });`);
  await page.evaluate(() => minna.go("form:hello-f"));
  await page.locator("#hello-i").focus();
  await page.keyboard.type("Zork");
  await page.keyboard.press("Enter");
  await until(() => window.made === "Zork" && minna.notes.all.some((n) => n.title === "Zork"));
  await page.keyboard.press("Control+z");
  await until(() => !minna.notes.all.some((n) => n.title === "Zork"));
  await page.keyboard.press("Control+y");
  await until(() => minna.notes.all.some((n) => n.title === "Zork"));
  await page.keyboard.type("abc");
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  await page.keyboard.press("Control+z");
  await until(() => document.querySelector("#hello-i").value === "abc");
  assert.ok(await page.evaluate(() => minna.notes.all.some((n) => n.title === "Zork")));
});

// "(5 kg)" is a button that adds one and a field, "due:x" a field that writes as one types, and every item has a button after it.
const INLINE = `
  const put = (tag, props) => Object.assign(document.createElement(tag), props);
  window.ups = { mount: 0, stop: 0 };
  minna.add("inline", {
    id: "hello-kg", title: "Weight",
    find: (text) => [...text.matchAll(/\\((\\d+) kg\\)/g)].map((m) => [m.index, m.index + m[0].length]),
    mount(el, given) {
      window.ups.mount++;
      let now = given;
      const button = put("button", { className: "kg", onclick: () => now.put("(" + (Number(/\\d+/.exec(now.text)) + 1) + " kg)") });
      const draw = () => (button.textContent = now.text.slice(1, -1));
      draw();
      el.append(button, put("span", { className: "plain", textContent: " ⚖" }));
      return { update(next) { now = next; draw(); }, stop: () => window.ups.stop++ };
    },
  });
  minna.add("inline", {
    id: "hello-due",
    find: (text) => [...text.matchAll(/due:(\\w*)/g)].map((m) => [m.index, m.index + m[0].length]),
    mount(el, given) {
      let now = given;
      const field = put("input", { className: "due", value: now.text.slice(4), oninput: () => now.put("due:" + field.value) });
      el.append(field);
      return { update(next) { now = next; if (field.value !== now.text.slice(4)) field.value = now.text.slice(4); } };
    },
  });
  minna.add("inline", { id: "hello-end", find: (text, type) => (type === "li" ? [[text.length, text.length]] : []), mount: (el, given) => el.append(put("button", { className: "done", textContent: "Done", onclick: () => given.put(" (done)") })) });`;
const INSIDE = "Lift **(5 kg)** and (7 kg) now\n\nPay due:soon please\n\n- milk\n\n| (1 kg) | b |\n|---|---|\n| c | due:x |\n\nLast words";

test("a button and a field in a line write in its own words only, in one step each, and the words show where the caret is", async () => {
  await own(INLINE);
  await show(INSIDE);
  const before = await inFolder();
  const all = (css) => page.locator(`${beside}.ed ${css}`);
  const are = async (css, want, why) => { let now; for (let i = 0; i < 60; i++) { now = await all(css).evaluateAll((all) => all.map((e) => e.value || e.textContent)); if (JSON.stringify(now) === JSON.stringify(want)) return; await page.waitForTimeout(50); } assert.deepEqual(now, want, why); };
  await are(".kg", ["5 kg", "7 kg", "1 kg"], "read");
  await are(".due", ["soon", "x"]);
  await are(".done", ["Done"]);
  assert.equal(await all("p").filter({ hasText: "Lift" }).evaluate((e) => e.innerText.replace(/\s+/g, " ")), "Lift 5 kg ⚖ and 7 kg ⚖ now");
  // While reading, as a box can be ticked.
  await all(".kg").nth(1).click();
  await has("Lift **(5 kg)** and (8 kg) now");
  await write();
  assert.equal(await inFolder(), before.replace("7 kg", "8 kg"));
  await all(".kg").first().click();
  await all(".kg").first().click();
  await has("Lift **(7 kg)** and (8 kg) now");
  await are(".kg", ["7 kg", "8 kg", "1 kg"]);
  assert.equal(await page.evaluate(() => document.activeElement.className), "kg", "the button keeps the focus");
  await page.keyboard.press("Enter");
  await has("Lift **(8 kg)** and");
  for (let i = 0; i < 3; i++) await page.keyboard.press("Control+z");
  await has("Lift **(5 kg)** and (8 kg) now");
  await page.keyboard.press("Control+y");
  await has("Lift **(6 kg)** and (8 kg) now");
  // A field that writes for every letter keeps its focus and its caret.
  await all(".due").first().click();
  await page.keyboard.press("Home");
  await page.keyboard.type("very");
  await has("Pay due:verysoon please");
  assert.deepEqual(await page.evaluate(() => [document.activeElement.className, document.activeElement.selectionStart]), ["due", 4]);
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Delete");
  await page.keyboard.press("Enter");
  await has("Pay due:veroon please");
  await all(".due").nth(1).fill("y1");
  await has("| c | due:y1 |");
  await all(".done").click();
  await has("- milk (done)");
  // With the arrows, letter by letter: the words are there as soon as the caret is in the paragraph.
  await all("p").filter({ hasText: "Last words" }).click();
  await page.keyboard.press("Control+End");
  const line = () => page.evaluate(() => { const w = M.writing; return [w.lines[w.from.line].text, w.from.at]; });
  for (let i = 0; i < 12 && !(await line())[0].startsWith("Lift"); i++) { await page.keyboard.press("ArrowUp"); await page.waitForTimeout(30); }
  await are(".kg", ["1 kg"], "in the first");
  await page.keyboard.press("Home");
  for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.type("1");
  await has("Lift **(16 kg)** and (8 kg) now");
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowRight");
  await are(".kg", ["16 kg", "8 kg", "1 kg"]);
  // A press on what is no button goes to the words.
  await all(".plain").nth(1).click();
  await are(".kg", ["1 kg"]);
  assert.deepEqual(await line(), ["Lift (16 kg) and (8 kg) now", 17]);
  await page.keyboard.type("Z");
  await has("and Z(8 kg) now");
  assert.equal(await inFolder(), before.replace("(5 kg)** and (7", "(16 kg)** and Z(8").replace("due:soon", "due:veroon").replace("due:x", "due:y1").replace("- milk", "- milk (done)"));
  await deny("hello");
  await until(() => !document.querySelector(".ed .inline, .ed .covered"));
  const ups = await page.evaluate(() => window.ups);
  assert.equal(ups.mount, ups.stop);
});

test("with things inside its lines a text is chosen, copied, cut and written in as it is in the file", async () => {
  await own(INLINE);
  await show("Before (3 kg)[a (4 kg) b](https://example.com)[(5 kg)](https://example.org) it\n\nPay due:soon\n\nEnd");
  const before = await inFolder();
  await write();
  await until(() => document.querySelectorAll(".ed .kg").length === 2); // a piece of a link stays as it is
  const copied = () => page.evaluate(() => { const data = new DataTransfer(); document.querySelector("section.beside .ed").dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true })); return ["text/plain", "text/html", "text/x-minna"].map((x) => data.getData(x)); });
  await page.keyboard.press("Shift+ArrowUp");
  await page.keyboard.press("Control+a");
  const [plain, html, own1] = await copied();
  assert.match(plain, /Before \(3 kg\)a \(4 kg\) b\(5 kg\) it\nPay due:soon\nEnd$/);
  assert.ok(own1.includes("Pay due:soon"));
  assert.ok(html.includes("(3 kg)") && !/button|input|covered|inline|⚖/.test(html), html);
  await page.keyboard.press("Delete");
  await until((text) => minna.notes.text("The house/Boiler service") !== text, before);
  await page.keyboard.press("Control+z");
  await until((text) => minna.notes.text("The house/Boiler service") === text, before);
  await page.keyboard.press("Control+End");
  // Somebody else changes the line while a field in it has the focus.
  await page.locator(beside + ".due").click();
  await page.keyboard.press("End");
  await page.evaluate(async () => { const [{ head, text }] = await minna.core.read(["The house/Boiler service"]); await minna.core.write("The house/Boiler service", head, text.replace("Pay due:soon", "You pay due:soon"), "outside"); });
  await until(() => document.querySelector("section.beside .ed").textContent.includes("You pay"));
  await page.keyboard.type("er");
  await has("You pay due:sooner");
  // Chosen from above to below with the pointer, over what stands in the lines.
  const box = (text) => page.locator(beside + ".ed p", { hasText: text }).boundingBox();
  const [p, q] = [await box("Before"), await box("End")];
  await page.mouse.move(p.x + 10, p.y + 12);
  await page.mouse.down();
  await page.mouse.move(p.x + 60, p.y + 30, { steps: 3 });
  await page.mouse.move(q.x + 3, q.y + 12, { steps: 6 });
  await page.mouse.move(q.x + 200, q.y + 12, { steps: 3 });
  await page.mouse.up();
  await page.keyboard.type("X");
  await has("X");
  assert.ok(!(await inFolder()).includes("due:"), await inFolder());
});

for (const [what, code, words] of [
  ["find that throws", `find() { throw new Error("no luck"); }, mount() {}`, "no luck"],
  ["find that promises", `find: async () => [], mount() {}`, "iterable"],
  ["find that gives something else", `find: () => [["a", 2]], mount() {}`, "pairs of numbers"],
  ["mount that throws", `find: (t) => [[0, t.length]], mount() { throw new Error("no luck"); }`, "no luck"],
  ["mount that writes", `find: (t) => [[0, t.length]], mount(el, { put }) { put("X"); }`, "nothing can be written from"],
])
  test(`an inline ${what} is taken out, and the text is as it was`, async () => {
    await own(`minna.add("inline", { id: "hello-x", ${code} });`);
    await show("Some words");
    await reported(words);
    await until(() => !document.querySelector(".ed .inline, .ed .covered"));
    assert.match(await inFolder(), /Some words$/);
    await write();
    await page.keyboard.type("!");
    await has("Some words!");
    errors = [];
  });

test("words chosen with the pointer to a drawing or from it: nothing below it goes with them", async () => {
  await own(`minna.add("drawing", { id: "hello-d", fits: (b) => b.name === "box", mount(el) { el.append(Object.assign(document.createElement("div"), { className: "hd", style: "height: 80px", textContent: "drawn words" })); } });`);
  await show("above words\n\n\`\`\`box\none\ntwo\n\`\`\`\n\nbelow words");
  const before = await inFolder();
  await write();
  const drawn = page.locator(beside + "aside.drawn .hd");
  const [p, d, q] = [await page.locator(beside + ".ed p", { hasText: "above" }).boundingBox(), await drawn.boundingBox(), await page.locator(beside + ".ed p", { hasText: "below" }).boundingBox()];
  assert.match(await page.locator(beside).ariaSnapshot(), /figure "Drawing: box"/);
  const { mouse } = page;
  for (const [name, x, y, x2, y2, kept] of [
    ["onto its top", p.x + 50, p.y + 12, d.x + 60, d.y + 8, "below words"],
    ["onto it", p.x + 50, p.y + 12, d.x + 60, d.y + 40, "below words"],
    ["onto its end", p.x + 50, p.y + 12, d.x + 200, d.y + 78, "below words"],
    ["up onto it", q.x + 50, q.y + 12, d.x + 60, d.y + 40, "above words"],
  ]) {
    await page.keyboard.press("Control+End");
    await until(() => document.querySelector("section.beside .ed pre")?.dataset.folded === ""); // undo may have put the caret in it
    await mouse.move(x, y);
    await mouse.down();
    await mouse.move((x + x2) / 2, (y + y2) / 2, { steps: 4 });
    await mouse.move(x2, y2, { steps: 4 });
    await mouse.up();
    await page.waitForTimeout(150);
    await page.keyboard.type("XY");
    await has("XY");
    assert.ok((await inFolder()).includes(kept), `${name}: ${(await inFolder()).slice(-60)}`);
    await page.keyboard.press("Control+z");
    await until((text) => minna.notes.text("The house/Boiler service") === text, before);
  }
  // From the drawing itself nothing is chosen, but what is dragged over after it may be.
  await mouse.move(d.x + 40, d.y + 40);
  await mouse.down();
  await mouse.move(q.x + 50, q.y + 12, { steps: 6 });
  await mouse.up();
  await page.waitForTimeout(150);
  await page.keyboard.type("XY");
  await page.waitForTimeout(900);
  const now = await inFolder();
  assert.ok(now.includes("above words\n\n```box\none\ntwo\n```\n\nbelo"), now);
});

test("a drawing that is chosen is tinted for as long as it is, and Delete takes it", async () => {
  await own(`minna.add("drawing", { id: "hello-d", fits: (b) => b.name === "box", mount(el) { el.append(Object.assign(document.createElement("div"), { style: "height: 80px; background: white", textContent: "drawn words" })); } });`);
  await show("Above it\n\n```box\na\nb\n```\n\nBelow it");
  await write();
  const tinted = () => page.locator(beside + ".drawn").evaluate((e) => getComputedStyle(e, "::after").content !== "none");
  assert.equal(await tinted(), false);
  await page.keyboard.press("Shift+Home");
  assert.equal(await tinted(), false, "only the words below");
  for (let i = 0; i < 6 && !(await page.evaluate(() => String(getSelection()).includes("Above"))); i++) await page.keyboard.press("Shift+ArrowUp");
  await until(() => document.querySelector("section.beside .drawn.taken"));
  assert.equal(await tinted(), true);
  await page.keyboard.press("ArrowRight");
  await until(() => !document.querySelector("section.beside .drawn.taken"));
  await page.keyboard.press("Control+a");
  await until(() => document.querySelector("section.beside .drawn.taken"));
  await page.keyboard.press("Delete");
  await until(() => !document.querySelector("section.beside .drawn"));
});

test("in a long note only what is in sight is marked, also after it was scrolled", async () => {
  await allow("adds-a");
  await show(Array.from({ length: 600 }, (_, i) => `The bar ${i}`).join("\n\n"));
  await until(() => CSS.highlights.get("adds-a")?.size);
  const lines = () => page.evaluate(() => [...CSS.highlights.get("adds-a")].map((r) => r.startContainer.textContent));
  const first = await lines();
  assert.ok(first.length < 150 && first.includes("The bar 0"), `${first.length}`);
  await page.evaluate(() => [...document.querySelectorAll("section.beside .ed p")].at(-1).scrollIntoView());
  await until(() => [...CSS.highlights.get("adds-a")].some((r) => r.startContainer.textContent === "The bar 599"));
  assert.ok((await lines()).length < 150);
});

test("the bar over chosen words stays with the hand in it when others change the paragraph", async () => {
  for (const [button, want] of [["Bold (Ctrl B)", "THEIRS alpha **beta**"], ["List (- and a space)", "- THEIRS alpha beta"]]) {
    await start();
    await show("alpha beta");
    await write();
    await page.keyboard.press("Control+Shift+ArrowLeft");
    const bar = page.locator(".tools").getByRole("button", { name: button });
    await bar.focus();
    await page.evaluate(async (id) => { const [{ head, text }] = await minna.core.read([id]); await minna.core.write(id, head, text.replace("alpha beta", "THEIRS alpha beta"), "outside"); }, boiler);
    await until(() => document.querySelector("section.beside .ed").textContent.includes("THEIRS"));
    await page.waitForTimeout(300);
    assert.equal(await bar.evaluate((b) => b === document.activeElement), true, button);
    await page.keyboard.press("Enter");
    await has(want);
  }
});

test("a sign that AltGr writes is no key of a plugin", async () => {
  await own(`for (const key of ["Ctrl Alt @", "Ctrl Alt q"]) minna.add("command", { id: "hello-" + key.at(-1).charCodeAt(), title: key, key, run() { (window.hit ??= []).push(key); } });`);
  await show("Mail");
  await write();
  const cdp = await context.newCDPSession(page);
  for (const [key, code] of [["@", "Digit2"], ["q", "KeyQ"]]) for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key, code, modifiers: 3 });
  assert.deepEqual(await page.evaluate(() => window.hit), ["Ctrl Alt q"]);
});

const DRAWN = "Before it.\n\n~~~adds-a  odd\t info\nA  one\n\n two\n~~~\n\n![[adds-b.board|Mine]]\n\n```adds-b\nB\n```\n\nThe end of it.";
test("blocks that plugins draw: the file is the same byte for byte, and the source shows where the caret is", async () => {
  await allow("adds-a", "adds-b");
  await show(DRAWN);
  const before = await inFolder();
  await page.locator(beside + ".drawn-adds-b").nth(1).waitFor();
  assert.equal(await page.locator(beside + ".drawn-adds-a p").textContent(), "code adds-a: A  one\n\n two");
  assert.equal(await page.locator(beside + ".drawn-adds-b p").first().textContent(), "embed adds-b.board: ![[adds-b.board|Mine]]");
  const heights = () => page.evaluate(() => [...document.querySelectorAll("section.beside .ed pre")].map((e) => !("folded" in e.dataset)));
  assert.deepEqual(await heights(), [false, false]);
  // Neither hides anything else.
  const over = await page.evaluate(() => {
    const box = (e) => e.getBoundingClientRect();
    const all = [...document.querySelectorAll("section.beside aside.drawn")].map(box);
    const p = [...document.querySelectorAll("section.beside .ed > p:not([data-folded])")].map(box).filter((r) => r.height);
    return all.some((a) => p.some((b) => a.top < b.bottom - 1 && b.top < a.bottom - 1));
  });
  assert.equal(over, false);
  await write();
  await page.locator(beside + ".drawn-adds-a").getByRole("button").click();
  assert.deepEqual((await told()).map((x) => x[1]), ["pressed"]);
  assert.deepEqual(await heights(), [false, false], "a button in a drawing is its own");
  await page.locator(beside + ".drawn-adds-a p").click();
  await until(() => !("folded" in document.querySelector("section.beside .ed pre").dataset));
  await page.keyboard.type("new ");
  await until(() => document.querySelector("section.beside .drawn-adds-a p").textContent.includes("new A  one"));
  assert.equal(await page.locator(beside + ".drawn-adds-a").count(), 1);
  await has(before.replace("A  one", "new A  one"));
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+End");
  await until(() => "folded" in document.querySelector("section.beside .ed pre").dataset);
  assert.equal(await page.evaluate(async (id) => { await new Promise((ok) => setTimeout(ok, 1500)); return (await minna.core.read([id]))[0].text; }, boiler), before);
  // The arrow keys go into a block that is folded, and out of it again.
  const seen = [];
  for (let i = 0; i < 9; i++) {
    await page.keyboard.press("ArrowUp");
    await page.waitForTimeout(60);
    seen.push(await page.evaluate(() => { const n = getSelection().focusNode; const e = n.nodeType === 1 ? n : n.parentElement; return e.closest("pre, .ed > *")?.textContent.slice(0, 6); }));
  }
  assert.ok(seen.includes("B") && seen.some((s) => s.startsWith("A  one")) && seen.includes("Before"), seen.join("|"));
  await deny("adds-a");
  await until(() => !document.querySelector(".drawn-adds-a") && !("folded" in document.querySelector("section.beside .ed pre").dataset));
  assert.equal(await page.locator(beside + ".drawn-adds-b").count(), 2);
  await deny("adds-b");
  await until(() => !document.querySelector("section.beside [data-folded], section.beside aside.drawn"));
  assert.equal(await inFolder(), before);
});

test("a plugin that throws takes neither the text, the words nor other plugins with it", async () => {
  await allow("trips", "adds-a");
  await reported('"trips-lost" is at "attic"');
  await reported('"trips" is at "attic"');
  await show("Calm words.\n\n```trips\nfine\n```\n\nA bar here.");
  await page.getByText("extra stands").waitFor();
  assert.ok((await inks("trips-mark")).length > 3);
  await page.locator(beside + ".trips").waitFor();
  await write();
  for (const [words, fault] of [
    [" mark", "fell at mark"],
    [" offer", "fell at offer"],
  ]) {
    await page.keyboard.type(words);
    await reported(fault);
  }
  await page.keyboard.type(" bar and all.");
  await has("A bar here. mark offer bar and all.");
  assert.deepEqual(await inks("trips-mark"), []);
  await until(() => CSS.highlights.get("adds-a").size > 1);
  await page.locator(beside + ".trips").click();
  await page.keyboard.type("update ");
  await reported("fell at update");
  await reported("fell at the end");
  await page.keyboard.type("fits ");
  await reported("fell at fits");
  await until(() => !document.querySelector("section.beside [data-folded]") && !("folded" in document.querySelector("section.beside .ed pre").dataset));
  await has("update fits fine");
  await page.locator(beside + "footer").getByRole("button", { name: "trips here" }).click();
  await reported("fell in a command");
  await page.evaluate(() => minna.run("open", "The house/Paint colours"));
  await reported("fell at Paint");
  await page.locator(beside + ".adds.adds-a").waitFor();
  await until(() => document.querySelector("section.beside .ed").textContent.length > 20);
  const text = await page.evaluate(() => window.report);
  for (const what of ['mark "trips-mark"', 'suggest "trips-suggest"', 'drawing "trips-mount"', 'drawing "trips-fits"', 'extra "trips-extra"']) assert.ok(text.includes(what), `${what} in ${text}`);
  assert.doesNotMatch(text, /Adds A[^\n]*(but|without)/);
  assert.ok(errors.length >= 8);
  errors = [];
});

test("suggestions that are late, never come, are wrong or fail when taken", async () => {
  for (const [words, fault] of [["late", "fell late"], ["odd", "must be the end"], ["run", "fell in run"]]) {
    await start();
    await allow("trips");
    await show("Calm.");
    await write();
    await page.keyboard.type(" never");
    await page.keyboard.type(` ${words}`);
    if (words === "run") {
      await page.getByRole("option", { name: "runs" }).waitFor();
      await page.keyboard.press("Tab");
    }
    await reported(fault);
    await page.keyboard.type(" on.");
    await has(`Calm. never ${words === "run" ? "ran" : words} on.`);
    assert.ok(errors.length);
    errors = [];
  }
});

test("on a phone the bar's additions are among the dots, and drawings have room", async () => {
  await start({ viewport: { width: 360, height: 740 } });
  await allow("adds-a", "adds-b");
  assert.equal(await page.locator(".bar .more").count(), 0);
  await page.getByRole("button", { name: "More for this page" }).click();
  const menu = page.getByRole("dialog", { name: "More for this page" });
  for (const words of ["A bar ", "B bar "]) await menu.getByText(words, { exact: true }).waitFor();
  await menu.getByRole("button", { name: "bar A" }).click();
  assert.deepEqual((await told()).map((x) => x[1]), ["bar"]);
  await show(DRAWN);
  await page.locator(beside + ".drawn-adds-b").first().waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

test("after a reload all of it is back, and in a safe start none of it", async () => {
  await allow("adds-a");
  await page.reload();
  await page.locator(".bar .adds.adds-a").waitFor();
  await page.goto(`${app.url}?safe`);
  await page.locator(".bar").waitFor();
  assert.equal(await page.locator(".adds").count(), 0);
});

test("what the guide adds to the text works as it is written there", async () => {
  const code = [...readFileSync("src-tauri/src/plugins-more.txt", "utf8").matchAll(/```js\r?\n([^]*?)```/g)].map((m) => m[1]).find((c) => c.includes("todo-late"));
  await page.route("**/plugins/hello/*/main.js", (route) => route.fulfill({ contentType: "text/javascript", body: `export function start(minna) {\n${code}\n}` }));
  await allow("hello");
  await show("Pay !late\n\n```bars\n40\n80\n```\n\nOn");
  assert.deepEqual(await inks("todo-late"), ["!late"]);
  assert.deepEqual(await page.locator(beside + "aside.drawn div[style]").evaluateAll((all) => all.map((e) => e.style.width)), ["40%", "80%"]);
  await write();
  await page.keyboard.type(" @t");
  await page.getByRole("option", { name: "Today" }).waitFor();
  await page.waitForTimeout(200); // it may have come for the "@" alone, and Enter just after a letter is a new line
  await page.keyboard.press("Enter");
  await has(`On ${new Date().toLocaleDateString("sv")}`);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Alt+t");
  await page.keyboard.type("Milk");
  await has("\n\n- [ ] Milk");
});

test("the flow example: a chart from an empty line, drawn again while it is written, and what is not understood is said", async () => {
  await allow("flow");
  await show("A plan:");
  await write();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Add a table, a picture or something else" }).click();
  await page.getByRole("button", { name: "Flow chart" }).click();
  await page.locator(beside + ".flow rect").nth(1).waitFor();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Then -> First: again");
  await until(() => document.querySelectorAll("section.beside .flow > path").length === 2);
  await page.keyboard.press("Enter");
  await page.keyboard.type("-> <b>no</b>");
  await page.getByText("Not understood: -> <b>no</b>").waitFor();
  await has("```flow\nFirst -> Then\nThen -> First: again\n-> <b>no</b>\n```");
});
