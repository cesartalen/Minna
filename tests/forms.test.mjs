// Every form in many sizes, with little, normal and much to say. `SHOW=folder` saves a picture of each round to look at.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { after, afterEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());
const { SHOW } = process.env;
if (SHOW) mkdirSync(SHOW, { recursive: true });

let context, page, errors;
afterEach(() => context.close());
async function start(content = "") {
  context = await app.context();
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const ready = async () => {
    await page.goto(app.url);
    await page.waitForFunction(() => window.minna && document.querySelector("section"));
  };
  await ready();
  if (!content) return;
  // The example folder is written as it leaves, so its next visit finds other notes.
  const [key, world] = await page.evaluate(filled, content);
  await context.addInitScript(([key, world]) => (localStorage[key] = world), [key, world]);
  await ready();
}

/** The example folder with other notes: how many in every part, and how long. */
async function filled([count, length]) {
  minna.remember("x", 1);
  await new Promise((ok) => setTimeout(ok, 500));
  const key = Object.keys(localStorage).find((k) => k.startsWith("minna demo"));
  const world = Object.assign(JSON.parse(localStorage[key]), { notes: [], texts: {}, questions: [], index: [] });
  const SAID = ["The kettle went cold before anyone noticed.", "We walked along the canal until the rain gave up.", "It takes about ten minutes if you know the way.", "Keep the receipt, because the warranty needs it.", "In the end we used the old one after all."];
  const TITLES = ["Bread", "A long walk", "Notes from the meeting with the landlord about the stairs", "Rain", "Donaudampfschifffahrtsgesellschaftskapitän", "What the electrician said about the cable under the kitchen floor and why it cannot simply be moved"];
  const some = (from, n) => Array.from({ length: n }, (_, i) => SAID[(from + i) % SAID.length]).join(" ");
  const parts = { News: "news", "Learning Italian": "note", Diary: "day", "The house": "note", "The kitchen": "note" };
  for (const [folder, kind] of Object.entries(parts))
    for (let i = 0; i < count; i++) {
      const date = new Date(Date.UTC(2026, 11, 22) - i * (count > 100 ? 1 : 9) * 864e5).toISOString().slice(0, 10);
      const title = length > 3 ? `The very long story of how ${some(i, 3).toLowerCase()}` : length ? TITLES[i % 6] + (i > 5 ? ` ${i}` : "") : ["Tea", "Ok", "Rain"][i % 3];
      const body = length ? Array.from({ length: Math.ceil(length) }, (_, j) => some(i + j, 3)) : ["It takes about."];
      const id = `${folder}/${i}`;
      const text = body.join(" ");
      world.notes.push({ id, was: [], head: 1, title, untitled: false, folder, date, kind, span: null, question: "", gist: kind !== "day" && i % 3 ? SAID[i % 5] : "", source: kind === "news" ? "The Post" : "", because: "", near: i % 2 ? ["The house/0"] : [], meta: {}, start: text.slice(0, 200), words: text.split(" ").length, picture: null, problem: "" });
      if (count < 100) world.texts[id] = `# ${title}\n\n${body.join("\n\n")}\n`;
      const pair = (id, front, when) => world.questions.push({ id: `${id}${i}`, note: `${folder}/${i}`, kind: "pair", front, back: "Where is it?", when, from: "", near: [], at: null });
      if (folder === "Learning Italian") (pair("p", length > 3 ? some(i, 2) : `Dov'è ${i}?`, i % 2 ? "In town" : "At home"), pair("w", `il pane ${i}`, ""));
    }
  return [key, JSON.stringify(world)];
}

const PARTS = { newspaper: "news", phrasebook: "italian", year: "diary", list: "house", index: "rest" };
/** Puts forms side by side, the way the page does it: a heading of 42 and then the form. */
async function show(sizes, look = {}, forms = Object.keys(PARTS)) {
  await page.evaluate(
    ([sizes, look, forms, PARTS]) => {
      minna.change("A look", (draft) => Object.assign(draft.look, look));
      // On top of the page but inside it, since that is where what is chosen is lit up.
      document.querySelector("#all")?.remove();
      const page = document.querySelector("#app section").parentElement;
      for (let e = page; e !== document.body; e = e.parentElement) e.style.cssText = "position: static; overflow: visible";
      window.mounted?.forEach((view) => view.stop());
      const all = document.createElement("div");
      all.id = "all";
      all.style.cssText = "position: absolute; z-index: 9; inset: 0 0 auto; display: flex; flex-wrap: wrap; gap: 14px; padding: 14px; background: var(--wall)";
      page.append(all);
      window.mounted = forms.flatMap((form) =>
        sizes.map(([w, h]) => {
          const box = document.createElement("section");
          box.id = `${form}-${w}x${h}`;
          box.style.cssText = `width: ${w}px; height: ${h - 42}px; overflow: hidden; background: var(--bg)`;
          all.append(box);
          return minna.get("form", form).mount(box, { sheet: { id: box.id, part: PARTS[form], form }, w, h: h - 42 });
        }),
      );
    },
    [sizes, look, forms, PARTS],
  );
  await page.waitForTimeout(900);
}
const picture = async (name) => {
  if (SHOW) await page.locator("#all").screenshot({ path: `${SHOW}/${name}.png` });
};

/** Text that is cut by an edge, and forms that are wider than their sheet. */
const cut = () =>
  page.evaluate(() => {
    const found = [];
    const range = new Range();
    for (const sheet of document.querySelectorAll("#all > section")) {
      const edge = sheet.getBoundingClientRect();
      const scroll = sheet.querySelector(".scroll");
      for (const box of [scroll, ...sheet.querySelectorAll(".form")]) if (box && box.scrollWidth > box.clientWidth + 1) found.push(`${sheet.id} is wider than its sheet`);
      const walk = document.createTreeWalker(sheet, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const text = walk.currentNode;
        const parent = text.parentElement;
        if (!text.data.trim() || parent.closest("textarea") || !parent.checkVisibility({ visibilityProperty: true })) continue;
        let bottom = edge.bottom;
        for (let e = parent; e !== sheet; e = e.parentElement)
          if (e.style.clipPath) bottom = Math.min(bottom, e.getBoundingClientRect().bottom - (parseFloat(e.style.clipPath.split(" ")[2]) * e.getBoundingClientRect().height) / e.offsetHeight);
        for (let e = parent; e !== sheet; e = e.parentElement) if (getComputedStyle(e).webkitLineClamp !== "none") bottom = Math.min(bottom, e.getBoundingClientRect().bottom);
        range.selectNodeContents(text);
        for (const r of range.getClientRects()) {
          const slack = r.height * 0.2;
          if (r.top + slack < bottom - 1 && r.bottom - slack > bottom + 1) found.push(`${sheet.id} cuts "${text.data.slice(0, 30)}" at its foot`);
          if (r.right > edge.right + 1 && r.top < bottom) found.push(`${sheet.id} cuts "${text.data.slice(0, 30)}" at the side`);
        }
      }
    }
    return [...new Set(found)];
  });

const TILES = [[140, 110], [200, 180], [300, 240], [420, 273], [520, 260], [440, 480], [631, 429]];
const PAGES = [[1024, 700], [1692, 980], [390, 700]];
const CONTENTS = { none: [0, 1], one: [1, 1], thin: [3, 0], normal: [12, 1.5], heavy: [40, 3], long: [12, 6] };
for (const [name, content] of [["example", ""], ...Object.entries(CONTENTS)])
  test(`no cut text in any size: ${name}`, async () => {
    await start(content);
    for (const [size, sizes] of Object.entries({ tiles: TILES, pages: PAGES })) {
      await show(sizes);
      await picture(`${name}-${size}`);
      assert.deepEqual(await cut(), [], size);
      const blank = await page.evaluate(() => [...document.querySelectorAll("#all > section")].filter((s) => !s.innerText.trim()).map((s) => s.id));
      assert.deepEqual(blank, [], "always something to read");
    }
    assert.deepEqual(errors, []);
  });

const LOOKS = {
  press: { hue: 27, face: "book", dense: 2, mode: "light" },
  garden: { hue: 158, paint: true, mode: "light", size: 0 },
  evening: { hue: 78, mode: "dark" },
  ink: { ink: true, face: "narrow", read: "plain", dense: 0, mode: "light" },
  night: { hue: 310, face: "book", mode: "dark", size: 3 },
};
for (const [name, look] of Object.entries(LOOKS))
  test(`every look is whole and can be read: ${name}`, async () => {
    await start();
    await show([[300, 240], [440, 480], [1024, 700]], look);
    // Something is chosen, since that has colours of its own.
    await page.evaluate(() => minna.choose({ label: "All", notes: minna.notes?.all.filter((_, i) => i % 2).map((n) => n.id) ?? [], from: "" }));
    await page.waitForTimeout(400);
    await picture(`look-${name}`);
    assert.deepEqual(await cut(), []);
    const pale = await page.evaluate(() => {
      const pen = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
      const light = (colours) => {
        pen.clearRect(0, 0, 1, 1);
        for (const colour of colours) ((pen.fillStyle = colour), pen.fillRect(0, 0, 1, 1));
        const [r, g, b] = [...pen.getImageData(0, 0, 1, 1).data].map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const found = new Set();
      for (const e of document.querySelectorAll("#all section *")) {
        if (![...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) || !e.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
        const under = [];
        const at = e.getBoundingClientRect();
        for (let p = e; p; p = p.parentElement) if (p.getBoundingClientRect().top <= at.top + 2) under.unshift(getComputedStyle(p).backgroundColor);
        const [a, b] = [light(under), light([...under, getComputedStyle(e).color])].sort((x, y) => y - x);
        const ratio = (a + 0.05) / (b + 0.05);
        if (ratio < 4.5) found.add(`${e.closest("section").id} ${e.tagName}.${e.className}: ${ratio.toFixed(2)}`);
      }
      return [...found];
    });
    assert.deepEqual(pale, []);
  });

const focused = () => page.evaluate(() => document.activeElement.textContent.trim());
const lit = (form) => page.locator(`#${form}-1024x700 [data-lit]`).count();

test("with keys: one stop in every list, arrows inside it, and letters that lead", async () => {
  await start();
  await show([[1024, 700]], {}, ["index"]);
  await page.locator(".term").first().focus();
  const first = await focused();
  await page.keyboard.press("ArrowDown");
  assert.notEqual(await focused(), first);
  await page.keyboard.press("Tab");
  assert.match(await focused(), /^[A-Z]$/, "the next stop is the letters");
  await page.keyboard.press("End");
  const letter = await focused();
  await page.keyboard.press("Enter");
  await page.waitForFunction((c) => {
    const box = document.querySelector("#all .scroll").getBoundingClientRect();
    const at = document.querySelector(`[data-letter="${c}"]`).getBoundingClientRect();
    return at.top >= box.top - 2 && at.top < box.bottom - 20;
  }, letter);
  assert.equal(await page.locator("#all [tabindex='0']").count(), 2);
});

test("a day in the year, a phrase and a word light up what belongs to them", async () => {
  await start();
  await show([[1024, 700]]);
  await page.locator("#year-1024x700 h3 button", { hasText: "Ordered in Italian" }).click();
  await page.waitForFunction(() => document.querySelector("#phrasebook-1024x700 [data-lit]"));
  await page.locator("#index-1024x700 .term", { hasText: "Bread" }).first().click();
  await page.waitForFunction(() => minna.app.pick.word === "Bread");
  await page.waitForTimeout(100);
  assert.ok((await lit("newspaper")) > 0);
  await page.locator("#phrasebook-1024x700 .line").first().click();
  await page.waitForFunction(() => minna.app.pick.from === "phrasebook-1024x700");
  assert.deepEqual(errors, []);
});

test("the meanings can be hidden, and shown one by one", async () => {
  await start();
  await show([[1024, 700]], {}, ["phrasebook"]);
  const seen = () => page.locator("#all .line span").evaluateAll((all) => all.filter((e) => e.checkVisibility({ visibilityProperty: true })).length);
  assert.ok((await seen()) > 2);
  await page.locator("#all").getByRole("button", { name: "Hide the meanings" }).click();
  assert.equal(await seen(), 0);
  await page.locator("#all .line").first().click();
  assert.equal(await seen(), 1);
  await page.locator("#all").getByRole("button", { name: "Show the meaning", exact: true }).first().click();
  assert.ok((await page.locator("#all .answer").innerText()).length > 1);
});

test("a month leads to its days, and the place is remembered", async () => {
  await start();
  await show([[1024, 700]], {}, ["year"]);
  await page.locator("#all").getByRole("button", { name: "July", exact: true }).click();
  const top = () => page.locator("#all .scroll").evaluate((e) => e.scrollTop);
  await page.waitForFunction(() => document.querySelector(".month[aria-current]")?.getAttribute("aria-label") === "July");
  await page.waitForTimeout(1200);
  const seen = () => page.locator("#all .scroll").evaluate((box) => [...box.querySelectorAll("h2, .day")].map((e) => [e.innerText.slice(0, 20), Math.round(e.getBoundingClientRect().top - box.getBoundingClientRect().top)]).find(([, top]) => top > 90));
  const was = await seen();
  assert.ok((await top()) > 300);
  assert.deepEqual(await cut(), [], "whole lines where it stopped");
  await show([[1024, 700]], {}, ["year"]);
  assert.deepEqual(await seen(), was);
});

test("at rest no line is cut at the top either", async () => {
  await start([12, 6]);
  await show([[390, 700]], {}, ["newspaper"]);
  const box = page.locator("#all .scroll");
  await box.hover();
  for (const by of [333, 217, 158]) {
    await page.mouse.wheel(0, by);
    await page.waitForTimeout(700);
    const half = await box.evaluate((box) => {
      const { top } = box.getBoundingClientRect();
      const range = new Range();
      return [...box.querySelectorAll("p, h2, h3")].flatMap((e) => (range.selectNodeContents(e), [...range.getClientRects()])).filter((r) => r.top + r.height * 0.25 < top && r.bottom - r.height * 0.25 > top).length;
    });
    assert.equal(half, 0);
  }
});

test("five thousand notes, and a sheet whose border is pulled", async () => {
  await start([1000, 1]);
  await show([[1024, 700], [631, 429], [300, 240]]);
  assert.deepEqual(await cut(), []);
  const times = await page.evaluate(async (PARTS) => {
    const frame = () => new Promise((ok) => requestAnimationFrame(ok));
    const times = {};
    for (const [form, part] of Object.entries(PARTS)) {
      const box = document.createElement("section");
      box.style.cssText = "position: fixed; inset: 0; width: 1000px; height: 700px; background: var(--bg)";
      document.body.append(box);
      const props = { sheet: { id: "speed", part, form }, w: 1000, h: 700 };
      await frame();
      const begin = performance.now();
      const view = minna.get("form", form).mount(box, props);
      await Promise.resolve();
      void box.offsetHeight;
      const shown = performance.now() - begin;
      await new Promise((ok) => setTimeout(ok, 500));
      const steps = [];
      for (let i = 0; i < 40; i++) {
        await frame();
        const at = performance.now();
        const w = 1000 - i * 12;
        box.style.width = `${w}px`;
        view.update({ ...props, w });
        await Promise.resolve();
        void box.offsetHeight;
        steps.push(performance.now() - at);
      }
      steps.sort((a, b) => a - b);
      times[form] = { shown: Math.round(shown), step: +steps[20].toFixed(1), slowest: +steps[38].toFixed(1), elements: box.querySelectorAll("*").length };
      view.stop();
      box.remove();
    }
    return times;
  }, PARTS);
  console.log("ms to show, ms for a step of a pulled border (middle and 39th of 40), and elements:", times);
  for (const [form, { elements }] of Object.entries(times)) assert.ok(elements < 1500, `${form} draws only what is near`);
});
