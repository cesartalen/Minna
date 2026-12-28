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
  assert.ok(await page.evaluate(() => document.activeElement.matches(".ed")));
  await page.keyboard.press("Escape");
  await page.evaluate(() => minna.run("adds-a-key"));
  await page.waitForTimeout(700);
  assert.equal((await inFolder()).split("(A)").length, 2);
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

const DRAWN = "Before it.\n\n~~~adds-a  odd\t info\nA  one\n\n two\n~~~\n\n![[adds-b.board|Mine]]\n\n```adds-b\nB\n```\n\nThe end of it.";
test("blocks that plugins draw: the file is the same byte for byte, and the source shows where the caret is", async () => {
  await allow("adds-a", "adds-b");
  await show(DRAWN);
  const before = await inFolder();
  await page.locator(beside + ".drawn-adds-b").nth(1).waitFor();
  assert.equal(await page.locator(beside + ".drawn-adds-a p").textContent(), "code adds-a: A  one\n\n two");
  assert.equal(await page.locator(beside + ".drawn-adds-b p").first().textContent(), "embed adds-b.board: ![[adds-b.board|Mine]]");
  const heights = () => page.evaluate(() => [...document.querySelectorAll("section.beside .ed pre")].map((e) => e.clientHeight > 0));
  assert.deepEqual(await heights(), [false, false]);
  // Neither hides anything else.
  const over = await page.evaluate(() => {
    const box = (e) => e.getBoundingClientRect();
    const all = [...document.querySelectorAll("section.beside aside.drawn")].map(box);
    const p = [...document.querySelectorAll("section.beside .ed > p")].map(box).filter((r) => r.height);
    return all.some((a) => p.some((b) => a.top < b.bottom - 1 && b.top < a.bottom - 1));
  });
  assert.equal(over, false);
  await write();
  await page.locator(beside + ".drawn-adds-a").getByRole("button").click();
  assert.deepEqual((await told()).map((x) => x[1]), ["pressed"]);
  assert.deepEqual(await heights(), [false, false], "a button in a drawing is its own");
  await page.locator(beside + ".drawn-adds-a p").click();
  await until(() => document.querySelector("section.beside .ed pre").clientHeight > 0);
  await page.keyboard.type("new ");
  await until(() => document.querySelector("section.beside .drawn-adds-a p").textContent.includes("new A  one"));
  assert.equal(await page.locator(beside + ".drawn-adds-a").count(), 1);
  await has(before.replace("A  one", "new A  one"));
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+End");
  await until(() => document.querySelector("section.beside .ed pre").clientHeight === 0);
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
  await until(() => !document.querySelector(".drawn-adds-a") && document.querySelector("section.beside .ed pre").clientHeight > 0);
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
  await until(() => !document.querySelector("section.beside [data-folded]") && document.querySelector("section.beside .ed pre").clientHeight > 0);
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
  const code = [...readFileSync("src-tauri/src/plugins.txt", "utf8").matchAll(/```js\r?\n([^]*?)```/g)].map((m) => m[1]).find((c) => c.includes("todo-late"));
  await page.route("**/plugins/hello/*/main.js", (route) => route.fulfill({ contentType: "text/javascript", body: `export function start(minna) {\n${code}\n}` }));
  await allow("hello");
  await show("Pay !late\n\n```bars\n40\n80\n```\n\nOn");
  assert.deepEqual(await inks("todo-late"), ["!late"]);
  assert.deepEqual(await page.locator(beside + "aside.drawn div[style]").evaluateAll((all) => all.map((e) => e.style.width)), ["40%", "80%"]);
  await write();
  await page.keyboard.type(" @t");
  await page.getByRole("option", { name: "Today" }).waitFor();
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
