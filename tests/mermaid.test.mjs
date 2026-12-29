// The example with a large library: it comes when it is needed, draws under the real policy, and a note stays a note.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors, fetched;
beforeEach(() => start());
async function start(options) {
  await context?.close();
  context = await app.context(options);
  page = await context.newPage();
  page.setDefaultTimeout(15_000);
  errors = [];
  fetched = 0;
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("request", (r) => (fetched += /mermaid-.*\.js/.test(r.url())));
  // As the core puts it in the page, and keeps the window where it is.
  await page.addInitScript(() => { window.minnaPressed = (told) => (window.opened ??= []).push(told.split(" ")[1]); addEventListener("click", (e) => e.target.closest("a") && e.preventDefault()); });
  await page.addInitScript({ path: "src-tauri/src/pressed.js" });
  await page.goto(app.url, { timeout: 30_000 });
  await page.waitForFunction(() => window.minna?.notes.all.length && document.querySelector("[data-leaf]"));
  await page.evaluate(() => minna.allow("mermaid", "1"));
}
afterEach(() => assert.deepEqual(errors, []));

const id = "The house/Boiler service";
const beside = "section.beside ";
const box = (n = 0) => page.locator(".mermaid-box").nth(n);
const is = async (state, n = 0) => (await box(n).scrollIntoViewIfNeeded(), page.waitForFunction(([state, n]) => document.querySelectorAll(".mermaid-box")[n]?.dataset.is === state, [state, n]));
const code = (...all) => all.map((text) => `\`\`\`mermaid\n${text}\n\`\`\``).join("\n\n");
const read = () => page.evaluate(async (id) => (await minna.core.read([id]))[0].text, id);
/** Opens a note with this after its own text, and gives the whole text. */
async function show(more) {
  await page.evaluate(async ([id, more]) => {
    const [{ head, text }] = await minna.core.read([id]);
    await minna.core.write(id, head, `${text.trimEnd()}\n\n${more}\n`, "outside");
    minna.run("open", id);
  }, [id, more]);
  await page.locator(beside + ".ed").waitFor();
  return read();
}
const edit = () => page.locator(beside).getByRole("button", { name: "Edit" }).click();
const chart = "flowchart TD\n  A[Rain] --> B[Umbrella]";

test("the library comes only when a drawing is near, and the file stays as it was", async () => {
  const lines = Array.from({ length: 150 }, (_, i) => `Line ${i}.`).join("\n\n");
  const text = await show(`${lines}\n\n${code(chart)}`);
  await box().waitFor({ state: "attached" });
  await page.waitForTimeout(500);
  assert.equal(await box().getAttribute("data-is"), "waiting");
  assert.equal(fetched, 0);
  await box().scrollIntoViewIfNeeded();
  await is("drawn");
  assert.equal(fetched, 1);
  assert.equal(await page.evaluate(() => "mermaid" in window), false);
  await edit();
  await box().click();
  await is("open");
  await page.locator(beside).getByRole("button", { name: "Done" }).click();
  await is("drawn");
  assert.equal(await read(), text);
});

test("nothing in a note becomes code or an address that runs", async () => {
  await show(code(
    `flowchart TD\n  A["<img src=x onerror=window.pwned=1><script>window.pwned=1</script>"] --> B[web] --> C[here]\n  B --> D[code]\n  click B href "https://example.org/a"\n  click C href "/docs"\n  click D href "javascript:window.pwned=1"\n  click A call pwned()`,
    `---\nconfig:\n  securityLevel: loose\n  themeCSS: "* { background: url(https://example.org/x) }"\n---\n%%{init: {"securityLevel":"loose"}}%%\nflowchart TD\n  A["<a href='javascript:window.pwned=1'>words</a>"]\n  click A call pwned()`,
  ));
  await is("drawn");
  await is("drawn", 1);
  const seen = await page.evaluate(() => [...document.querySelectorAll(".mermaid-box svg")].flatMap((svg) => [...svg.querySelectorAll("*")]).flatMap((el) => [
    .../^(script|img|image|iframe|foreignObject|style)$/i.test(el.localName) ? [el.localName] : [],
    ...[...el.attributes].filter((a) => /^on/i.test(a.name) || /javascript:/i.test(a.value)).map((a) => a.name),
  ]));
  assert.deepEqual(seen, []);
  const at = page.url();
  for (const words of ["web", "here", "code"]) await box().locator("text", { hasText: words }).last().click();
  await box(1).locator("text").first().click();
  assert.deepEqual(await page.evaluate(() => [window.opened, window.pwned]), [["https://example.org/a"], undefined]);
  assert.equal(page.url(), at);
  assert.deepEqual(await page.locator(".mermaid-box a[href]").evaluateAll((all) => all.map((a) => [a.getAttribute("href"), a.querySelector("title").textContent])), [["https://example.org/a", "https://example.org/a"]]);
});

test("a picture from outside is not fetched, and that is said", async () => {
  await show(code(`flowchart TD\n  A@{ img: "https://example.org/a.png", label: "Boat", w: 60, h: 60 } --> B`));
  await is("partly");
  assert.match(await box().locator("p").innerText(), /not shown, since Minna gets nothing from outside/);
  assert.equal(await box().locator("text", { hasText: "Boat" }).count(), 1);
});

test("a wrong text is shown with the reason, and while one writes the last drawing stays", async () => {
  await show(code(`${chart}\n  B -->`, "", chart));
  await is("wrong");
  assert.equal(await box().locator("pre").innerText(), `${chart}\n  B -->`);
  assert.match(await box().locator("p").innerText(), /^Line 3: \w/);
  await is("wrong", 1);
  assert.match(await box(1).locator("p").innerText(), /first line says/);
  await is("drawn", 2);
  await edit();
  await box(2).click();
  await is("open", 2);
  await page.evaluate(() => {
    const box = document.querySelectorAll(".mermaid-box")[2];
    window.seen = [];
    new MutationObserver(() => window.seen.push([box.dataset.is, !!box.querySelector("svg"), box.querySelector("pre").offsetHeight])).observe(box, { subtree: true, childList: true, attributes: true });
  });
  const wide = () => box(2).evaluate((el) => el.offsetHeight);
  const high = await wide();
  for (const key of ["ArrowDown", "ArrowDown", "End"]) await page.keyboard.press(key);
  await page.keyboard.type(" -->", { delay: 60 });
  await page.waitForFunction(() => /^Line/.test(document.querySelectorAll(".mermaid-box")[2].querySelector("p").textContent));
  assert.equal(await wide(), high, "nothing moves when it goes wrong");
  await page.keyboard.type(" C[Dry]", { delay: 60 });
  await box(2).locator("text", { hasText: "Dry" }).waitFor();
  assert.equal(await box(2).locator("p").innerText(), "");
  const seen = await page.evaluate(() => window.seen);
  assert.ok(seen.length && seen.every(([is, svg, pre]) => is === "open" && svg && !pre), JSON.stringify(seen));
});

test("a note with many drawings is as quick to write in, and only the one that is written in is drawn again", async () => {
  await show(`${code(...Array.from({ length: 60 }, (_, i) => `${chart}\n  B --> C${i}`))}\n\nLast words.`);
  await is("drawn");
  await edit();
  // All are drawn, as when one has read the note.
  for (let i = 0; i < 60; i++) await box(i).scrollIntoViewIfNeeded();
  await is("drawn", 59);
  await page.evaluate(() => {
    window.drawn = 0;
    for (const box of document.querySelectorAll(".mermaid-box")) new MutationObserver(() => window.drawn++).observe(box, { subtree: true, childList: true, attributes: true });
  });
  await page.locator(beside + ".ed").focus();
  await page.keyboard.press("Control+End");
  const keys = async () => {
    const all = [];
    for (let i = 0; i < 25; i++) all.push(await page.evaluate(() => {
      const from = performance.now();
      document.execCommand("insertText", false, "a");
      document.body.offsetHeight;
      return performance.now() - from;
    }));
    return all.sort((a, b) => a - b)[12];
  };
  const on = await keys();
  assert.equal(await page.evaluate(() => window.drawn), 0);
  await page.evaluate(() => minna.deny("mermaid"));
  await page.waitForFunction(() => !document.querySelector(".mermaid-box"));
  await page.locator(beside + ".ed").focus();
  await page.keyboard.press("Control+End");
  const off = await keys();
  console.log(`a letter: ${on.toFixed(1)} ms with 60 drawings, ${off.toFixed(1)} ms without`);
  assert.ok(on < off + 10, `${on} ms against ${off} ms`);
});

test("it follows light and dark, also the computer's, and a screen reader is told what is in it", async () => {
  await show(code(chart, "sequenceDiagram\n  accTitle: Two friends\n  accDescr: They greet\n  A->>B: Hi"));
  await is("drawn", 1);
  const ink = () => box().locator("text").first().evaluate((el) => getComputedStyle(el).fill);
  const light = await ink();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await page.waitForFunction((light) => getComputedStyle(document.querySelector(".mermaid-box text")).fill !== light, light);
  assert.match(await box().locator("svg").getAttribute("aria-label"), /^flowchart.*: Rain, Umbrella$/);
  await page.locator(beside).getByRole("img", { name: "Two friends" }).waitFor();
});

test("on a phone nothing is wider than the page, and dates do not lie on each other", async () => {
  await start({ viewport: { width: 390, height: 844 } });
  await show(code("gantt\n  dateFormat YYYY-MM-DD\n  section A\n  Pack :a1, 2026-01-01, 60d\n  Paint :after a1, 30d", chart));
  await is("drawn");
  const { boxes, wide } = await page.evaluate(() => ({ boxes: [...document.querySelectorAll(".mermaid-box .tick text")].map((t) => t.getBoundingClientRect()).map(({ left, right }) => [left, right]), wide: document.documentElement.scrollWidth }));
  assert.ok(boxes.length > 1 && boxes.every(([left], i) => !i || left > boxes[i - 1][1]), JSON.stringify(boxes));
  assert.equal(wide, 390);
});
