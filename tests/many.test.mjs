// The whole app in the real release window with 5,000 notes: the first time they are read, and an ordinary day after that.
// The numbers are for reading: the limits only catch what is wrong also on a busy computer.
import assert from "node:assert/strict";
import test from "node:test";
import { choose, fresh, launch, many, sleep, words } from "./window.mjs";

const middle = (all) => all.toSorted((a, b) => a - b)[all.length >> 1];

test("5,000 notes", { timeout: 600_000 }, async (t) => {
  const data = fresh("5000");
  choose(data, many());
  let app = await launch(data);
  t.after(() => app.kill());
  const use = () => app.page.setDefaultTimeout(30_000);
  use();
  const button = (name) => app.page.getByRole("button", { name, exact: true }).first();
  /** Milliseconds in the page from `act` until something is there and has been painted. */
  const time = (act, there) =>
    app.page.evaluate(
      ([act, there]) =>
        new Promise((ok, no) => {
          const began = performance.now();
          new Function(act)();
          const is = new Function(`return ${there}`);
          const look = () => {
            if (is()) return requestAnimationFrame(() => setTimeout(() => ok(Math.round(performance.now() - began))));
            if (performance.now() - began > 20_000) return no(new Error(`never there: ${there}`));
            requestAnimationFrame(look);
          };
          look();
        }),
      [act, there],
    );
  const press = (name) => `[...document.querySelectorAll("button")].find((b) => b.offsetParent && b.innerText.trim() === "${name}").click()`;

  await t.test("the first time", async () => {
    t.diagnostic(`the window is shown after ${await app.shown} ms`);
    await app.page.locator("main [data-note]").first().waitFor();
    t.diagnostic(`notes are seen after ${Date.now() - app.began} ms`);
    await app.page.getByText("Reading your notes").waitFor({ state: "detached", timeout: 180_000 });
    t.diagnostic(`all are read after ${Date.now() - app.began} ms`);
    // Today was made while the folder was still being read, and must show the same as if it had not.
    assert.equal(await app.page.locator("main [data-leaf]").count(), 5);
    assert.equal(await app.page.locator("main [data-leaf]").filter({ has: app.page.locator("[data-note]") }).count(), 5);
  });

  await t.test("searching, reading, turning pages and writing", async () => {
    const search = [];
    await app.page.keyboard.press("/");
    for (const [i, word] of words.entries())
      search.push(await time(`const box = document.querySelector("#find"); box.value = "${word} ${i * 7}"; box.dispatchEvent(new Event("input", { bubbles: true })); window.old = document.querySelector("#found .row")`, `document.querySelector("#found .row") && document.querySelector("#found .row") !== window.old`));
    t.diagnostic(`from a word to its answers on the screen: median ${middle(search)} ms, worst ${Math.max(...search)} ms`);
    await app.page.keyboard.press("Escape");

    const turns = [];
    for (const page of ["folder 1", "folder 2", "Today", "folder 3", "Every word", "Today", "folder 4", "Five questions", "Today"])
      turns.push(await time(press(page), `[...document.querySelectorAll("aside [aria-current=page]")].some((b) => b.innerText.trim() === "${page}") && document.querySelector("main [data-leaf]")`));
    t.diagnostic(`to another page: median ${middle(turns)} ms, worst ${Math.max(...turns)} ms`);
    assert.ok(middle(search) < 1000, `search ${search}`);
    assert.ok(middle(turns) < 1000, `pages ${turns}`);
  });

  await t.test("the next starts", async () => {
    const shown = [];
    for (let i = 0; i < 5; i++) {
      await sleep(3500);
      await app.close();
      await sleep(1000);
      app = await launch(data);
      use();
      shown.push(await app.shown);
      await app.page.locator("main [data-note]").first().waitFor();
    }
    t.diagnostic(`the window is shown after ${shown} ms, median ${middle(shown)}`);
    assert.ok(middle(shown) < 30_000, `shown ${shown}`);
    await button("Today").waitFor();
  });
});
