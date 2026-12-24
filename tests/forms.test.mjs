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

/** The example folder with other notes: how many in every part, how long, and with which titles. */
async function filled([count, length, titles]) {
  minna.remember("x", 1);
  await new Promise((ok) => setTimeout(ok, 500));
  const key = Object.keys(localStorage).find((k) => k.startsWith("minna demo"));
  const world = Object.assign(JSON.parse(localStorage[key]), { notes: [], texts: {}, questions: [], index: [] });
  const SAID = ["The kettle went cold before anyone noticed.", "We walked along the canal until the rain gave up.", "It takes about ten minutes if you know the way.", "Keep the receipt, because the warranty needs it.", "In the end we used the old one after all."];
  const TITLES = titles ?? ["Bread", "A long walk", "Notes from the meeting with the landlord about the stairs", "Rain", "Donaudampfschifffahrtsgesellschaftskapitän", "What the electrician said about the cable under the kitchen floor and why it cannot simply be moved"];
  const some = (from, n) => Array.from({ length: n }, (_, i) => SAID[(from + i) % SAID.length]).join(" ");
  const parts = { News: "news", "Learning Italian": "note", Diary: "day", "The house": "note", "The kitchen": "note" };
  for (const [folder, kind] of Object.entries(parts))
    for (let i = 0; i < count; i++) {
      const date = new Date(Date.UTC(2026, 11, 22) - i * (count > 100 ? 1 : 9) * 864e5).toISOString().slice(0, 10);
      const title = length > 3 ? `The very long story of how ${some(i, 3).toLowerCase()}` : length ? TITLES[i % TITLES.length] + (i >= TITLES.length ? ` ${i}` : "") : ["Tea", "Ok", "Rain"][i % 3];
      const body = length ? Array.from({ length: Math.ceil(length) }, (_, j) => some(i + j, 3)) : ["It takes about."];
      const id = `${folder}/${i}`;
      const text = body.join(" ");
      world.notes.push({ id, was: [], head: 1, title, untitled: false, folder, date, kind, span: null, question: "", gist: kind !== "day" && i % 3 ? SAID[i % 5] : "", source: kind === "news" ? "The Post" : "", because: "", near: i % 2 ? [`The house/${i}`] : [], meta: {}, start: text.slice(0, 200), words: text.split(" ").length, picture: null, problem: "" });
      world.texts[id] = count < 100 ? `# ${title}\n\n${body.join("\n\n")}\n` : ""; // there is not room for more
      const pair = (id, front, when) => world.questions.push({ id: `${id}${i}`, note: `${folder}/${i}`, kind: "pair", front, back: "Where is it?", when, from: "", near: [], at: null });
      if (folder === "Learning Italian") (pair("p", titles ? title : length > 3 ? some(i, 2) : `Dov'è ${i}?`, i % 2 ? "In town" : "At home"), pair("w", `il pane ${i}`, ""));
    }
  return [key, JSON.stringify(world)];
}

const PARTS = { newspaper: "news", phrasebook: "italian", year: "diary", list: "house", index: "rest" };
/** Puts forms side by side, the way the page does it: a heading of 42 and then the form. */
async function show(sizes, look = {}, forms = Object.keys(PARTS), parts = PARTS) {
  await page.evaluate(
    ([sizes, look, forms, PARTS]) => {
      minna.change("A look", (draft) => Object.assign(draft.look, look));
      document.querySelector("#all")?.remove();
      const page = document.querySelector("#app section").parentElement;
      for (let e = page; e !== document.body; e = e.parentElement) e.style.cssText = "position: static; overflow: visible";
      window.mounted?.forEach((view) => view.stop());
      const all = document.createElement("div");
      all.id = "all";
      all.style.cssText = "position: absolute; z-index: 9; inset: 0 0 auto; display: flex; flex-wrap: wrap; gap: 14px; padding: 14px; background: var(--wall)";
      page.append(all);
      // As a sheet does it.
      const mark = () => all.querySelectorAll("[data-note]").forEach((e) => e.toggleAttribute("data-lit", !!minna.app.pick?.notes.includes(e.dataset.note)));
      minna.watch(() => minna.app.pick, mark);
      new MutationObserver(mark).observe(all, { childList: true, subtree: true });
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
    [sizes, look, forms, parts],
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
        if (!text.data.trim() || parent.closest(".read") /* a note, not a form of this area */ || !parent.checkVisibility({ visibilityProperty: true })) continue;
        let bottom = edge.bottom;
        for (let e = parent; e !== sheet; e = e.parentElement)
          if (e.style.clipPath) bottom = Math.min(bottom, e.getBoundingClientRect().bottom - (parseFloat(e.style.clipPath.split(" ")[2]) * e.getBoundingClientRect().height) / e.offsetHeight);
        for (let e = parent; e !== sheet; e = e.parentElement) if (getComputedStyle(e).webkitLineClamp !== "none") bottom = Math.min(bottom, e.getBoundingClientRect().bottom);
        range.selectNodeContents(text);
        const right = Math.min(edge.right, parent.closest(".trim")?.getBoundingClientRect().right ?? Infinity);
        for (const r of range.getClientRects()) {
          const slack = r.height * 0.2;
          if (r.top + slack < bottom - 1 && r.bottom - slack > bottom + 1) found.push(`${sheet.id} cuts "${text.data.slice(0, 30)}" at its foot`);
          if (r.right > right + 1 && r.top < bottom) found.push(`${sheet.id} cuts "${text.data.slice(0, 30)}" at the side`);
        }
      }
    }
    return [...new Set(found)];
  });

/** Words that are broken with one or two letters alone on a line. */
const torn = () =>
  page.evaluate(() => {
    const found = [];
    const range = new Range();
    const walk = document.createTreeWalker(document.querySelector("#all"), NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const text = walk.currentNode;
      if (!text.parentElement.checkVisibility({ visibilityProperty: true })) continue;
      for (const word of text.data.matchAll(/[\p{Script=Latin}\u00AD]{5,}/gu)) {
        const lines = {};
        for (let i = 0; i < word[0].length; i++) {
          if (word[0][i] === "\u00AD") continue;
          range.setStart(text, word.index + i);
          range.setEnd(text, word.index + i + 1);
          const place = [...range.getClientRects()].findLast((r) => r.width); // the first may be the hyphen
          if (place) lines[Math.round(place.top)] = (lines[Math.round(place.top)] ?? 0) + 1;
        }
        if (Object.keys(lines).length > 1 && Object.values(lines).some((n) => n < 3)) found.push(`${text.parentElement.closest("section[id]").id} tears ${word[0].replaceAll("\u00AD", "|")} ${Object.values(lines)}`);
      }
    }
    return found;
  });

const TILES = [[140, 110], [150, 200], [170, 420], [200, 180], [240, 300], [300, 240], [420, 273], [520, 260], [440, 480], [631, 429]];
const PAGES = [[1024, 700], [1692, 980], [390, 700]];
const ODD = ["Die Vaccinationsbescheinigungen, bitte.", "Bostadsrättsföreningens stadgar", "🏡 Tea house", "東京の古い喫茶店で飲んだ珈琲について", "كيف نتذكر ما قرأناه؟", "Åre, Österlen och Ängelholm"];
const CONTENTS = { odd: [6, 1.5, ODD], none: [0, 1], one: [1, 1], thin: [3, 0], normal: [12, 1.5], heavy: [40, 3], long: [12, 6] };
for (const [name, content] of [["example", ""], ...Object.entries(CONTENTS)])
  test(`no cut text in any size: ${name}`, async () => {
    await start(content);
    for (const [size, sizes] of Object.entries({ tiles: TILES, pages: PAGES })) {
      await show(sizes);
      await picture(`${name}-${size}`);
      assert.deepEqual(await cut(), [], size);
      assert.deepEqual(await torn(), [], size);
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
        if (ratio < 4.5) found.add(`${e.closest("section[id]").id} “${e.innerText.slice(0, 20)}” ${e.tagName}.${e.className}: ${ratio.toFixed(2)}`);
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
  await page.locator("#year-1024x700").getByRole("button", { name: "Ordering at a café Italian", exact: true }).first().waitFor();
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

test("the keyboard stays on the button that shows the meaning", async () => {
  await start();
  await show([[1024, 700], [300, 240]], {}, ["phrasebook"]);
  for (const box of ["1024x700", "300x240"]) {
    await page.locator(`#phrasebook-${box} .acts button`).first().focus();
    for (const next of ["Another one", "Show the meaning", "Another one"]) {
      await page.keyboard.press("Enter");
      assert.equal(await focused(), next);
    }
  }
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
  assert.ok((await top()) > 300);
  assert.deepEqual(await cut(), [], "whole lines where it stopped");
  /** What is seen at the end of a frame. Whoever leaves does so in the same moment, so that nothing moves in between. */
  const seen = (leave) =>
    page.locator("#all .scroll").evaluate(
      (box, leave) =>
        new Promise((ok) =>
          requestAnimationFrame(() => {
            const observer = new ResizeObserver(() => {
              observer.disconnect();
              ok([...box.querySelectorAll(".day")].map((e) => [e.innerText.slice(0, 20), Math.round(e.getBoundingClientRect().top - box.getBoundingClientRect().top)]).find(([, top]) => top > 90));
              if (leave) window.mounted.splice(0).forEach((view) => view.stop());
            });
            observer.observe(box);
          }),
        ),
      leave,
    );
  const was = await seen(true);
  await show([[1024, 700]], {}, ["year"]);
  assert.deepEqual(await seen(), was);
});

/** Leaves a form and comes back, on a slow computer that draws late: the line that was there, where it was, and where it is, at once and at rest. */
async function leave(form, start, after) {
  return page.evaluate(
    async ([form, part, start, after]) => {
      const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
      const box = document.querySelector("#there");
      const sheet = { id: "there", part, form };
      const mount = () => minna.get("form", form).mount(box, { sheet, w: 760, h: 640 });
      const all = () => [...box.querySelectorAll(".row, .entry, .line, .words li, .day, article")];
      const top = (e) => e.getBoundingClientRect().top - box.getBoundingClientRect().top;
      const seen = () => all().filter((e) => top(e) < 600 && top(e) + e.offsetHeight > 0);
      /** What one reads: what lies a third of the way down. */
      const line = () => seen().find((e) => top(e) + e.getBoundingClientRect().height > 0.3 * 640);
      /** Asks at the end of a frame, when all is in the place where it is painted. */
      const painted = (ask) =>
        new Promise((ok) =>
          requestAnimationFrame(() => {
            const observer = new ResizeObserver(() => (observer.disconnect(), ok(ask())));
            observer.observe(box);
          }),
        );
      box.view ??= mount();
      while (!(await painted(line))) await wait(20);
      if (start === "July") box.querySelector(".month[aria-label=July]").click();
      else box.querySelector(".scroll").scrollBy({ top: start, behavior: after < 1000 ? "smooth" : "instant" });
      await wait(after);
      let was;
      const go = () => {
        const e = line();
        if (!e) return; // not drawn yet
        was = { text: e.textContent, top: top(e), seen: seen().length };
        box.view.stop();
        box.replaceChildren();
        return true;
      };
      while (!(await painted(go)));
      await wait(50);
      box.view = mount();
      const off = () => Math.round(Math.min(9999, ...all().filter((e) => e.textContent === was.text).map((e) => Math.abs(top(e) - was.top))));
      // Nor may it be empty around it. One more or less may fit, since what is new is not filled in the middle of a scroll.
      const [first, missing] = await painted(() => [off(), was.seen - seen().length]);
      await wait(2500);
      return { text: was.text.slice(0, 30), was: Math.round(was.top), first, missing, off: await painted(off) };
    },
    [form, PARTS[form], start, after],
  );
}
for (const slow of [1, 6])
  test(`whoever comes back sees the same line in the same place, ${slow} times slower`, async () => {
    await start([1000, 1]);
    if (slow > 1) await page.evaluate(() => {
      const Real = IntersectionObserver;
      window.IntersectionObserver = class extends Real {
        constructor(tell, options) { super((all, eye) => setTimeout(() => tell(all, eye), 250), options); }
      };
    });
    await (await context.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: slow });
    const wrong = [];
    for (const form of Object.keys(PARTS)) {
      await page.evaluate(() => {
        document.querySelector("#there")?.remove();
        const box = document.createElement("section");
        box.id = "there";
        box.style.cssText = "position: fixed; z-index: 9; inset: 0 auto auto 0; width: 760px; height: 640px; background: var(--bg)";
        document.body.append(box);
      });
      // At rest far down, in the middle of a scroll, near the end, and right after a jump.
      for (const [start, after] of [[9000, 2000], [2500, 150], [1e6, 1500], ...(form === "year" ? [["July", 120], ["July", 2500]] : [])]) {
        const seen = await leave(form, start, after);
        if (seen.first > 3 || seen.off > 3 || seen.missing > 1) wrong.push(`${form} ${start} ${after}: ${JSON.stringify(seen)}`);
      }
      await page.evaluate(() => document.querySelector("#there").view.stop());
    }
    assert.deepEqual(wrong, []);
    // And on a page, when one goes to another one.
    await page.evaluate(() => (document.querySelector("#there").remove(), minna.go("part:diary")));
    await page.waitForTimeout(1500); // the page before it has gone
    await page.locator("section .month[aria-label=July]").click({ timeout: 30000 });
    await page.waitForTimeout(2500);
    const seen = () => page.locator("section .scroll:has(.day)").evaluate((box) => [...box.querySelectorAll(".day")].map((e) => [e.textContent, Math.round(e.getBoundingClientRect().top - box.getBoundingClientRect().top)]).find(([, top]) => top > 90));
    const was = await seen();
    await page.evaluate(() => minna.go("home"));
    await page.waitForTimeout(1500);
    await page.evaluate(() => minna.go("part:diary"));
    await page.waitForTimeout(2500);
    assert.deepEqual(await seen(), was);
    assert.deepEqual(errors, []);
  });

test("whoever leaves at the first step towards a whole line comes back to what was seen", async () => {
  await start([1000, 1]);
  const all = await page.evaluate(async (PARTS) => {
    // The page has moved a frame or more before it is told, as on a busy computer.
    addEventListener("scroll", (e) => {
      if (!e.isTrusted) return;
      e.stopImmediatePropagation();
      setTimeout(() => e.target.dispatchEvent(new Event("scroll")), 150);
    }, true);
    const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
    const box = document.createElement("section");
    box.style.cssText = "position: fixed; z-index: 9; inset: 0 auto auto 0; width: 760px; height: 640px; background: var(--bg)";
    document.body.append(box);
    const all = [];
    for (const form of ["year", "list", "index"])
      for (const from of [3000, 3013, 3029, 3041]) {
        const mount = () => minna.get("form", form).mount(box, { sheet: { id: `${form} ${from}`, part: PARTS[form], form }, w: 760, h: 640 });
        const places = () => new Map([...box.querySelectorAll("[data-place]")].map((e) => [e.dataset.place, e.getBoundingClientRect().top]).filter(([, top]) => top > 100 && top < 600));
        let view = mount();
        await wait(300);
        const scroll = box.querySelector(".scroll");
        let first;
        const by = scroll.scrollBy.bind(scroll);
        scroll.scrollBy = (to) => ((first ??= scroll.scrollTop), by(to));
        scroll.scrollTo({ top: from, behavior: "instant" });
        for (let i = 0; i < 90 && !(Math.abs(scroll.scrollTop - first) > 2); i++) await new Promise(requestAnimationFrame);
        await wait(0); // the frame has been painted
        const steps = Math.abs(scroll.scrollTop - first) > 2;
        const was = places();
        view.stop();
        box.replaceChildren();
        await wait(200);
        view = mount();
        await wait(700);
        const is = places();
        if (steps) all.push([`${form} ${from}`, Math.max(...[...was].filter(([id]) => is.has(id)).map(([id, top]) => Math.abs(is.get(id) - top)))]);
        view.stop();
        box.replaceChildren();
      }
    return all;
  }, PARTS);
  assert.ok(all.length > 3, `only ${all.length} went anywhere`);
  assert.deepEqual(all.filter(([, off]) => !(off <= 1.5)), []);
});

test("a sheet one comes back to is fitted at once, and just as it was", async () => {
  await start();
  await page.evaluate(() => {
    const { setProperty } = CSSStyleDeclaration.prototype;
    window.tried = 0;
    CSSStyleDeclaration.prototype.setProperty = function (name, ...how) {
      if (name === "--g") window.tried++;
      return setProperty.call(this, name, ...how);
    };
  });
  const look = async () => {
    await page.evaluate(() => (window.tried = 0));
    await show([[300, 300], [340, 260], [640, 300]], {}, ["newspaper", "list", "year"]);
    return page.evaluate(() => [window.tried, [...document.querySelectorAll("#all .trim, #all .trim *")].map((e) => Object.values(e.getBoundingClientRect().toJSON()).map(Math.round).join()).join(" ")]);
  };
  const [first, was] = await look();
  const [again, is] = await look();
  assert.ok(again < first / 2, `${first} sizes tried, then ${again}`);
  assert.equal(is, was);
});

test("folders far down are fitted like the first one, at any height", async () => {
  await start();
  const heights = [420, 470, 530, 590, 650, 710, 770, 830, 900];
  await show(heights.map((h) => [980, h]), {}, ["list"], { list: "rest" });
  assert.deepEqual(await cut(), []);
  await show(heights.map((h) => [400, h]), {}, ["list", "phrasebook"], { ...PARTS, list: "rest" });
  assert.deepEqual(await cut(), []);
  const uneven = await page.evaluate(() => [...document.querySelectorAll("#all .scroll")].filter((s) => s.scrollHeight > s.clientHeight + 1 && s.querySelector("[data-more]:not([hidden])")).length);
  assert.equal(uneven, 0, "notes say more only where all of them have room");
});

test("months are whole words, and named under the line at every width", async () => {
  await start();
  await show([640, 700, 727, 760, 800, 900].map((w) => [w, 372]), {}, ["year"]);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("#all > section")].filter((s) => !s.querySelector(".words")?.offsetHeight).map((s) => s.id)), []);
  await start([1, 1.5]);
  await show([[520, 640], [600, 670], [1024, 900]], {}, ["year"]);
  const broken = await page.evaluate(() => [...document.querySelectorAll("#all .month")].filter((e) => { const range = new Range(); range.selectNodeContents(e); return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1; }).length);
  assert.equal(broken, 0);
  await start();
  await show([[632, 311]], {}, ["year"]);
  const names = await page.evaluate(() => {
    const range = new Range();
    return [...document.querySelectorAll("#all .words span")].flatMap((e) => [...e.textContent.matchAll(/[\p{L}\u00AD]+/gu)].filter((m) => (range.setStart(e.firstChild, m.index), range.setEnd(e.firstChild, m.index + m[0].length), new Set([...range.getClientRects()].filter((r) => r.width > 2).map((r) => Math.round(r.top))).size > 1)).map((m) => m[0].replaceAll("\u00AD", "")));
  });
  assert.deepEqual(names.filter((n) => n.length < 9), [], "words with room are whole");
});

test("with Only these the year marks a month that is there, and a line never begins with a comma", async () => {
  await start([40, 1.5]);
  await show([[1024, 700], [390, 700]], {}, ["year"]);
  const commas = await page.evaluate(() => {
    const range = new Range();
    return [...document.querySelectorAll("#all .also")].flatMap((p) => [...p.childNodes].filter((n) => /,/.test(n.data ?? "")).map((n) => (range.selectNodeContents(n), range.getClientRects()[0]?.left - p.getBoundingClientRect().left))).filter((left) => left < 2).length;
  });
  assert.equal(commas, 0);
  await page.evaluate(() => {
    const some = minna.notes.of("diary").filter((n) => n.date.startsWith("2026-07"));
    minna.choose({ label: "July", notes: some.map((n) => n.id), from: "", only: true });
  });
  await page.waitForFunction(() => [...document.querySelectorAll("#all .month[aria-current]")].map((e) => e.getAttribute("aria-label")).join() === "July,July");
});

test("small sheets are filled, in any script and with the largest text", async () => {
  await start([6, 1.5, ODD]);
  await show([[150, 200], [200, 180]], {}, ["list"]);
  for (const box of ["150x200", "200x180"]) assert.ok((await page.locator(`#list-${box} button span`).evaluate((e) => parseFloat(getComputedStyle(e).fontSize))) >= 22, "a long word does not make it tiny");
  await show([[1024, 700]]);
  const wrong = await page.evaluate(() => {
    const walk = document.createTreeWalker(document.querySelector("#all"), NodeFilter.SHOW_TEXT);
    const found = [];
    while (walk.nextNode()) if (/\p{Script=Arabic}/u.test(walk.currentNode.data) && walk.currentNode.data.length > 1 && !walk.currentNode.parentElement.closest(".read") && getComputedStyle(walk.currentNode.parentElement).direction !== "rtl") found.push(walk.currentNode.parentElement.outerHTML.slice(0, 90));
    return found;
  });
  assert.deepEqual(wrong, []);
  await start([0, 1]);
  await show([[149, 200], [149, 330], [225, 180]], { size: 3 });
  assert.deepEqual(await cut(), []);
});

test("letters that get heavier are fitted again", async () => {
  await start([12, 6]);
  await show([600, 640, 680, 700].flatMap((h) => [[1024, h], [390, h]]), {}, ["phrasebook"]);
  await page.evaluate(() => minna.questions.know(Object.fromEntries(minna.questions.all.map((q, i) => [q.id, i % 3 ? 1 : 0.1]))));
  await page.waitForTimeout(400);
  assert.deepEqual(await cut(), []);
});

test("a phrase that goes leaves the others where they are", async () => {
  await start([40, 1.5]);
  await show([[1024, 700]], {}, ["phrasebook"]);
  const seen = () => page.locator("#all .scroll").evaluate((box) => ({ top: box.scrollTop, first: box.querySelector("section h3").innerText, there: [...box.querySelectorAll(".line")].find((e) => e.getBoundingClientRect().top > box.getBoundingClientRect().top + 60).innerText }));
  await page.locator("#all .scroll").evaluate((box) => box.scrollTo(0, 900));
  await page.waitForTimeout(500);
  const was = await seen();
  await page.evaluate(async () => {
    const all = minna.questions.all;
    minna.core.questions = async () => all.filter((q) => q.when).slice(1);
    minna.notes.apply({ notes: [], removed: [], renamed: [], files: [], stale: { questions: true } });
  });
  await page.waitForTimeout(500);
  const is = await seen();
  assert.equal(is.first, was.first);
  assert.equal(is.there, was.there);
});

test("the letters of the index are all in reach, in any language", async () => {
  await start([60, 1.5, [..."東京古喫茶店飲珈琲山川海空雨雪風花鳥月星朝昼夜春夏秋冬赤青白黒大小高低新旧長短男女子犬猫魚肉"].map((sign) => `${sign}について`)]);
  await show([[320, 362], [376, 376]], {}, ["index"]);
  for (const box of ["320x362", "376x376"]) {
    const nav = page.locator(`#index-${box} nav`);
    const { bottom, scrolls } = await nav.evaluate((e) => ({ bottom: e.getBoundingClientRect().bottom - e.closest("section[id]").getBoundingClientRect().bottom, scrolls: e.scrollHeight > e.clientHeight }));
    assert.ok(bottom < 1 && scrolls, `the letters end ${bottom} below ${box}`);
  }
  await page.locator("#index-320x362 nav button").first().focus();
  await page.keyboard.press("End");
  assert.ok(await page.evaluate(() => { const [a, b] = [document.activeElement, document.activeElement.parentElement].map((e) => e.getBoundingClientRect()); return a.bottom <= b.bottom + 1 && a.top > b.top; }));
});

test("nothing is said to be missing while it is on its way", async () => {
  context = await app.context();
  await context.addInitScript(() => {
    let real;
    Object.defineProperty(window, "minna", {
      get: () => real,
      set(minna) {
        for (const what of ["questions", "index"]) {
          const ask = minna.core[what].bind(minna.core);
          minna.core[what] = async () => (await new Promise((ok) => setTimeout(ok, 2500)), ask());
        }
        real = minna;
      },
    });
  });
  page = await context.newPage();
  await page.goto(app.url);
  await page.waitForFunction(() => window.minna && document.querySelector("section"));
  await show([[440, 480]], {}, ["phrasebook", "index"]);
  assert.match(await page.locator("#phrasebook-440x480").innerText(), /One moment/);
  assert.match(await page.locator("#index-440x480").innerText(), /One moment/);
  await page.waitForFunction(() => document.querySelector("#phrasebook-440x480 .hero") && document.querySelector("#index-440x480 .term"));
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

test("the links of a day in the year end before those of the next begin", async () => {
  await start();
  await show([[1052, 740], [900, 740]], {}, ["year"], { year: "lisbon" });
  const gaps = await page.evaluate(() => [...document.querySelectorAll("#all > section")].map((sheet) => {
    const all = [...sheet.querySelectorAll(".refs")].map((e) => e.getBoundingClientRect());
    return all.slice(1).map((r, i) => r.top - all[i].bottom);
  }));
  assert.ok(gaps.every((g) => g.length && g.every((gap) => gap >= 8)), JSON.stringify(gaps));
});

test("the year tells at most three news, each on a line of its own, under the month they came in", async () => {
  await start();
  await show([[1052, 740], [390, 700]], {}, ["year"], { year: undefined });
  const told = await page.evaluate(() => [...document.querySelectorAll("#all .news")].map((e) => {
    const all = [...e.querySelectorAll("button")].map((b) => b.getBoundingClientRect());
    return [e.closest("[data-month]").dataset.month, e.previousElementSibling.localName, all.length, all.every((r, i) => !i || (r.left === all[0].left && r.top >= all[i - 1].bottom))];
  }));
  assert.deepEqual(told, [["2026-12", "h2", 3, true], ["2026-12", "h2", 3, true]]);
});

test("in a small list a title has at most two lines, and what has the focus shows all of its ring", async () => {
  await start();
  await show([[340, 200], [340, 260], [500, 230]], {}, ["list"], { list: undefined });
  const all = await page.evaluate(() => [...document.querySelectorAll("#all .row")].filter((r) => r.clientHeight).map((r) => {
    r.focus({ focusVisible: true });
    const [box, ring, b] = [r.closest(".trim").getBoundingClientRect(), r.getBoundingClientRect(), r.querySelector("b")];
    return [b.clientHeight / parseFloat(getComputedStyle(b).lineHeight) < 2.2, getComputedStyle(r).outlineOffset, ring.top >= box.top - 1 && ring.left >= box.left - 1 && ring.right <= box.right + 1 && ring.bottom <= box.bottom + 1].join();
  }));
  assert.ok(all.length > 3, `${all.length} rows`);
  assert.deepEqual([...new Set(all)], ["true,-2px,true"]);
});

test("a picture in the newspaper is whole, lower or left out where the sheet ends, and never a sliver", async () => {
  await start();
  /** How much of each picture is seen, in its own pixels, and all of it. */
  const pictures = () => page.evaluate(() => [...document.querySelectorAll("#all .pic .place")].map((place) => {
    const [box, column] = [place.closest(".scroll"), place.closest("[data-column]")];
    const r = place.getBoundingClientRect();
    const scale = r.height / place.offsetHeight;
    const end = (e) => e.getBoundingClientRect().bottom - (parseFloat(e.style.clipPath.split(" ")[2]) || 0) * (e.getBoundingClientRect().height / e.offsetHeight);
    const seen = Math.max(0, Math.min(end(box), end(column), r.bottom) - Math.max(box.getBoundingClientRect().top, r.top)) / scale;
    const narrow = getComputedStyle(place.firstElementChild).maskSize === "contain";
    return { at: place.closest("section").id, seen: Math.round(seen), all: Math.round(r.height / scale), narrow };
  }));
  const kinds = new Set();
  for (const size of [1, 3])
    for (const w of [989, 700, 390]) {
      await show(Array.from({ length: 16 }, (_, i) => [w, 500 + i * 17]), { size }, ["newspaper"], { newspaper: "news" });
      const all = await pictures();
      assert.deepEqual(all.filter((p) => p.narrow || (p.seen > 1 && p.seen < p.all - 1)), [], `text ${size}, ${w} wide`);
      for (const p of all) kinds.add(p.seen > 1);
    }
  assert.equal(kinds.size, 2, "some are left out");
  await show([[989, 560]], { size: 1 }, ["newspaper"], { newspaper: "news" });
  for (let top = 40; top < 640; top += 40) {
    await page.locator("#all .scroll").evaluate((box, top) => box.scrollTo({ top, behavior: "instant" }), top);
    await page.waitForTimeout(700);
    const [p] = await pictures();
    assert.ok(p.seen <= 1 || p.seen >= 59, `${p.seen} of ${p.all} seen from ${top}`);
  }
});

test("a search fits only the sheets that have an answer, and no style is worked out from what a fitting hides", async () => {
  await start();
  const slow = await page.evaluate(() => {
    const all = (group) => [...group.cssRules].flatMap((rule) => [rule.selectorText ?? "", ...(rule.cssRules ? all(rule) : [])]);
    return [...document.styleSheets].flatMap(all).filter((rule) => rule.includes(":has(") && /\[hidden|data-(says|opt|more)/.test(rule));
  });
  assert.deepEqual(slow, []);
  await show([[340, 260]], {}, ["list", "newspaper", "year"], { list: "house", newspaper: "news", year: "diary" });
  const fitted = await page.evaluate(async () => {
    const put = CSSStyleDeclaration.prototype.setProperty;
    const count = {};
    let now;
    CSSStyleDeclaration.prototype.setProperty = function (name, value) {
      if (name === "--g") for (const box of document.querySelectorAll("#all .trim")) if (box.style === this) (count[now] ??= new Set()).add(box.closest("section").id.split("-")[0]);
      return put.call(this, name, value);
    };
    const house = minna.notes.of("house");
    const pick = async (name, notes) => {
      now = name;
      minna.app.pick = { label: name, notes, from: "" };
      await new Promise((ok) => setTimeout(ok, 300));
    };
    await pick("elsewhere", ["nowhere.md"]);
    await pick("in the house", [house.at(-1).id]);
    await pick("there still", [house.at(-1).id, "nowhere.md"]);
    CSSStyleDeclaration.prototype.setProperty = put;
    return Object.fromEntries(Object.entries(count).map(([name, forms]) => [name, [...forms]]));
  });
  assert.deepEqual(fitted, { "in the house": ["list"] });
});

test("a new size of text is there before the forms are fitted to it", async () => {
  await start();
  for (const height of [760, 844]) {
    await page.setViewportSize({ width: 390, height });
    for (const size of [1, 3, 2, 0, 3]) {
      await page.evaluate((size) => minna.change("A look", (draft) => (draft.look.size = size)), size);
      await page.waitForTimeout(400);
      const cut = await page.evaluate(() => [...document.querySelectorAll("[data-leaf] .trim")].flatMap((box) => [...box.querySelectorAll("h2, h3, p")].filter((e) => e.offsetHeight && e.getBoundingClientRect().bottom > box.getBoundingClientRect().bottom + 3).map((e) => e.textContent)));
      assert.deepEqual(cut, [], `size ${size}, ${height} high`);
    }
  }
});

test("larger text begins where the heading of its sheet does", async () => {
  await start();
  await page.evaluate(() => minna.change("A look", (draft) => (draft.look.size = 3)));
  await page.waitForTimeout(600);
  const off = await page.evaluate(() => [...document.querySelectorAll("[data-leaf]")].flatMap((sheet) => {
    const [head, text] = [sheet.querySelector("h2"), sheet.querySelector(".row b, .form h2 button, .when")];
    return head && text ? [Math.round(text.getBoundingClientRect().left - head.getBoundingClientRect().left)] : [];
  }));
  assert.ok(off.length > 2 && off.every((o) => Math.abs(o) <= 1), JSON.stringify(off));
});

test("in the year no line is cut under the months, nor in the names below them", async () => {
  await start([12, 6]);
  await show([[1024, 700], [520, 640]], {}, ["year"]);
  /** How far it is scrolled, of how much, and the lines that are cut. */
  const cutIn = (box) =>
    box.evaluate((box) => {
      const top = box.querySelector("[data-over]").getBoundingClientRect().bottom;
      const range = new Range();
      const texts = [...box.querySelectorAll("section *")].flatMap((e) => [...e.childNodes]).filter((n) => n.nodeType === 3 && n.data.trim());
      const lines = texts.flatMap((n) => (range.selectNodeContents(n), [...range.getClientRects()].map((r) => ({ text: n.data.slice(0, 30), top: r.top - top, height: r.height }))));
      return { at: box.scrollTop, of: box.scrollHeight - box.clientHeight, cut: lines.filter((l) => l.top + l.height * 0.25 < 0 && l.top + l.height * 0.75 > 0) };
    });
  for (const sheet of ["1024x700", "520x640"]) {
    const box = page.locator(`#year-${sheet} .scroll`);
    for (const to of [430, 777, 1103, 1391, 1750, 2222]) {
      await box.evaluate((box, to) => box.scrollTo({ top: to, behavior: "instant" }), to);
      await page.waitForTimeout(700);
      const soon = await cutIn(box);
      if (!soon.cut.length) continue;
      // A busy computer comes to rest later. A line that stays cut is a fault.
      await page.waitForTimeout(2000);
      const later = await cutIn(box);
      const said = `${sheet} at ${to}: ${JSON.stringify({ soon, later })}`;
      console.log(said);
      assert.equal(later.cut.length, 0, said);
    }
  }
  await start();
  await show([[707, 231], [707, 273], [640, 250], [800, 262]], { size: 3, dense: 2 }, ["year"]);
  assert.deepEqual(await cut(), []);
});

test("the colour of a day leaves the name of its month whole", async () => {
  await start([40, 1.5]);
  await show([[520, 640], [1024, 700]], {}, ["year"]);
  for (const box of ["520x640", "1024x700"]) {
    const name = page.locator(`#year-${box} [data-month="2026-07"] h2`);
    await page.locator(`#year-${box} [data-month="2026-07"]`).evaluate((e) => e.scrollIntoView());
    await name.waitFor();
    await name.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(500);
    const letters = async () => {
      const { x, y, width, height } = await name.boundingBox();
      const png = (await page.screenshot({ clip: { x, y, width, height: height + 4 } })).toString("base64");
      return page.evaluate(async (png) => {
        const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))]));
        const pen = new OffscreenCanvas(image.width, image.height).getContext("2d");
        pen.drawImage(image, 0, 0);
        return pen.getImageData(0, 0, image.width, image.height).data.filter((v, i, all) => i % 4 === 0 && v < 90 && all[i + 1] < 90 && all[i + 2] < 110).length;
      }, png);
    };
    const was = await letters();
    await page.evaluate(() => minna.app.pick = { label: "July", from: "", notes: minna.notes.of("diary").filter((n) => n.date.startsWith("2026-07")).map((n) => n.id) });
    await page.waitForTimeout(500);
    const is = await letters();
    assert.ok(was > 100 && is >= was, `${box}: ${is} of ${was} dots are left`);
    await page.evaluate(() => (minna.app.pick = null));
    await page.waitForTimeout(300);
  }
});

test("an empty sheet can be read at any size of text", async () => {
  await start([0, 1]);
  await show([[149, 200], [240, 160], [150, 240], [300, 240]], { size: 3 });
  const small = await page.evaluate(() => [...document.querySelectorAll("#all .empty :is(h2, .btn)")].filter((e) => e.checkVisibility()).flatMap((e) => {
    const style = getComputedStyle(e);
    const size = parseFloat(style.fontSize) * e.currentCSSZoom;
    const lines = Math.round((e.offsetHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) / parseFloat(style.lineHeight));
    return size < 16 || (e.matches(".btn") && lines > 1) ? [`${e.closest("section").id} ${e.tagName} ${size} px, ${lines} lines`] : [];
  }));
  assert.deepEqual(small, []);
  assert.deepEqual(await cut(), []);
});

test("a list does not repeat the note beside it, and says where in it one is", async () => {
  await start([6, 3]);
  await show([[1024, 700], [440, 480]], {}, ["list"]);
  assert.equal(await page.locator("#list-1024x700 .list .more:visible").count(), 0);
  await start([200, 1]);
  await show([[1024, 700]], {}, ["list", "index", "phrasebook"]);
  for (const form of ["list", "index", "phrasebook"]) {
    const row = page.locator(`#${form}-1024x700 [role=list] [role=listitem]`).nth(2);
    assert.equal(await row.getAttribute("aria-posinset"), "3", form);
    assert.ok(Number(await row.getAttribute("aria-setsize")) > 30, form);
  }
});

test("the letters of the index have room at any height", async () => {
  await start([12, 1.5]);
  await show([362, 400, 440, 480, 700].map((h) => [400, h]), {}, ["index"]);
  const near = await page.evaluate(() => [...document.querySelectorAll("#all nav")].flatMap((nav) => {
    const tops = [...nav.children].map((e) => e.getBoundingClientRect().top);
    const least = Math.min(...tops.slice(1).map((y, i) => y - tops[i]));
    return least < 16 ? [`${nav.closest("section[id]").id}: ${least} px`] : [];
  }));
  assert.deepEqual(near, []);
});

test("the place is kept when notes above go, after Only these, and when the width changes at once", async () => {
  await start([200, 1.5]);
  await show([[400, 700], [1024, 700]], {}, ["list", "index"]);
  const seen = (box) => box.evaluate((box) => {
    const { top } = box.getBoundingClientRect();
    const e = [...box.querySelectorAll("[data-note]")].find((e) => e.getBoundingClientRect().top > top + 150);
    return [e.dataset.note, Math.round(e.getBoundingClientRect().top - top)];
  });
  const away = (box, [id]) => box.evaluate((box, id) => {
    const e = [...box.querySelectorAll("[data-note]")].filter((e) => e.dataset.note === id).map((e) => Math.round(e.getBoundingClientRect().top - box.getBoundingClientRect().top));
    return e[0] ?? "gone";
  }, id);
  const same = async (box, was, what) => {
    const is = await away(box, was);
    assert.ok(Math.abs(is - was[1]) < 40, `${what}: from ${was[1]} to ${is}`);
  };
  const list = page.locator("#list-400x700 .scroll");
  await list.evaluate((box) => box.scrollTo({ top: 5000, behavior: "instant" }));
  await page.waitForTimeout(600);
  let was = await seen(list);
  await page.evaluate(() => (minna.app.pick = { label: "Some", from: "", only: true, notes: minna.notes.of("house").slice(0, 3).map((n) => n.id) }));
  await page.waitForTimeout(600);
  await page.evaluate(() => (minna.app.pick = { ...minna.app.pick, only: false }));
  await page.waitForTimeout(700);
  await same(list, was, "after Only these");
  await page.evaluate(() => (minna.app.pick = null));
  await page.waitForTimeout(300);
  was = await seen(list);
  await page.evaluate(() => minna.notes.apply({ notes: [], removed: minna.notes.of("house").slice(0, 3).map((n) => n.id), renamed: [], files: [], stale: {} }));
  await page.waitForTimeout(700);
  await same(list, was, "when three have gone");
  await show([[1024, 700]], {}, ["index"]);
  const index = page.locator("#index-1024x700 .scroll");
  await index.evaluate((box) => box.scrollTo({ top: 1500, behavior: "instant" }));
  await page.waitForTimeout(600);
  was = await seen(index);
  await page.evaluate(() => {
    const at = window.mounted.at(-1);
    document.querySelector("#index-1024x700").style.width = "560px";
    at.update({ sheet: { id: "index-1024x700", part: "rest", form: "index" }, w: 560, h: 658 });
  });
  await page.waitForTimeout(900);
  await same(index, was, "in the index at another width");

  // In the index a note stands under several words.
  await start();
  await show([[520, 480]], {}, ["index"]);
  const words = page.locator("#index-520x480 .scroll");
  const word = () => words.evaluate((box) => [...box.querySelectorAll(".term")].find((e) => e.getBoundingClientRect().top > box.getBoundingClientRect().top + 100)?.innerText);
  for (const to of [500, 900, 1300]) {
    await words.evaluate((box, to) => box.scrollTo({ top: to, behavior: "instant" }), to);
    await page.waitForTimeout(700);
    const last = await word();
    await show([[520, 480]], {}, ["index"]);
    assert.equal(await word(), last, `back at ${to}`);
  }
});

test("one note alone is shown as a note, with its own date and lines one can read", async () => {
  await start([1, 1]);
  await show([[1400, 900], [390, 700]], {}, ["list"]);
  assert.deepEqual(await cut(), []);
  assert.equal(await page.locator("#all .np").count(), 0, "a list is no newspaper");
  const note = page.locator("#list-1400x900 .read");
  assert.match(await note.innerText(), /22 December 2026/);
  assert.ok((await note.locator("article p").first().boundingBox()).width <= 680);
});

test("all lists have one size of text and one gap, and a long title is shortened before a note is left out", async () => {
  await start([12, 1.5]);
  await show([[340, 200], [340, 330], [420, 260], [500, 420], [690, 900], [1400, 900]], {}, ["list"], { list: "house" });
  const rows = await page.evaluate(() => [...document.querySelectorAll("#all .row")].filter((r) => r.clientHeight).map((r) => {
    const [row, b] = [getComputedStyle(r), getComputedStyle(r.querySelector("b"))];
    return [b.fontSize, row.paddingTop, row.paddingBottom, Math.round((r.getBoundingClientRect().width / r.offsetWidth) * 100)].join();
  }));
  assert.ok(rows.length > 20, `${rows.length} rows`);
  assert.equal(new Set(rows).size, 1, [...new Set(rows)].join(" "));
  // Whatever is left out would not fit with one line for each title.
  const room = await page.evaluate(() => [...document.querySelectorAll("#all .trim")].filter((box) => box.querySelector(".row[hidden]")).map((box) => {
    const shown = [...box.querySelectorAll(".row:not([hidden])")];
    for (const e of [...shown, box.querySelector(".row[hidden]")]) (e.dataset.tight = "", e.hidden = false);
    return box.scrollHeight > box.clientHeight + 1;
  }));
  assert.ok(room.length > 1 && room.every(Boolean), room.join());
});

test("long titles take at most three lines of the year, never a hyphen, and the days are kept", async () => {
  await start([12, 4]);
  await show([[640, 420], [700, 330], [900, 420], [1000, 380]], {}, ["year"]);
  const all = await page.evaluate(() => [...document.querySelectorAll("#all > section")].map((s) => {
    const seen = (what) => [...s.querySelectorAll(what)].filter((e) => e.clientHeight);
    const lines = seen(".words span, .short strong").map((e) => e.clientHeight / parseFloat(getComputedStyle(e).lineHeight));
    return { id: s.id, days: seen(".short").length, lines: Math.max(...lines), hyphen: seen(".words span").some((e) => e.textContent.includes("\u00ad")) };
  }));
  assert.deepEqual(all.filter((s) => !s.days || s.lines > 3.3 || s.hyphen), []);
});

test("in the year each dot lies in the middle of the line", async () => {
  await start();
  await show([[1000, 900], [600, 900]], {}, ["year"]);
  const off = await page.evaluate(() => [...document.querySelectorAll("#all .day")].map((day) => {
    const middle = (e) => {
      const s = getComputedStyle(e, "::before");
      const wide = s.boxSizing === "border-box" ? 0 : parseFloat(s.borderLeftWidth) + parseFloat(s.borderRightWidth);
      return e.offsetLeft + parseFloat(s.left) + (parseFloat(s.width) + wide) / 2;
    };
    const section = day.closest("section");
    return middle(day) - (day.offsetParent === section ? 0 : section.offsetLeft) - (middle(section) - section.offsetLeft);
  }));
  assert.ok(off.length > 5 && off.every((d) => Math.abs(d) <= 0.5), off.join());
});

test("in the newspaper a heading and a rule go with their first story, or not at all", async () => {
  await start();
  await show(Array.from({ length: 24 }, (_, i) => [989, 480 + i * 17]), {}, ["newspaper"]);
  const wrong = await page.evaluate(() => [...document.querySelectorAll("#all .side")].flatMap((side) => {
    const box = side.closest(".scroll").getBoundingClientRect();
    const end = Math.min(box.bottom, side.getBoundingClientRect().bottom - (parseFloat(side.style.clipPath.split(" ")[2]) || 0) * (side.getBoundingClientRect().height / side.offsetHeight));
    const heads = [...side.querySelectorAll("h3")].map((e) => [e, e.getBoundingClientRect()]).filter(([, r]) => r.top < end - 1);
    const [last, r] = heads.at(-1);
    return r.bottom > end + 1 || last.matches(".earlier") ? [`${side.closest("section").id}: ${last.innerText}`] : [];
  }));
  assert.deepEqual(wrong, []);
});

test("a note of one line is said once in every form", async () => {
  await start();
  await page.evaluate(() => Promise.all(["Diary", "News", "The house"].map((folder) => minna.core.create(folder, "---\ndate: 2026-12-24\n---\nWalked in the snow"))));
  await page.waitForFunction(() => minna.notes.all.filter((n) => n.title === "Walked in the snow").length === 3);
  await show([[1000, 900], [640, 420], [390, 700]], {}, ["year", "newspaper", "list"]);
  const twice = await page.evaluate(() => [...document.querySelectorAll("#all [data-note], #all article, #all .lead")].filter((e) => e.innerText.split("Walked in the snow").length > 2).map((e) => e.closest("section").id));
  assert.deepEqual(twice, []);
  assert.match(await page.locator("#year-1000x900").innerText(), /Walked in the snow/);
});

test("the first step of a pull is as quick as the others", async () => {
  await start([12, 1.5]);
  await show([[1024, 700]]);
  const quick = await page.evaluate(async () => {
    const forms = ["newspaper", "phrasebook", "year", "list", "index"];
    const parts = { newspaper: "news", phrasebook: "italian", year: "diary", list: "house", index: "rest" };
    const sheets = forms.map((form) => ({ id: `${form}-1024x700`, part: parts[form], form }));
    const size = (w, h) => window.mounted.forEach((view, i) => view.update({ sheet: sheets[i], w, h }));
    size(1024, 658);
    await new Promise((ok) => setTimeout(ok, 600));
    size(1016, 652);
    await Promise.resolve();
    return forms.filter((form) => !document.querySelector(`#${form}-1024x700 .text`)?.style.getPropertyValue("--wrap"));
  });
  assert.deepEqual(quick, []);
});

test("a narrow sheet cuts nothing at its side", async () => {
  await start([1, 1]);
  await show([[140, 300], [140, 420], [150, 300], [170, 360]], { dense: 2 });
  assert.deepEqual(await cut(), []);
});

test("what is far away is let go, and the place is kept", async () => {
  await start([400, 1.5]);
  await show([[1024, 700]], {}, ["year", "list", "phrasebook"]);
  for (const form of ["year", "list", "phrasebook"]) {
    const box = page.locator(`#${form}-1024x700 .scroll`).first();
    const count = () => box.evaluate((e) => e.querySelectorAll("*").length);
    const few = await count();
    let most = 0;
    let end = false;
    while (!end) {
      end = await box.evaluate((e) => (e.scrollBy({ top: 1500, behavior: "instant" }), e.scrollTop + e.clientHeight > e.scrollHeight - 3));
      await page.waitForTimeout(60);
      most = Math.max(most, await count());
    }
    assert.ok(most < few * 4 + 600, `${form}: ${few} elements at first and ${most} after scrolling`);
    await box.evaluate((e) => e.scrollTo({ top: 0, behavior: "instant" }));
    await page.waitForTimeout(1500); // at rest, also on a slow computer
    assert.deepEqual(await cut(), []);
  }
});

test("five thousand notes: only what is near is drawn, whatever is chosen, and End leads to the last", async () => {
  await start([1000, 1]);
  await show([[1000, 700]]);
  for (const form of Object.keys(PARTS)) {
    const box = page.locator(`#${form}-1000x700 .scroll`).first();
    const count = () => box.evaluate((e) => e.querySelectorAll("*").length);
    const few = await count();
    assert.ok(few < 1000, `${form}: ${few} elements`);
    await box.evaluate((e) => e.querySelector(".text button[tabindex='0']").focus());
    await page.keyboard.press("End");
    await page.waitForTimeout(900);
    const [left, last] = await box.evaluate((e) => [e.scrollHeight - e.scrollTop - e.clientHeight, [...e.querySelectorAll("button:not(:disabled)")].findLast((b) => b.offsetParent) === document.activeElement]);
    assert.ok(left < 160 && last, `${form}: End stops ${left} from the end, at the last: ${last}`);
    await page.keyboard.press("Home");
    await page.waitForTimeout(700);
    assert.ok((await box.evaluate((e) => e.scrollTop)) < 5, `${form}: Home`);
    for (const only of [false, true]) {
      await page.evaluate((only) => (minna.app.pick = { label: "All", notes: minna.notes.all.map((n) => n.id), from: "elsewhere", only }), only);
      await page.waitForTimeout(400);
      assert.ok((await count()) < few * 2 + 600, `${form}: ${few} elements, and ${await count()} with everything chosen`);
    }
    await page.evaluate(() => (minna.app.pick = null));
    await page.waitForTimeout(300);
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
  const together = await page.evaluate(async (PARTS) => {
    const [forms, was] = [Object.entries(PARTS), []];
    const all = forms.map(([form, part]) => {
      const box = document.createElement("section");
      box.style.cssText = "position: fixed; left: 0; top: 0; width: 620px; height: 420px; background: var(--bg)";
      document.body.append(box);
      const props = { sheet: { id: `speed-${form}`, part, form }, w: 620, h: 420 };
      return { box, props, view: minna.get("form", form).mount(box, props) };
    });
    await new Promise((ok) => setTimeout(ok, 800));
    for (let i = 0; i < 40; i++) {
      await new Promise((ok) => requestAnimationFrame(ok));
      const at = performance.now();
      for (const { box, props, view } of all) ((box.style.width = `${620 - i * 5}px`), view.update({ ...props, w: 620 - i * 5 }));
      await Promise.resolve();
      void document.body.offsetHeight;
      was.push(performance.now() - at);
    }
    was.sort((a, b) => a - b);
    for (const { box, view } of all) (view.stop(), box.remove());
    return { step: +was[20].toFixed(1), slowest: +was[38].toFixed(1) };
  }, PARTS);
  console.log("five sheets at once:", together);
  console.log("ms to show, ms for a step of a pulled border (middle and 39th of 40), and elements:", times);
  for (const [form, { elements }] of Object.entries(times)) assert.ok(elements < 1500, `${form} draws only what is near`);
});
