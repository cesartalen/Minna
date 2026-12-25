// Somebody writes, and everything around the text changes. Whatever happens, the next letters are words in it and no commands.
//   SEED=5 ROUNDS=40 node --test tests/hold.test.mjs
//   SLOW=6 is a computer that slow, PLACE and ONLY choose where and what.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { open } from "./browser.mjs";

const SEED = Number(process.env.SEED ?? 1);
const ROUNDS = Number(process.env.ROUNDS ?? 5);
const FROM = Number(process.env.FROM ?? 0);
const SLOW = Number(process.env.SLOW ?? 1);
const app = await open();
after(() => app.close());

const NOTE = "The house/Paint colours";
const PLACES = {
  half: () => minna.go("part:house"),
  beside: (id) => minna.run("open", id),
  page: (id) => minna.run("put", `note:${id}`),
  tab: (id) => {
    minna.go("part:house");
    minna.changePage("", (p) => (p.root = { t: "leaf", id: "both", on: 1, tabs: [{ id: "one", part: "italian" }, { id: "two", form: "note", note: id }] }));
  },
  list: () => minna.changePage("", (p) => (p.root = { t: "row", size: [0.7, 0.3], kids: [{ t: "leaf", id: "a", on: 0, tabs: [{ id: "a1", part: "house", form: "list" }] }, { t: "leaf", id: "b", on: 0, tabs: [{ id: "b1", part: "news" }] }] })),
  wall: async (id) => {
    await minna.run("put", `note:${id}`);
    minna.run("layout", "wall");
  },
  begun: () => minna.run("write", "Begun"),
};
/** What happens around the one who writes: others change the folder, or the page is changed without the hand leaving the text. */
const ACTIONS = {
  pause: async (page) => page.waitForTimeout(1100),
  elsewhere: () => window.others("Second paragraph", "Second, changed, paragraph"),
  same: () => window.others(/\nLast[^\n]*/, "\nLast one, by somebody else"),
  /** Another program read the note a while ago, and writes that back when the last words have been saved. */
  older: async () => {
    await new Promise((ok) => setTimeout(ok, 1100));
    const id = await window.mine();
    const [now] = id ? await minna.core.read([id]) : [];
    if (now && window.seen) await minna.core.write(id, now.head, window.seen.replace(/\nLast[^\n]*/, `\nLast one, from a copy of ${window.seen.length}`), "outside");
    window.seen = now?.text;
  },
  newer: () => minna.core.create("The house", "---\ndate: 2026-12-24\n---\n# Newer than all\n\nWords."),
  renamed: async () => { const id = await window.mine(); if (id) await minna.core.rename(id, `${id} again`); },
  moved: async () => { const id = await window.mine(); if (id) await minna.core.rename(id, `${/^The/.test(id) ? "Diary" : "The house"}/${id.split("/").pop()}`); },
  removed: async () => { const id = await window.mine(); if (id) await minna.core.remove(id, minna.notes.get(id).head); },
  other: async () => { const mine = await window.mine(); const n = minna.notes.all.find((n) => n.id !== mine && n.folder === "The house"); if (n) await minna.core.remove(n.id, n.head); },
  part: () => minna.notes.setParts("A part", [{ ...minna.notes.parts[0], id: `p${Math.random()}`, title: "New", folders: ["New"] }, ...minna.notes.parts]),
  small: (page) => page.setViewportSize({ width: 820, height: 600 }),
  phone: (page) => page.setViewportSize({ width: 390, height: 800 }),
  large: (page) => page.setViewportSize({ width: 1500, height: 900 }),
  low: (page) => page.setViewportSize({ width: 1100, height: 420 }),
  text: () => window.look({ size: (minna.app.arrangement.look.size + 1) % 4 }),
  room: () => window.look({ dense: (minna.app.arrangement.look.dense + 1) % 3 }),
  dark: () => window.look({ mode: minna.app.arrangement.look.mode === "dark" ? "light" : "dark" }),
  another: () => minna.run("look", minna.list("look").at(-1).id),
  column: () => minna.run("column"),
  yours: () => minna.run("yours"),
  layout: () => minna.run("layout", minna.openPage().layout === "tidy" ? "wall" : "tidy"),
  // On a phone what is added covers the text, which is meant.
  put: () => !document.querySelector("[inert] [data-leaf], [data-leaf][inert]") && innerWidth > 760 && minna.run("put", "form:index"),
  fill: () => document.querySelector(".hand")?.closest("[data-leaf]")?.querySelector("[aria-label='Fill the page'], [aria-label='Beside the page']")?.click(),
  keep: () => document.querySelector(".keep")?.click(),
  away: () => { const all = [...document.querySelectorAll("[data-leaf]")].filter((l) => !l.querySelector(".hand") && !l.closest("[inert]")); all[0]?.querySelector("[aria-label='Take away']")?.click(); },
  plugin: () => { const { id, ...form } = minna.get("form", "list"); (window.undo ??= []).push(minna.add("form", { id, ...form }, "mine")); },
  off: () => window.undo?.pop()?.(),
  editor: () => (window.undo ??= []).push(minna.add("piece", { ...minna.get("piece", "bar") }, "mine")),
  undo: () => minna.undo(),
  redo: () => minna.redo(),
  said: () => minna.say("Something was done.", { title: "Undo", run() {} }),
};

async function round(seed) {
  let x = (seed * 7919 + 17) & 0x7fffffff;
  const random = (k) => ((x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff) >>> 8) % k;
  const some = (list) => list[random(list.length)];
  const context = await app.context({ viewport: { width: 1500, height: 900 } });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(8000 * SLOW);
    if (SLOW > 1) await (await context.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: SLOW });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(app.url);
    await page.waitForFunction(() => window.minna?.notes.all.length && document.querySelector("[data-leaf]"));
    const where = process.env.PLACE ?? some(Object.keys(PLACES));
    await page.evaluate(async (id) => {
      const [{ head }] = await minna.core.read([id]);
      await minna.core.write(id, head, "---\ndate: 2026-12-23\n---\n# Paint colours\n\nHere one writes start.\n\nSecond paragraph.\n\nLast one.\n");
      Object.assign(window, {
        commands: [],
        text: "start",
        async mine() {
          const all = minna.notes.all;
          const texts = await minna.core.read(all.map((n) => n.id));
          return all.find((_, i) => texts[i]?.text.includes("one writes start"))?.id;
        },
        async others(from, to) {
          const id = await mine();
          const [now] = id ? await minna.core.read([id]) : [];
          if (now) await minna.core.write(id, now.head, now.text.replace(from, to), "outside");
        },
        look: (more) => (minna.app.arrangement = { ...minna.app.arrangement, look: { ...minna.app.arrangement.look, ...more } }),
      });
      addEventListener("keydown", (e) => e.key.length === 1 && !e.ctrlKey && e.defaultPrevented && commands.push(`"${e.key}" at ${e.target.className || e.target.tagName}`));
      // Which text it is, whatever is drawn anew.
      new MutationObserver(() => { for (const e of document.querySelectorAll(".ed")) e.classList.toggle("hand", e.textContent.includes("one writes start") && e.isContentEditable); }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["contenteditable"] });
    }, NOTE);
    if (where !== "begun") await page.evaluate(async (id) => (window.seen = (await minna.core.read([id]))[0].text), NOTE);
    await page.evaluate(`(${PLACES[where]})(${JSON.stringify(NOTE)})`);
    await page.waitForTimeout(700);
    if (where === "begun") await page.keyboard.type("\nHere one writes start");
    else {
      const sheet = page.locator("main .slot:has(> .scroll .ed)", { hasText: "Here one writes" }).last();
      await sheet.getByRole("button", { name: "Edit", exact: true }).click();
      await sheet.locator(".ed p", { hasText: "Here one" }).click();
      await page.keyboard.press("End");
    }
    const log = [where];
    const words = [];
    const type = async () => {
      const word = `${some(["fn", "nf", "bin", "fun", "0f", "n+"])}${words.length}q`;
      await page.keyboard.type(` ${word}`);
      words.push(word);
    };
    await type();
    for (let i = 0; i < 12; i++) {
      const name = some(process.env.ONLY?.split(",") ?? Object.keys(ACTIONS));
      const wait = some([0, 0, 40, 300, 900]);
      log.push(`${name} ${wait}`);
      const back = /^(un|re)do$/.test(name);
      if (back && where === "begun") continue; // the note itself would go
      const act = ACTIONS[name];
      await (act.length ? act(page) : page.evaluate(`(${act})()`));
      await page.waitForTimeout(wait);
      log[log.length - 1] += await page.evaluate(() => `   ${document.activeElement.className || document.activeElement.tagName} | ${[...document.querySelectorAll("[data-leaf]")].map((l) => `${l.dataset.leaf.slice(0, 9)}${l.querySelector(".hand") ? " writes" : l.querySelector(".ed") ? " reads" : ""}${l.closest("[inert]") ? " inert" : ""}`).join(", ")}`);
      if (back) {
        // The last words may be what was undone.
        await page.waitForTimeout(500);
        const texts = await page.evaluate(() => [...document.querySelectorAll(".hand")].map((e) => e.textContent));
        words.splice(0, words.length, ...words.filter((w) => texts.some((t) => t.includes(w))));
      }
      await type();
      await page.waitForTimeout(60);
      // While the sheet is made anew the letters wait.
      await page.waitForFunction((words) => commands.length || [...document.querySelectorAll(".ed")].some((e) => words.every((w) => e.textContent.includes(w))), words, { timeout: 4000 * SLOW }).catch(() => {});
      const now = await page.evaluate(() => ({ commands, texts: [...document.querySelectorAll(".ed")].map((e) => e.textContent), on: document.activeElement.className || document.activeElement.tagName, html: document.querySelector("section.beside")?.innerText.slice(0, 300), page: `${minna.app.page} ${minna.openPage().layout} ${JSON.stringify(minna.openPage().root)} ${JSON.stringify(minna.app.remembered.open)} ${minna.app.message?.text}` }));
      const why = `round ${seed}\n${log.join("\n")}\nfocus on ${now.on}\nbeside: ${now.html}\n${now.page}\n${now.texts.filter((t) => /start/.test(t)).join("\n") || now.texts.join("\n---\n").slice(0, 900)}`;
      assert.deepEqual(errors, [], why);
      assert.deepEqual(now.commands, [], `commands ${now.commands}: ${why}`);
      assert.ok(now.texts.some((t) => words.every((w) => t.includes(w))), `lost ${words.filter((w) => !now.texts.some((t) => t.includes("one writes start") && t.includes(w)))}: ${why}`);
    }
    await page.waitForTimeout(1500 * SLOW);
    const kept = await page.evaluate(async (begun) => (await minna.core.read(minna.notes.all.map((n) => n.id))).filter((t) => t.text.includes("one writes start") && !(begun && t.text.includes("# Paint colours"))).map((t) => `${t.id}\n${t.text}`).join("\n=====\n"), where === "begun");
    assert.equal(kept.split("\n=====\n").length, 1, `copies: round ${seed}\n${log.join("\n")}\n${kept}`);
    for (const w of words) assert.ok(kept.includes(w), `${w} is not in the folder: round ${seed}\n${log.join("\n")}\n${kept}`);
  } finally {
    await context.close();
  }
}
const faults = [];
test(`${ROUNDS} rounds of writing while everything changes, seed ${SEED}`, async () => {
  for (let i = 0; i < ROUNDS; i++) await round(SEED * 1000 + FROM + i).catch((e) => (faults.push(e.message), console.log(`FAULT ${e.message}\n`)));
  assert.equal(faults.length, 0, faults.map((f) => f.split("\n")[0]).join("\n"));
});
