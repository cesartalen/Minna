// A page that an agent suggests through `.minna/pages.md`, seen, kept, refused and changed with a real mouse and keyboard.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors;
async function start(options) {
  context = await app.context(options);
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(app.url, { timeout: 30_000 });
  await page.locator("main").waitFor();
}
afterEach(async () => {
  await context.close();
  assert.deepEqual(errors, []);
});
const PHONE = { viewport: { width: 360, height: 720 }, hasTouch: true, isMobile: true };
const SHOTS = process.env.SHOTS;
const shot = (name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });

const button = (name) => page.getByRole("button", { name, exact: true });
const until = (check, arg) => page.waitForFunction(check, arg);
/** As another program writes it. */
const suggest = (text) => page.evaluate(async (text) => {
  const [now] = await minna.core.read([".minna/pages"]);
  await minna.core.write(".minna/pages", now?.head ?? 0, text);
}, text);
/** Until Minna has answered, `window.pages` is the heading with that id. */
const told = (words) => until((words) => typeof window.pages === "string" && window.pages.includes(words), words);
const shape = () => page.evaluate(() => JSON.stringify(minna.app.arrangement));
const LISBON = `## Going to Lisbon
why: You leave on Friday, and these are what you have looked at most.
lay: one large
- [[People and places/A week in Lisbon]]
- part:italian as phrasebook
- form:night
- [[Nowhere at all]]
`;
const WALL = `## Desk
lay: wall
- part:diary at -5000 0 480 420
- part:house at -4500 0 420 420
- form:night at -5000 440 480 300
- part:italian
`;

test("it waits quietly in the column, is seen whole, and is kept or refused in one step", async () => {
  await start();
  const was = await shape();
  await suggest(LISBON);
  await button("Going to Lisbon").waitFor();
  assert.equal(await page.locator(".message").count(), 0, "it does not call for anybody");
  assert.equal(await shape(), was);
  await told('Going to Lisbon: is shown to the person, who has not answered.\nline 7: there is no note "Nowhere at all"');
  await button("Going to Lisbon").click();
  await page.getByText("You leave on Friday").waitFor();
  assert.equal(await page.locator("[data-leaf]").count(), 3);
  assert.equal(await shape(), was, "looking is no answer");
  await shot("offer-wide");
  await button("Keep it").click();
  await until(() => minna.app.arrangement.pages.at(-1).name === "Going to Lisbon");
  await page.getByText("An agent suggests this page.").waitFor({ state: "detached" });
  assert.equal(await page.locator("aside .offer").count(), 0);
  await told("Going to Lisbon: is kept");
  await page.keyboard.press("Control+z");
  await until((was) => JSON.stringify(minna.app.arrangement) === was, was);
  await page.getByText("An agent suggests this page.").waitFor();
  await button("No thanks").click();
  await until(() => minna.app.page === "today");
  await told("Going to Lisbon: is not wanted");
  assert.equal(await page.locator("aside .offer").count(), 0);
  // After a restart it is still answered.
  await page.evaluate(() => minna.keep());
  await page.reload();
  await page.locator("main").waitFor();
  await until(() => minna.notes.text(".minna/pages"));
  assert.equal(await page.locator("aside .offer").count(), 0);
  await page.keyboard.press("Control+z");
  await page.getByText("An agent suggests this page.").waitFor();
});

test("changing something on it is a yes, also its name, and undo gives it back as a suggestion", async () => {
  await start();
  const was = await shape();
  await suggest(LISBON);
  await button("Going to Lisbon").click();
  const name = page.getByRole("textbox", { name: "Name of this page" });
  await name.fill("Lisbon at last");
  await name.press("Enter");
  await until(() => minna.app.arrangement.pages.at(-1).name === "Lisbon at last");
  assert.equal(await page.getByText("An agent suggests this page.").count(), 0);
  await page.keyboard.press("Escape");
  await page.evaluate(() => minna.run("undo"));
  await until((was) => JSON.stringify(minna.app.arrangement) === was, was);
  // A sheet is pulled past its neighbour with the keys.
  await page.locator("[data-leaf] [data-drag]").first().focus();
  await page.keyboard.press("Alt+Shift+ArrowRight");
  await until(() => minna.app.arrangement.pages.at(-1).name === "Going to Lisbon");
  assert.equal(await page.evaluate(() => minna.app.steps.length), 1);
  // Whatever the agent writes now is another page.
  const kept = await page.evaluate(() => JSON.stringify(minna.app.arrangement.pages.at(-1)));
  await suggest(LISBON.replace("form:night", "form:index"));
  await page.locator("aside .offer").waitFor();
  await suggest("");
  await page.locator("aside .offer").waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => JSON.stringify(minna.app.arrangement.pages.at(-1))), kept);
});

test("a wall lies as it was written, and only looking at it keeps nothing", async () => {
  await start();
  const was = await shape();
  await suggest(WALL);
  await button("Desk").click();
  await until(() => document.querySelectorAll("[data-leaf]").length === 4);
  await page.waitForTimeout(500);
  assert.equal(await shape(), was);
  await shot("offer-wall");
  const at = await page.evaluate(() => Object.values(minna.openPage().data.free.at).map(({ x, y, w, h }) => [x, y, w, h]));
  assert.deepEqual(at.slice(0, 3), [[16, 16, 480, 420], [516, 16, 420, 420], [16, 456, 480, 300]]);
  // Pulled while the agent writes it anew: nothing but what was pulled is kept, on this page.
  const head = page.locator("[data-leaf] [data-drag]").first();
  const box = await head.boundingBox();
  await page.mouse.move(box.x + 60, box.y + 12);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + 80, { steps: 5 });
  await suggest("");
  await page.waitForTimeout(200);
  await page.mouse.move(box.x + 60, box.y + 120, { steps: 5 });
  await page.mouse.up();
  await until(() => minna.app.arrangement.pages.at(-1).name === "Desk");
  await page.evaluate(() => minna.run("undo"));
  await until((was) => JSON.stringify(minna.app.arrangement) === was, was);
});

test("what is suggested for a wall is in sight when it is opened, with some of what is around it", async () => {
  await start();
  await suggest(`## Trip\nlay: wall\n${["diary", "house", "italian", "news"].map((p, i) => `- part:${p} at ${(i % 2) * 520} ${i > 1 ? 440 : 0} 500 420`).join("\n")}\n`);
  await button("Trip").click();
  await button("Keep it").click();
  await until(() => minna.app.arrangement.pages.at(-1).name === "Trip");
  await suggest("## Two hotels\nwhy: You asked.\nadd to: Trip\n- frame Hotels at 1900 900 700 420\n- form:night at 1930 930 320 320\n- [Tejo](https://example.org/tejo) at 2270 930 300 320\n");
  await button("Two hotels").click();
  await page.getByText("An agent suggests this for Trip").waitFor();
  await page.waitForTimeout(600);
  await shot("offer-onto");
  const seen = () => page.evaluate(() => {
    const [w, all] = [document.querySelector(".stage").getBoundingClientRect(), [...document.querySelectorAll("[data-leaf]")]];
    const inside = (e) => { const r = e.getBoundingClientRect(); return r.x >= w.x && r.y >= w.y && r.right <= w.right && r.bottom <= w.bottom; };
    const some = (e) => { const r = e.getBoundingClientRect(); return r.x < w.right && r.y < w.bottom && r.right > w.x && r.bottom > w.y; };
    const fresh = all.filter((e) => e.dataset.leaf.startsWith("offer-") && !minna.app.arrangement.pages.at(-1).data.free.at[e.dataset.leaf]);
    return [fresh.length, fresh.every(inside), all.some((e) => !fresh.includes(e) && some(e))];
  });
  assert.deepEqual(await seen(), [2, true, true]);
  await button("Keep it").click();
  await page.getByText("It is on Trip now.").waitFor();
  assert.equal(await page.evaluate(() => minna.app.remembered.wall[minna.app.page].x > 0), true, "it is seen from the same place afterwards");
});

test("the wall stands still when what is suggested for it is kept, whatever somebody was taken to before", async () => {
  await start();
  await suggest(`## Trip\nlay: wall\n${["diary", "house", "italian", "news"].map((p, i) => `- part:${p} at ${(i % 2) * 520} ${i > 1 ? 440 : 0} 500 420`).join("\n")}\n`);
  await button("Trip").click();
  await button("Keep it").click();
  await until(() => minna.app.arrangement.pages.at(-1).name === "Trip");
  await page.evaluate(() => minna.run("put", "part:diary")); // it is here already, and flashes
  await page.waitForTimeout(600);
  await suggest("## Two hotels\nadd to: Trip\n- frame Hotels at 1900 900 700 420\n- form:night at 1930 930 320 320\n");
  await button("Two hotels").click();
  await page.getByText("An agent suggests this for Trip").waitFor();
  await page.waitForTimeout(600);
  const where = () => page.evaluate(() => JSON.stringify(minna.app.remembered.wall[minna.app.page]));
  const was = await where();
  await button("Keep it").click();
  await page.getByText("It is on Trip now.").waitFor();
  await page.waitForTimeout(900);
  assert.equal(await where(), was);
});

test("a click that brings up a sheet is no yes, and the page is still while it is looked at", async () => {
  await start();
  await suggest("## Desk\nwhy: Everything for the desk.\nlay: wall\n- part:diary at 0 0 480 420\n- part:house at 300 60 420 420\n");
  const was = await shape();
  await button("Desk").click();
  const line = page.getByRole("status").filter({ hasText: "An agent suggests this page." });
  assert.match(await line.innerText(), /Everything for the desk\.\s*It is yours if you keep it or change anything on it\./);
  const under = page.locator("[data-leaf]").first();
  const on = () => page.evaluate(() => {
    const { x, y } = document.querySelector("[data-leaf]").getBoundingClientRect();
    return !!document.elementFromPoint(x + 400, y + 200)?.closest("[data-leaf]:first-child, [data-leaf]")?.isSameNode(document.querySelector("[data-leaf]"));
  });
  const before = await on();
  await under.click({ position: { x: 200, y: 20 } });
  await page.waitForTimeout(400);
  assert.deepEqual([before, await on()], [false, true], "it comes up");
  assert.equal(await shape(), was);
  await line.waitFor();
  await suggest("## Desk\n- part:italian\n");
  await button("See the newer one").waitFor();
  assert.equal(await page.locator("[data-leaf]").count(), 2);
  assert.equal(await button("Desk").count(), 1);
  await shot("offer-newer");
  await button("See the newer one").click();
  await until(() => document.querySelectorAll("main [data-leaf]").length === 1);
  assert.equal(await button("See the newer one").count(), 0);
  assert.equal(await shape(), was);
});

test("going to another space is no answer, and a half-written or hostile file does no harm", async () => {
  await start();
  await suggest(LISBON);
  await button("Going to Lisbon").click();
  await page.evaluate(() => minna.run("new-space"));
  await page.getByRole("textbox", { name: "Name of the space" }).fill("Work");
  await page.keyboard.press("Enter");
  await until(() => minna.spaceOf(minna.app.arrangement)?.name === "Work");
  assert.deepEqual(await page.evaluate(() => minna.allPages(minna.app.arrangement).filter((p) => p.id.startsWith("offer-"))), []);
  await button("Going to Lisbon").waitFor();
  const was = await shape();
  for (const text of ["## ", LISBON.slice(0, 40), "## <img src=x onerror=alert(1)>\nwhy: <script>alert(1)</script>\n- form:night\n- form:<b>\n- part:__proto__\n", "## a\n".repeat(50_000), "\u0000\uFFFF".repeat(5000), `## ${"W".repeat(400)}\nwhy: ${"W".repeat(400)}\n- form:night\n`]) await suggest(text);
  await page.locator("aside .offer").click();
  await page.getByText("An agent suggests this page.").waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await shot("offer-long");
  assert.equal(await shape(), was);
  await page.locator("[data-leaf]").first().waitFor();
});

test("on a phone it is among everything, and can be answered", async () => {
  await start(PHONE);
  await suggest(LISBON);
  await button("Everything").click();
  await button("Going to Lisbon").click();
  await page.getByText("You leave on Friday").waitFor();
  await page.waitForTimeout(300);
  await shot("offer-phone");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await button("Keep it").click();
  await until(() => minna.app.arrangement.pages.at(-1).name === "Going to Lisbon");
});
