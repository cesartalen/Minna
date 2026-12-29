// What people use every day, as plugins in `examples`: a board, tasks and a table.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors;
async function start(options) {
  await context?.close();
  context = await app.context(options);
  page = await context.newPage();
  page.setDefaultTimeout(10_000);
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(app.url, { timeout: 30_000 });
  await page.waitForFunction(() => window.minna?.notes.all.length && document.querySelector("[data-leaf]"));
}
beforeEach(() => start());
afterEach(async () => {
  assert.deepEqual(errors, []);
  await context.close();
  context = undefined;
});
const allow = (id) => page.evaluate((id) => minna.allow(id, "1"), id);
const until = (what, arg) => page.waitForFunction(what, arg);
const run = (command, arg) => page.evaluate(([command, arg]) => minna.run(command, arg), [command, arg]);
/** The text as it is in the file. */
const file = (id) => page.evaluate(async (id) => (await minna.core.read([id]))[0]?.text, id);
const becomes = async (id, text) => {
  for (let i = 0; i < 40 && (await file(id)) !== text; i++) await page.waitForTimeout(100);
  assert.equal(await file(id), text);
};
/** A note, made as an agent does it. */
const make = async (folder, text) => {
  const id = await page.evaluate(async ([folder, text]) => (await minna.core.create(folder, text)).id, [folder, text]);
  await until((id) => minna.notes.get(id), id);
  return id;
};
const agent = (id, text) => page.evaluate(async ([id, text]) => minna.core.write(id, (await minna.core.read([id]))[0].head, text), [id, text]);
const shot = async (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });

// ------------------------------------------------------------------ board

const BOARD = `---
date: 2026-12-01
board: yes
odd:   [ kept ]
---
# Garden

Words above.

## To do

- [ ] Dig  the bed
  - deep
- Buy **seeds**
- [ ] Mend the fence

## Doing

## Done

- [x] Order [[The house/Boiler service|soil]]

Words below.
`;
const card = (name) => page.locator(".board-card", { hasText: name });
const lay = () => page.locator(".board-column").evaluateAll((all) => all.map((c) => [c.querySelector("h3").firstChild.data, ...[...c.querySelectorAll(".board-words")].map((w) => w.firstChild.data)]));
const laid = async (want) => {
  for (let i = 0; i < 40 && JSON.stringify(await lay()) !== JSON.stringify(want); i++) await page.waitForTimeout(100);
  assert.deepEqual(await lay(), want);
};
async function board() {
  await allow("board");
  const id = await make("The house", BOARD);
  await page.evaluate((note) => minna.go("form:board", { note }), id);
  await card("Dig").waitFor();
  return id;
}

test("board: cards are moved by keyboard and mouse, ticked and written, each as one step, and the rest of the note stays", async () => {
  const id = await board();
  await laid([["To do", "Dig  the bed", "Buy seeds", "Mend the fence"], ["Doing"], ["Done", "Order soil"]]);
  const steps = [BOARD];
  const now = async (text) => (await becomes(id, text), steps.push(text));
  const dig = "- [ ] Dig  the bed\n  - deep\n";
  const without = BOARD.replace(dig, "");
  // The keyboard.
  await card("Dig").focus();
  await page.keyboard.press("Alt+ArrowRight");
  await now(without.replace("## Doing\n", `## Doing\n${dig}`));
  await until(() => document.activeElement.textContent.includes("Dig"));
  assert.equal(await page.locator(".board-said").textContent(), "Moved to Doing, 1 of 1");
  await page.keyboard.press("Alt+ArrowLeft");
  await now(BOARD);
  await until(() => document.activeElement.textContent.includes("Dig"));
  await page.keyboard.press("Alt+ArrowDown");
  await now(without.replace("- Buy **seeds**\n", `- Buy **seeds**\n${dig}`));
  await until(() => document.activeElement.textContent.includes("Dig"));
  await page.keyboard.press("Space");
  await now(steps.at(-1).replace("[ ] Dig", "[x] Dig"));
  // The mouse.
  const from = await card("Mend").boundingBox();
  const to = await page.locator(".board-column", { hasText: "Done" }).boundingBox();
  await page.mouse.move(from.x + 60, from.y + 15);
  await page.mouse.down();
  await page.mouse.move(to.x + 60, to.y + 50, { steps: 8 });
  await page.locator(".board-place").waitFor();
  await shot("board-pull");
  await page.mouse.up();
  await now(steps.at(-1).replace("- [ ] Mend the fence\n", "").replace("- [x] Order", "- [ ] Mend the fence\n- [x] Order"));
  // Escape lets go.
  await page.mouse.move(from.x + 60, from.y - 40);
  await page.mouse.down();
  await page.mouse.move(to.x + 60, to.y + 50, { steps: 4 });
  await page.locator(".board-place").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".board-place, .board-ghost").count(), 0);
  await page.mouse.up();
  // Written in place, in a box, and a new one after another.
  await card("Buy").click();
  assert.equal(await page.locator(".board-field").inputValue(), "Buy **seeds**");
  await page.keyboard.type(" and");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("bulbs");
  await page.keyboard.press("Enter");
  await now(steps.at(-1).replace("- Buy **seeds**\n", "- Buy **seeds** and\n  bulbs\n"));
  await until(() => document.activeElement.textContent.includes("Buy"));
  await page.getByRole("button", { name: "Add a card in Doing" }).click();
  await page.keyboard.type("Rake");
  await page.keyboard.press("Enter");
  await now(steps.at(-1).replace("## Doing\n", "## Doing\n- [ ] Rake\n"));
  await page.locator(".board-field").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".board-field").waitFor({ state: "detached" });
  assert.equal(await file(id), steps.at(-1), "nothing is pulled when it was let go, and an empty card is none");
  await page.getByLabel("The name of a new column").fill("Later");
  await page.keyboard.press("Enter");
  await now(`${steps.at(-1)}\n## Later\n`);
  // Another column, for whoever cannot pull.
  await card("Rake").click();
  await page.getByLabel("In the column").selectOption("Later");
  await becomes(id, steps.at(-1).replace("- [ ] Rake\n", "") + "- [ ] Rake\n");
  steps.push(await file(id));
  for (const text of steps.reverse().slice(1)) {
    await run("undo");
    await becomes(id, text);
  }
});

test("board: a finger pulls a card after a moment's rest, and scrolls otherwise", async () => {
  await start({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
  const id = await board();
  const cdp = await context.newCDPSession(page);
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  const { x, y } = await card("Buy").boundingBox();
  await touch("touchStart", x + 60, y + 12);
  await page.waitForTimeout(500);
  await page.locator(".board-ghost").waitFor();
  const top = (await card("Dig").first().boundingBox()).y;
  for (let i = 1; i <= 5; i++) await touch("touchMove", x + 60, y + 12 + ((top - y) * i) / 5);
  await page.waitForTimeout(100);
  await shot("board-touch");
  await touch("touchEnd");
  const moved = BOARD.replace("- Buy **seeds**\n", "").replace("- [ ] Dig", "- Buy **seeds**\n- [ ] Dig");
  await becomes(id, moved);
  await touch("touchStart", x + 60, y + 12);
  for (let i = 1; i <= 5; i++) await touch("touchMove", x + 60 - i * 40, y + 12);
  await touch("touchEnd");
  await until(() => document.querySelector(".board-columns").scrollLeft > 50);
  assert.equal(await file(id), moved);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
});

test("board: an agent and a person change it at once, and no words are lost", async () => {
  const id = await board();
  await card("Buy").click();
  await page.keyboard.type(" soon");
  const theirs = BOARD.replace("Buy **seeds**", "Buy seeds online").replace("Words below.", "Words from the agent.");
  await agent(id, theirs);
  await page.waitForTimeout(300);
  assert.equal(await page.locator(".board-field").inputValue(), "Buy **seeds** soon", "the field is left alone");
  await page.keyboard.press("Enter");
  await becomes(id, theirs.replace("- [ ] Mend the fence\n", "- [ ] Mend the fence\n- [ ] Buy **seeds** soon\n"));
  // What is written when the plugin is turned off is kept too.
  await card("Order").click();
  await page.keyboard.type("!");
  const before = await file(id);
  await page.evaluate(() => minna.deny("board"));
  await becomes(id, before.replace("|soil]]", "|soil]]!"));
});

test("board: any note is shown as one, and new ones are found", async () => {
  await allow("board");
  await run("board-new");
  await laid([["To do"], ["Doing"], ["Done"]]);
  await page.getByRole("button", { name: "Other boards" }).click();

  await page.locator(".board-choose .row", { hasText: "A new board" }).waitFor();
  await run("open", "The house/Boiler service");
  await page.getByRole("button", { name: "Show as board" }).click();
  await page.locator(".board-head h2", { hasText: "Boiler service" }).waitFor();
  // On a page of its own making it lies beside other things, under the note's name.
  await page.evaluate(() => (minna.go("today"), minna.run("put", JSON.stringify({ form: "board", note: "The house/Boiler service" }))));
  await page.locator("[data-leaf] .board").waitFor();
});

test("board: how it looks", { skip: !process.env.SHOTS }, async () => {
  for (const [name, width, height] of [["desk", 1280, 800], ["phone", 390, 800]])
    for (const colorScheme of ["light", "dark"]) {
      await start({ viewport: { width, height }, colorScheme });
      await board();
      await shot(`board-${name}-${colorScheme}`);
      if (colorScheme === "dark") continue;
      await card("Dig").click();
      await shot(`board-${name}-write`);
    }
});

// ------------------------------------------------------------------ tasks

const day = (n) => new Date(Date.parse(new Date().toLocaleDateString("sv")) + n * 864e5).toISOString().slice(0, 10);
const HOME = `---\ndate: 2026-12-01\n---\n# Home\n\nWords.\n\n- [ ] Pay the rent ${day(0)}\n- [ ] Sweep the **stove** ${day(-3)}\n  - [ ] Buy a brush\n- [x] Paint ${day(-9)}\n\nMore words.\n`;
const box = (name) => page.locator(".tasks-row", { hasText: name }).getByRole("checkbox");
const rows = async (want) => {
  const now = () => page.locator(".tasks-row").evaluateAll((all) => all.map((r) => r.querySelector(".tasks-words").textContent));
  for (let i = 0; i < 40 && `${await now()}` !== `${want}`; i++) await page.waitForTimeout(100);
  assert.deepEqual(await now(), want);
};
async function tasks() {
  const home = await make("The house", HOME);
  const trip = await make("Travel", `# Trip\n\n- [ ] Book the train ${day(3)}\n- [ ] Pack ${day(40)}\n`);
  await allow("tasks");
  await page.evaluate(() => minna.go("form:tasks"));
  await box("Pay the rent").waitFor();
  return { home, trip };
}

test("tasks: from all notes, by day, folder and word, and a tick is one letter and one step", async () => {
  const { home } = await tasks();
  await rows(["Sweep the stove", "Pay the rent", "Book the train", "Pack", "Buy a brush"]);
  assert.deepEqual(await page.locator(".tasks-kinds button").allInnerTexts(), ["All 5", "Late 1", "Today 1", "Coming 2", "Without a day 1"]);
  await page.getByRole("button", { name: "Coming 2" }).click();
  await rows(["Book the train", "Pack"]);
  await page.getByRole("button", { name: "All 5" }).click();
  await page.getByLabel("In the folder").selectOption("The house");
  await rows(["Sweep the stove", "Pay the rent", "Buy a brush"]);
  await page.getByLabel("With the words").fill("home RENT");
  await rows(["Pay the rent"]);
  await page.getByLabel("With the words").fill("");
  // The keyboard: down, tick, and to the note.
  await box("Sweep").focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");
  const paid = HOME.replace("[ ] Pay", "[x] Pay");
  await becomes(home, paid);
  assert.equal(await box("Pay").getAttribute("aria-checked"), "true", "it stays in sight");
  assert.equal(await box("Pay").evaluate((e) => e === document.activeElement), true);
  await box("Buy a brush").click();
  await becomes(home, paid.replace("[ ] Buy", "[x] Buy"));
  await run("undo");
  await becomes(home, paid);
  await run("undo");
  await becomes(home, HOME);
  await until(() => [...document.querySelectorAll(".tasks-row [aria-checked=true]")].length === 0);
  await box("Pay").focus();
  await page.keyboard.press("Enter");
  await page.locator("section.beside .ed").waitFor();
  assert.equal(await page.locator("aside").getByRole("button", { name: /Tasks/ }).innerText(), "Tasks\n2");
  // An agent writes one.
  await agent(home, `${HOME}- [ ] New from the agent\n`);
  await box("New from the agent").waitFor();
});

test("tasks: ticked while somebody writes in the same note, both are kept", async () => {
  const { home } = await tasks();
  await run("open", home);
  const beside = page.locator("section.beside .ed");
  await beside.waitFor();
  await run("edit", home);
  await beside.locator("p", { hasText: "More words" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" And these");
  await page.evaluate(() => [...document.querySelectorAll(".tasks-row")].find((r) => r.textContent.includes("Pay")).querySelector("[role=checkbox]").click());
  await page.keyboard.type(" too.");
  await becomes(home, HOME.replace("[ ] Pay", "[x] Pay").replace("More words.", "More words. And these too."));
  assert.equal(await page.locator("section.beside [role=alert]").count(), 0);
  // An agent has changed the line in the same moment: it is not ticked, and that is said.
  const text = await file(home);
  await page.evaluate(async ([id, text]) => {
    const { head } = (await minna.core.read([id]))[0];
    void minna.core.write(id, head, text);
    [...document.querySelectorAll(".tasks-row")].find((r) => r.textContent.includes("Sweep")).querySelector("[role=checkbox]").click();
  }, [home, text.replace("Sweep", "Clean")]);
  await page.getByText("It was not ticked: somebody else has changed that line").waitFor();
  await box("Clean").waitFor();
  assert.equal(await file(home), text.replace("Sweep", "Clean"));
});

test("tasks: how it looks", { skip: !process.env.SHOTS }, async () => {
  for (const [name, width, height] of [["desk", 1280, 800], ["phone", 390, 800]])
    for (const colorScheme of ["light", "dark"]) {
      await start({ viewport: { width, height }, colorScheme });
      await tasks();
      await box("Pay").click();
      await page.waitForTimeout(200);
      await shot(`tasks-${name}-${colorScheme}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    }
});
