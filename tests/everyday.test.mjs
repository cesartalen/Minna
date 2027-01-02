// What people use every day, as plugins in `examples`: a board, tasks and a table.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors;
async function start({ clock, ...options } = {}) {
  await context?.close();
  context = await app.context(options);
  page = await context.newPage();
  if (clock) await page.clock.install({ time: new Date(clock) });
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
const agent = (id, text) => page.evaluate(async ([id, text]) => minna.core.write(id, (await minna.core.read([id]))[0]?.head ?? 0, text), [id, text]);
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
  // A press on something else keeps what is written, and is a press.
  await card("Order").click();
  await page.keyboard.type(" too");
  await card("Rake").getByRole("checkbox").click();
  steps.push(steps.at(-1).replace("|soil]]", "|soil]] too"));
  await now(steps.at(-1).replace("[ ] Rake", "[x] Rake"));
  await card("Order").click();
  await page.keyboard.type(" now");
  await card("Mend").click();
  await until(() => document.querySelector(".board-field")?.value === "Mend the fence");
  await now(steps.at(-1).replace("|soil]] too", "|soil]] too now"));
  await until(() => document.querySelectorAll(".board-field").length === 1);
  await page.keyboard.press("Escape");
  await page.getByLabel("The name of a new column").fill("Later");
  await page.keyboard.press("Enter");
  await now(`${steps.at(-1)}\n## Later\n`);
  // Another column, for whoever cannot pull.
  await card("Rake").click();
  await page.getByLabel("In the column").selectOption("Later");
  await becomes(id, steps.at(-1).replace("- [x] Rake\n", "") + "- [x] Rake\n");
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

test("board: columns with one name, quick presses, and a note that is removed", async () => {
  await allow("board");
  const twice = "---\ndate: 2026-12-01\n---\n# Weeks\n\n## Week 1\n\n### To do\n\n- one\n\n## Week 2\n\n### To do\n\n- [ ] two\n\n### Done\n";
  const id = await make("The house", twice);
  const other = await make("The house", "---\ndate: 2026-12-01\n---\n# Other\n\n- else\n");
  await page.evaluate((note) => minna.go("form:board", { note }), id);
  await page.locator(".board-column", { hasText: "two" }).locator(".board-add").click();
  await page.keyboard.type("three");
  await page.keyboard.press("Enter");
  let now = twice.replace("- [ ] two\n", "- [ ] two\n- [ ] three\n");
  await becomes(id, now);
  await page.keyboard.press("Escape");
  await page.locator(".board-field").waitFor({ state: "detached" });
  await card("two").getByRole("checkbox").dblclick();
  await page.waitForTimeout(500);
  assert.equal(await file(id), now, "twice is as before");
  await card("two").focus();
  await page.evaluate(() => { const it = document.activeElement; for (let i = 0; i < 2; i++) it.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true, cancelable: true })); });
  now = now.replace("- [ ] two\n", "").replace("- one\n", "- [ ] two\n- one\n");
  await becomes(id, now);
  assert.equal(await page.getByText("was not changed").count(), 0);
  // An agent changes a card while it is emptied here: theirs stays.
  await card("three").click();
  await page.locator(".board-field").fill("");
  await agent(id, (now = now.replace("three", "3")));
  await page.locator(".board-field").press("Enter");
  await card("3").waitFor();
  assert.equal(await file(id), now);
  // It is removed while somebody writes.
  await card("3").click();
  await page.locator(".board-field").fill("My words");
  await page.evaluate(async (id) => { const [now] = await minna.core.read([id]); await minna.core.remove(id, now.head); }, id);
  await until((id) => !minna.notes.get(id), id);
  await page.locator(".board-field").press("Enter");
  await until(() => minna.notes.all.some((n) => n.title === "Words for a board" && n.start.includes("My words")));
  await page.getByRole("button", { name: "New board" }).waitFor();
  await page.evaluate((note) => minna.go("form:board", { note }), other);
  await card("else").waitFor();
});

/** As on a busy computer: what is asked for later comes after the presses and the letters, and the core takes its time. */
const busy = (timers, core) => page.evaluate(([timers, core]) => {
  const later = window.setTimeout.bind(window);
  if (timers) window.setTimeout = (run, ms = 0, ...more) => later(run, Math.max(ms, timers), ...more);
  for (const name of core ? ["read", "write"] : []) {
    const was = minna.core[name];
    minna.core[name] = async (...all) => { await new Promise((ok) => later(ok, core)); return was(...all); };
  }
}, [timers, core]);
const press = async (it, during) => {
  // Where it is when it has come to rest: a note that opens beside it makes it move.
  const rests = () => it.evaluate(async (el) => { for (let was = "", now, still = 0; ; was = now) { await new Promise(requestAnimationFrame); if (!el.isConnected) return null; const { x, y, width, height } = el.getBoundingClientRect(); now = [x, y, width].join(); still = now === was ? still + 1 : 0; if (still === 10) return { x, y, width, height }; } });
  // And still there when the mouse is: it may be drawn anew or moved meanwhile.
  for (let there; !there; ) {
    const at = await rests();
    if (!at) continue;
    const [x, y] = [at.x + at.width / 2, at.y + Math.min(at.height / 2, 12)];
    await page.mouse.move(x, y);
    there = await it.evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x, y)), [x, y]);
  }
  await page.mouse.down();
  await during?.();
  await page.mouse.up();
};

test("board: on a busy computer no letter and no press is lost", async () => {
  let id = await board();
  await busy(150, 0);
  // Drawn anew in the first press, which is asked for late: in the midst of the second one.
  await press(card("Order"), () => agent(id, BOARD.replace("Words above", "Theirs")));
  await page.keyboard.type(" too");
  await press(card("Mend").getByRole("checkbox"), () => page.waitForTimeout(400));
  let now = BOARD.replace("Words above", "Theirs").replace("|soil]]", "|soil]] too").replace("[ ] Mend", "[x] Mend");
  await becomes(id, now);
  // Every change takes half a second, and nobody waits for it.
  await start();
  id = await board();
  await busy(50, 250);
  await page.getByRole("button", { name: "Add a card in Doing" }).click();
  await page.keyboard.type("Rake\nShovel\nSpade");
  await press(card("Order"));
  await page.keyboard.type(" too");
  await press(card("Buy"));
  await page.keyboard.type(" and bulbs");
  await press(card("Order")); // the one that is on its way to the note
  await page.keyboard.type("!");
  await press(card("Dig").getByRole("checkbox"));
  now = BOARD.replace("## Doing\n", "## Doing\n- [ ] Rake\n- [ ] Shovel\n- [ ] Spade\n").replace("|soil]]", "|soil]] too!").replace("**seeds**", "**seeds** and bulbs").replace("[ ] Dig", "[x] Dig");
  for (let i = 0; i < 100 && (await file(id)) !== now; i++) await page.waitForTimeout(100);
  assert.equal(await file(id), now);
  await laid([["To do", "Dig  the bed", "Buy seeds and bulbs", "Mend the fence"], ["Doing", "Rake", "Shovel", "Spade"], ["Done", "Order soil too!"]]);
});

test("calendar, tasks and agenda: what changes in the midst of a press takes no press away", async () => {
  const day0 = day(0), day1 = day(-1);
  for (const [name, one, two] of [
    ["calendar", ".calendar-list .row:has-text('Alpha')", `.calendar-day[data-day="${day1}"]`],
    ["tasks", ".tasks-row:has-text('Alpha task') .tasks-box", ".tasks-row:has-text('Beta task') .tasks-box"],
    ["agenda", ".agenda-note:has-text('Alpha')", `.agenda-day[data-day="${day0}"] .agenda-date`],
  ]) {
    await start();
    const id = await make("The house", `---\ndate: ${day0}\n---\n# Alpha\n\n- [ ] Alpha task\n- [ ] Beta task\n`);
    await allow(name);
    await page.evaluate((name) => minna.go(`form:${name}`), name);
    await page.locator(one).waitFor();
    await busy(150, 0);
    let n = 0;
    const comes = async () => {
      const title = `New ${++n}`;
      await page.evaluate(([day, title]) => minna.core.create("The house", `---\ndate: ${day}\n---\n# ${title}\n\n- [ ] ${title}\n`), [day0, title]);
      await until((title) => minna.notes.all.some((note) => note.title === title), title);
      await page.waitForTimeout(300);
    };
    await page.evaluate(() => { window.pressed = []; addEventListener("click", (e) => window.pressed.push(e.target.closest("button")?.className ?? e.target.className), true); });
    await press(page.locator(one), comes);
    if (name === "tasks") {
      await press(page.locator(two), comes); // drawing was put off in the one before
      for (let i = 0; i < 50 && !/x\] Alpha[^]*x\] Beta/.test(await file(id)); i++) await page.waitForTimeout(100);
      assert.match(await file(id), /x\] Alpha[^]*x\] Beta/);
    } else {
      await page.locator("section.beside h1, section.beside .ed", { hasText: "Alpha" }).first().waitFor();
      await press(page.locator(two), comes);
      assert.match((await page.evaluate(() => window.pressed)).at(-1), name === "calendar" ? /calendar-day/ : /agenda-date/);
    }
    await until(([name, title]) => document.querySelector(`.${name}`).textContent.includes(title), [name, name === "calendar" ? "3" : "New 2"]); // drawn afterwards
  }
});

test("table and templates: on a busy computer no letter is lost", async () => {
  const { dune } = await table();
  const before = await file(dune);
  await busy(50, 250);
  await press(cell("Dune", "author"));
  await page.keyboard.type("Frank");
  await press(cell("Ulysses", "author"));
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await press(cell("Dune", "title"));
  await becomes(dune, before.replace(/^author:.*$/m, "author: Frank"));
  await until(() => minna.notes.all.some((n) => n.title === "Ulysses" && n.meta.author === "Joyce!"));
  await start();
  await allow("templates");
  await make("Templates", "---\ntemplate: Letter\n---\nDear {{ask: Who?}}\n");
  await busy(50, 250);
  await page.keyboard.press("Control+Shift+t");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Ada");
  await typed("Who?").waitFor();
  assert.equal(await typed("Who?").inputValue(), "Ada");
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

// ------------------------------------------------------------------ table

const VIEWS = ".minna/data/table/views.json";
const BOOK = (title, more) => `---\ndate: 2026-12-01\n${more}---\n# ${title}\n\nrating: 1\n`;
const cells = () => page.locator(".table tbody tr:has(td)").evaluateAll((all) => all.map((r) => [...r.cells].map((c) => c.textContent)));
async function shows(want) {
  for (let i = 0; i < 40 && JSON.stringify(await cells()) !== JSON.stringify(want); i++) await page.waitForTimeout(100);
  assert.deepEqual(await cells(), want);
}
const cell = (title, column) => page.locator(".table tr", { has: page.getByRole("button", { name: title, exact: true }) }).locator(`td[data-column="${column}"]`);
async function table(view = { name: "Books", folder: "Books", columns: ["title", "author", "rating", "tags"], sort: "-rating" }) {
  const ids = {
    emma: await make("Books", BOOK("Emma", "author: Austen\nrating: 9\ntags: [love, old]\n")),
    dune: await make("Books", BOOK("Dune", "author: Herbert\nRating:  10\n")),
    ulysses: await make("Books", BOOK("Ulysses", "author: Joyce\n")),
  };
  await agent(VIEWS, JSON.stringify({ mine: 1, views: [view] }));
  await allow("table");
  await page.evaluate(() => minna.go("form:table"));
  await page.locator(".table td").first().waitFor();
  return ids;
}
const views = async () => JSON.parse(await file(VIEWS)).views;

test("table: a value is changed in its own line, by keyboard, and is one step", async () => {
  const { emma, dune, ulysses } = await table();
  await shows([["Dune", "Herbert", "10", ""], ["Emma", "Austen", "9", "love, old"], ["Ulysses", "Joyce", "", ""]]);
  const [e, d, u] = [await file(emma), await file(dune), await file(ulysses)];
  await page.locator(".table td").first().focus();
  for (const key of ["ArrowDown", "ArrowRight", "ArrowRight", "Enter"]) await page.keyboard.press(key);
  const field = page.locator(".table-field");
  assert.equal(await field.getAttribute("aria-label"), "rating of Emma");
  await field.fill("11");
  await page.keyboard.press("Enter");
  await becomes(emma, e.replace("rating: 9", "rating: 11"));
  await shows([["Emma", "Austen", "11", "love, old"], ["Dune", "Herbert", "10", ""], ["Ulysses", "Joyce", "", ""]]);
  await until(() => document.activeElement?.dataset.column === "rating" && document.activeElement.textContent === "11");
  await run("undo");
  await becomes(emma, e);
  // One that is missing, one with a name in large letters, and several in one.
  await cell("Ulysses", "tags").click();
  await field.fill('long, "a, b"');
  await page.keyboard.press("Enter");
  await becomes(ulysses, u.replace("author: Joyce\n", 'author: Joyce\ntags: [long, "a, b"]\n'));
  await cell("Dune", "rating").click();
  await field.fill("8");
  await cell("Emma", "title").focus(); // leaving it keeps it
  await becomes(dune, d.replace("Rating:  10", "Rating:  8"));
  // Names with a comma keep their quotes, on one line and below each other.
  await cell("Ulysses", "tags").click();
  assert.equal(await field.inputValue(), 'long, "a, b"');
  await field.press("End");
  await page.keyboard.type(", new");
  await page.keyboard.press("Enter");
  await becomes(ulysses, u.replace("author: Joyce\n", 'author: Joyce\ntags: [long, "a, b", new]\n'));
  // Also by a press on something else, which is pressed.
  await cell("Dune", "rating").click();
  await field.fill("7");
  await page.getByRole("button", { name: "Change the view" }).click();
  await page.getByLabel("Another column").waitFor();
  await becomes(dune, d.replace("Rating:  10", "Rating:  7"));
  await page.getByRole("button", { name: "Change the view" }).click();
  // Escape keeps what was, and what somebody else has written there is not lost.
  await cell("Emma", "author").click();
  await field.fill("Nobody");
  await page.keyboard.press("Escape");
  assert.equal(await file(emma), e);
  await cell("Emma", "author").click();
  await field.fill("Me");
  await agent(emma, e.replace("Austen", "Jane Austen"));
  await page.keyboard.press("Enter");
  await page.getByText("author was not changed to “Me”: somebody else has set it to “Jane Austen”").waitFor();
  assert.equal(await file(emma), e.replace("Austen", "Jane Austen"));
});

test("table: views are chosen on the page and kept in a file that others write too", async () => {
  const { dune } = await table();
  await page.locator('.table [data-sort="author"]').click();
  await shows([["Emma", "Austen", "9", "love, old"], ["Dune", "Herbert", "10", ""], ["Ulysses", "Joyce", "", ""]]);
  assert.equal((await views())[0].sort, "author");
  assert.equal(JSON.parse(await file(VIEWS)).mine, 1, "what is not known here stays");
  await page.getByRole("button", { name: "Change the view" }).click();
  await page.getByLabel("Column to look at").fill("rating");
  await page.getByLabel("Condition").selectOption(">");
  // A note that changes meanwhile takes nothing of it away.
  await agent(dune, (await file(dune)).replace("author: Herbert", "author: Frank Herbert"));
  await shows([["Emma", "Austen", "9", "love, old"], ["Dune", "Frank Herbert", "10", ""], ["Ulysses", "Joyce", "", ""]]);
  await agent(dune, (await file(dune)).replace("author: Frank Herbert", "author: Herbert"));
  await shows([["Emma", "Austen", "9", "love, old"], ["Dune", "Herbert", "10", ""], ["Ulysses", "Joyce", "", ""]]);
  await page.getByLabel("Value", { exact: true }).fill("9");
  await page.keyboard.press("Enter");
  await shows([["Dune", "Herbert", "10", ""]]);
  assert.deepEqual((await views())[0].filter, ["rating > 9"]);
  await page.getByRole("button", { name: "Take away rating > 9" }).click();
  await page.getByLabel("Another column").fill("words");
  await page.keyboard.press("Enter");
  await until(() => document.querySelectorAll(".table thead th").length === 5);
  await page.getByRole("button", { name: "Move words earlier" }).click();
  await until(() => document.querySelectorAll(".table thead th")[3].textContent === "words");
  await page.getByLabel("Group by").fill("author");
  await page.keyboard.press("Enter");
  await until(() => document.querySelectorAll(".table-group").length === 3);
  await page.getByLabel("About the words").fill("Emma");
  await page.keyboard.press("Enter");
  await until(() => document.querySelectorAll(".table tbody td[data-column=title]").length === 1);
  await run("undo");
  await until(() => document.querySelectorAll(".table tbody td[data-column=title]").length === 3);
  // An agent adds a view, and then writes nonsense.
  await agent(VIEWS, JSON.stringify({ views: [...(await views()), { name: "By rating", folder: "Books", columns: ["title", "rating"], filter: ["rating is not empty"], sort: "rating" }] }));
  await page.getByLabel("View", { exact: true }).selectOption("By rating");
  await shows([["Emma", "9"], ["Dune", "10"]]);
  // Two with one name, one of them with more columns than anybody looks at, and a cell without a value beside one list and one text.
  await agent(VIEWS, JSON.stringify({ views: [{ name: "Same", folder: "Books", columns: ["title", "tags"], sort: "title" }, { name: "Same", columns: ["title", ...Array.from({ length: 3000 }, (_, i) => `c${i}`)] }] }));
  await page.getByLabel("View", { exact: true }).selectOption("Same (2)");
  await page.getByText("The view has 3,001 columns, and the first 60 are shown.").waitFor();
  await page.getByLabel("View", { exact: true }).selectOption("Same");
  await until(() => document.querySelectorAll(".table thead th").length === 2);
  await agent(dune, (await file(dune)).replace("author", "tags: heavy\nauthor"));
  await shows([["Dune", "heavy"], ["Emma", "love, old"], ["Ulysses", ""]]);
  await cell("Ulysses", "tags").click();
  await page.locator(".table-field").fill("5");
  await page.keyboard.press("Enter");
  await until(() => minna.notes.all.some((n) => n.title === "Ulysses" && n.meta.tags === "5"));
  await agent(VIEWS, "{ nonsense");
  await page.getByText("views.json cannot be read").waitFor();
  await page.locator('.table [data-sort="title"]').click();
  await page.getByText("The view was not changed").waitFor();
  assert.equal(await file(VIEWS), "{ nonsense");
});

test("table: what is half written stays when somebody else changes the views", async () => {
  await table();
  await page.getByRole("button", { name: "Change the view" }).click();
  const [column, condition, value] = [page.getByLabel("Column to look at"), page.getByLabel("Condition"), page.getByLabel("Value", { exact: true })];
  await page.getByLabel("Group by").fill("aut");
  await column.fill("rating");
  await condition.selectOption(">");
  await value.fill("95");
  await page.keyboard.press("ArrowLeft");
  const [first] = await views();
  await agent(VIEWS, JSON.stringify({ views: [{ ...first, filter: ["words > 0"] }] }));
  await page.getByRole("button", { name: "Take away words > 0" }).waitFor();
  assert.deepEqual([await column.inputValue(), await condition.inputValue(), await value.inputValue()], ["rating", ">", "95"]);
  await page.keyboard.press("Delete");
  assert.equal(await value.inputValue(), "9", "the caret is where it was");
  await page.keyboard.press("Enter");
  await until(() => document.querySelectorAll(".table tbody td[data-column=title]").length === 1);
  assert.deepEqual((await views())[0].filter, ["words > 0", "rating > 9"]);
  assert.equal(await column.inputValue(), "", "and now it is written");
});

test("table: how it looks", { skip: !process.env.SHOTS }, async () => {
  for (const [name, width, height] of [["desk", 1280, 800], ["phone", 390, 800]])
    for (const colorScheme of ["light", "dark"]) {
      await start({ viewport: { width, height }, colorScheme });
      await table({ name: "Books", columns: ["title", "author", "rating", "folder", "tags", "date"], group: "folder", sort: "-rating", filter: ["words > 1"] });
      await shot(`table-${name}-${colorScheme}`);
      await cell("Emma", "author").click();
      await page.getByRole("button", { name: "Change the view" }).click();
      await page.waitForTimeout(200);
      await shot(`table-${name}-${colorScheme}-how`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    }
});

// ------------------------------------------------------------------ templates

const MEETING = "---\ntemplate: Meeting\nfolder: Work/Meetings\nwith: {{ask: Who?}}\n---\n# {{title}}\n\nMet {{ask: Who?}} on {{date}}. It was {{choose: How was it? | Good | Bad}}.\n\n- one\n";
const typed = (name) => page.locator(".templates").getByLabel(name);

test("templates: a new note by the keyboard alone, and an answer is only text", async () => {
  await allow("templates");
  await make("Templates", MEETING);
  await make("Templates", "---\ntemplate: Letter\n---\nDear\n");
  await page.keyboard.press("Control+Shift+t");
  await page.getByRole("option", { name: "Letter" }).waitFor();
  assert.equal(await page.getByRole("option").count(), 2);
  await page.keyboard.type("mee");
  await until(() => document.querySelectorAll(".templates [role=option]").length === 1);
  await page.keyboard.press("Enter");
  await typed("Title of the new note").waitFor();
  await page.keyboard.type("Plans");
  await page.keyboard.press("Tab");
  await page.keyboard.type("{{title}}: <img src=x onerror=window.bad=1>");
  await typed("How was it?").selectOption("Bad");
  await typed("Who?").focus();
  await page.keyboard.press("Enter");
  await until(() => minna.notes.get("Work/Meetings/Plans"));
  assert.equal(await file("Work/Meetings/Plans"), `---\ndate: ${day(0)}\nwith: "{{title}}: <img src=x onerror=window.bad=1>"\n---\n# Plans\n\nMet {{title}}: <img src=x onerror=window.bad=1> on ${day(0)}. It was Bad.\n\n- one\n`);
  await until(() => document.activeElement?.closest(".ed[contenteditable=true]"));
  assert.equal(await page.evaluate(() => window.bad), undefined);
  await page.keyboard.press("Escape");
  await run("undo");
  await until(() => !minna.notes.get("Work/Meetings/Plans"));
});

test("templates: put where the caret is, as one step", async () => {
  await allow("templates");
  await make("Templates", MEETING);
  const id = await make("The house", "---\ndate: 2026-12-01\n---\n# Mine\n\nBefore.\n\nAfter.\n");
  await run("edit", id);
  const text = page.locator("section.beside .ed");
  await text.locator("p", { hasText: "Before" }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+Shift+t");
  await page.keyboard.press("Enter");
  await typed("Who?").fill("Ada");
  await page.getByRole("button", { name: "Put it where the caret is" }).click();
  const put = `---\ndate: 2026-12-01\n---\n# Mine\n\nBefore.\n\nMet Ada on ${day(0)}. It was Good.\n\n- one\n\nAfter.\n`;
  await becomes(id, put);
  assert.equal(await page.locator(".templates").count(), 0);
  await until(() => document.activeElement?.closest(".ed[contenteditable=true]"));
  await page.keyboard.press("Control+z");
  await becomes(id, "---\ndate: 2026-12-01\n---\n# Mine\n\nBefore.\n\nAfter.\n");
});

test("templates: how it looks", { skip: !process.env.SHOTS }, async () => {
  for (const [name, width, height] of [["desk", 1280, 800], ["phone", 390, 800]])
    for (const colorScheme of ["light", "dark"]) {
      await start({ viewport: { width, height }, colorScheme });
      await allow("templates");
      await make("Templates", MEETING);
      await make("Templates", "---\ntemplate: Letter\n---\nDear\n");
      await run("templates");
      await page.getByRole("option").first().waitFor();
      await shot(`templates-${name}-${colorScheme}`);
      await page.getByRole("option", { name: "Meeting" }).click();
      await typed("Who?").waitFor();
      await shot(`templates-${name}-${colorScheme}-ask`);
    }
});

// ------------------------------------------------------------------ calendar, beside what examples.test.mjs looks at

const weekNumbers = () => page.locator(".calendar-week").allInnerTexts();

test("calendar: today's note is a key away, made once, from a template that asks", async () => {
  await start({ viewport: { width: 1280, height: 800 }, locale: "sv-SE" });
  await allow("templates");
  await allow("calendar");
  await page.keyboard.press("Control+Shift+d");
  await page.keyboard.press("Control+Shift+d");
  const id = `Diary/${day(0)}`;
  await until((id) => minna.notes.get(id), id);
  await until(() => document.activeElement?.closest(".ed[contenteditable=true]"));
  assert.equal(await file(id), `---\ntitle: ${day(0)}\n---\n`);
  assert.equal(await page.evaluate((day) => minna.notes.all.filter((n) => n.date === day && n.kind === "day").length, day(0)), 1);
  await page.keyboard.press("Escape");
  await run("undo");
  await until((id) => !minna.notes.get(id), id);
  // With a template, and first changing one's mind.
  const template = await make("Templates", "---\ntemplate: Day\nmood: {{choose: Mood? | Good | Bad}}\n---\n# {{title}}\n\n{{ask: Weather?}} in week {{week}}\n");
  await agent(".minna/data/calendar/settings.json", JSON.stringify({ day: template, week: template }));
  await page.waitForTimeout(300);
  await page.keyboard.press("Control+Shift+d");
  await typed("Weather?").waitFor();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  assert.equal(await file(id), undefined);
  await page.keyboard.press("Control+Shift+d");
  await typed("Weather?").fill("Snow");
  await page.keyboard.press("Enter");
  await becomes(id, `---\ntitle: ${day(0)}\nmood: Good\n---\n# ${day(0)}\n\nSnow in week ${await page.evaluate(async () => { const at = new Date(); at.setDate(at.getDate() + 3 - ((at.getDay() + 6) % 7)); return Math.ceil(((at - new Date(at.getFullYear(), 0, 1)) / 864e5 + 1) / 7); })}\n`);
  // The week, from the calendar.
  await page.evaluate(() => { minna.remember("calendar/day", "2026-10-06"); minna.go("form:calendar"); });
  await page.getByRole("button", { name: "Write about week 41" }).click();
  await typed("Weather?").fill("Rain");
  await page.keyboard.press("Enter");
  await becomes("Diary/2026-W41", "---\ntitle: 2026-W41\ndate: 2026-10-05\nmood: Good\n---\n# 2026-W41\n\nRain in week 41\n");
  await page.getByRole("button", { name: "Open week 41" }).waitFor();
});

test("calendar: a template with lines in it, one that does not answer, and never two notes for one day or week", async () => {
  await start({ viewport: { width: 1280, height: 800 }, locale: "sv-SE" });
  await allow("templates");
  await allow("calendar");
  const id = `Diary/${day(0)}`;
  const set = async (more) => { await agent(".minna/data/calendar/settings.json", JSON.stringify(more)); await page.waitForTimeout(300); };
  const ofDay = () => page.evaluate((day) => minna.notes.all.filter((n) => n.id.includes(day)).map((n) => n.id), day(0));
  const press = () => page.keyboard.press("Control+Shift+d");
  const shown = (words) => page.locator("section.beside .ed", { hasText: words }).waitFor();
  const away = async (id) => { await page.keyboard.press("Escape"); await page.evaluate(async (id) => { const [now] = await minna.core.read([id]); await minna.core.remove(id, now.head); }, id); await until((id) => !minna.notes.get(id), id); };
  // Lines "---" in the text are no properties.
  await set({ day: await make("Templates", "Slept {{ask: How?}}\n\n---\n\nDone\n\n---\n\nEnd\n") });
  await press();
  await typed("How?").fill("well");
  await page.keyboard.press("Enter");
  await becomes(id, `---\ntitle: ${day(0)}\n---\nSlept well\n\n---\n\nDone\n\n---\n\nEnd\n`);
  await until(() => document.activeElement?.closest(".ed[contenteditable=true]"));
  await away(id);
  // The file comes while the question is open. It is opened, and the answer is not lost.
  await press();
  await typed("How?").fill("badly");
  await make("Diary", `---\ntitle: ${day(0)}\ndate: 2026-01-05\n---\nTheirs\n`);
  await page.keyboard.press("Enter");
  await shown("Theirs");
  assert.deepEqual(await ofDay(), [id]);
  await page.getByRole("button", { name: "Add the template to it" }).click();
  await becomes(id, `---\ntitle: ${day(0)}\ndate: 2026-01-05\n---\nTheirs\n\nSlept badly\n\n---\n\nDone\n\n---\n\nEnd\n`);
  // Its date is another, and it is that day's all the same, also in the calendar.
  await press();
  await page.waitForTimeout(400);
  assert.deepEqual(await ofDay(), [id]);
  await page.evaluate((day) => { minna.remember("calendar/day", day); minna.go("form:calendar"); }, day(0));
  await page.locator(".calendar-day.calendar-written[aria-pressed=true]").waitFor();
  assert.equal(await page.getByRole("button", { name: "Write in the diary" }).count(), 0);
  await away(id);
  // It comes in the very moment that ours is made.
  await set({});
  await page.evaluate(({ day }) => {
    const { create } = minna.core;
    minna.core.create = (folder, text) => { minna.core.create = create; return create(folder, `---\ntitle: ${day}\n---\nFirst\n`).then(() => create(folder, text)); };
  }, { day: day(0) });
  await press();
  await shown("First");
  await until((day) => minna.notes.all.filter((n) => n.id.includes(day)).length === 1, day(0));
  assert.deepEqual(await ofDay(), [id]);
  await away(id);
  // Templates from another plugin, which gives what is no text, or nothing at all.
  await start({ viewport: { width: 1280, height: 800 }, locale: "sv-SE" });
  await allow("odd-templates");
  await allow("calendar");
  await set({ day: await make("Templates", "Any\n") });
  await page.evaluate(() => void (window.given = () => 5));
  await press();
  await page.getByText("The template was not used: what it gave is no text").waitFor();
  await becomes(id, `---\ntitle: ${day(0)}\n---\n`);
  await until(() => document.activeElement?.closest(".ed[contenteditable=true]"));
  await away(id);
  await page.evaluate(() => void (window.given = () => new Promise(() => {})));
  await press();
  await page.waitForTimeout(1700);
  await press();
  await page.getByRole("button", { name: "Make the note without it" }).click();
  await becomes(id, `---\ntitle: ${day(0)}\n---\n`);
  // Weeks as other programs name them.
  for (const [name, text] of [["2027-W10", "# Skiing"], ["2027-w12", "a"], ["2027-W14", "# Easter"]]) {
    const made = await make("Diary", `---\ntitle: ${name}\ndate: 2027-01-01\n---\n`);
    await agent(made, `---\ndate: 2027-01-01\n---\n${text}\n`);
  }
  await page.evaluate(() => { minna.remember("calendar/day", "2027-03-15"); minna.go("form:calendar"); });
  for (const week of [10, 12]) await page.getByRole("button", { name: `Open week ${week}` }).waitFor();
  await page.evaluate(() => minna.remember("calendar/day", "2027-04-07"));
  await page.evaluate(() => minna.go("today"));
  await page.evaluate(() => minna.go("form:calendar"));
  await page.getByRole("button", { name: "Open week 14" }).waitFor();
});

test("calendar: weeks as in the language, midnight, travelling, and events from another plugin", async () => {
  await start({ viewport: { width: 1280, height: 800 }, locale: "en-US" });
  await allow("calendar");
  await page.evaluate(() => { minna.remember("calendar/day", "2026-12-06"); minna.go("form:calendar"); });
  await page.locator(".calendar-week").first().waitFor();
  assert.deepEqual(await weekNumbers(), ["49", "50", "51", "52", "1"]);
  assert.equal(await page.locator(".calendar-name").nth(1).innerText(), "Sun");
  await start({ viewport: { width: 1280, height: 800 }, locale: "sv-SE", timezoneId: "Europe/Stockholm" });
  await allow("calendar");
  await page.evaluate(() => { minna.remember("calendar/day", "2026-12-06"); minna.go("form:calendar"); });
  await page.locator(".calendar-week").first().waitFor();
  assert.deepEqual(await weekNumbers(), ["49", "50", "51", "52", "53"]);
  assert.equal(await page.locator(".calendar-name").nth(1).innerText(), "Mon");
  assert.equal(await page.locator(".calendar-event").count(), 0);
  await allow("plans");
  await until(() => document.querySelectorAll(".calendar-event").length === 2);
  assert.deepEqual(await page.locator(".calendar-event").allInnerTexts(), ["09:30 Dentist <b>", "Holiday"]);
  // Midnight on the night that summer time begins, and then a flight to where it is still the day before.
  await start({ viewport: { width: 1280, height: 800 }, locale: "sv-SE", clock: "2026-03-28T22:59:30Z" });
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setTimezoneOverride", { timezoneId: "Europe/Stockholm" });
  await allow("calendar");
  await page.evaluate(() => minna.go("form:calendar"));
  const now = () => page.locator(".calendar-day[aria-current]").getAttribute("data-day");
  await page.locator(".calendar-day[aria-current]").waitFor();
  assert.equal(await now(), "2026-03-28");
  await page.clock.runFor(60_000);
  assert.equal(await now(), "2026-03-29");
  assert.equal(await page.locator(".calendar-day[aria-pressed=true]").getAttribute("data-day"), "2026-03-29", "the chosen day goes on too");
  await page.clock.fastForward(24 * 3600_000 - 3600_000 - 60_000);
  await page.clock.runFor(60_000);
  assert.equal(await now(), "2026-03-30", "a day of 23 hours");
  await cdp.send("Emulation.setTimezoneOverride", { timezoneId: "America/Los_Angeles" });
  await page.clock.runFor(30_000);
  assert.equal(await now(), "2026-03-29");
});

test("calendar: how it looks", { skip: !process.env.SHOTS }, async () => {
  for (const [name, width, height] of [["desk", 1280, 800], ["phone", 390, 800]])
    for (const colorScheme of ["light", "dark"]) {
      await start({ viewport: { width, height }, colorScheme });
      await make("Diary", "---\ntitle: 2026-W49\ndate: 2026-11-30\n---\nA week\n");
      await allow("calendar");
      await allow("plans");
      await page.evaluate(() => { minna.remember("calendar/day", "2026-12-06"); minna.go("form:calendar"); });
      await page.locator(".calendar-event").first().waitFor();
      await shot(`calendar-${name}-${colorScheme}`);
    }
});
