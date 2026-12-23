// The frame around the pages, with real mouse, keyboard and touch.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors;
const stub = () => { while (String(minna.get("command", "open").run).includes("Opening ")) minna.drop(minna.get("command", "open")); };
async function start(options, query = "") {
  context = await app.context(options);
  page = await context.newPage();
  page.setDefaultTimeout(6000);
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

test("finding: why it matches, the page answers, nothing typed is lost", async () => {
  await start();
  await say("boiler");
  await page.locator("#found .row", { hasText: "Boiler service" }).first().waitFor();
  assert.ok((await page.locator("#found mark").allInnerTexts()).every((t) => /^boiler/i.test(t)));
  assert.ok((await page.locator("#found mark").count()) > 2);
  assert.ok((await page.locator("main [data-lit]").count()) > 1);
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

test("pages: a copy, a new name in the bar, and removed", async () => {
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
  await page.getByRole("slider", { name: "Colour" }).fill("100");
  assert.deepEqual(await page.evaluate(() => [minna.app.arrangement.look.size, minna.app.arrangement.look.hue, minna.app.steps.length]), [3, 100, 3]);
  await page.keyboard.press("Escape");
  assert.equal(await width(), before);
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
  await page.getByText("will be able to read all your notes, change them, and send them").waitFor();
  assert.equal(await page.locator(".clash").count(), 0);
  await button("Not now").click();
  await button("Turn on Another list").click();
  await button("I trust it, turn it on").click();
  await page.locator(".clash").first().waitFor();
  await page.getByRole("radiogroup", { name: "List" }).getByRole("radio", { name: "Minna" }).click();
  await page.locator(".clash").first().waitFor({ state: "detached" });
  await button("Turn off Another list").click();
  await page.getByRole("radiogroup", { name: "List" }).waitFor({ state: "detached" });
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
  await page.getByText("44 notes found.").waitFor();
  await button("Use this folder").click();
  await page.getByRole("navigation", { name: "Pages and parts" }).waitFor();
  assert.equal(await page.evaluate(() => minna.notes.all.length), 44);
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
