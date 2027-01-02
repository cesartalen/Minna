import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors;
beforeEach(async () => {
  context = await app.context();
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(app.url);
  await page.locator("[data-leaf]").first().waitFor();
  await page.evaluate(() => minna.allow("flashcards", "")); // off until somebody wants it
});
afterEach(async () => {
  await context.close();
  assert.deepEqual(errors, []);
});

const quiz = (part) => page.evaluate((part) => minna.run("quiz", part), part);
const guess = () => page.getByRole("textbox", { name: "Your guess" });
const heading = () => page.locator(".quiz h1").innerText();
const focused = () => page.evaluate(() => document.activeElement.getAttribute("aria-label") ?? document.activeElement.textContent.trim());
const log = () => page.evaluate(() => JSON.parse(localStorage[Object.keys(localStorage)[0]]).log.flashcards.map((e) => e.data.ok));

test("a round with nothing but the keyboard, and where it leads back to", async () => {
  await page.evaluate(() => minna.go("lisbon"));
  await page.getByRole("button", { name: "Settings" }).focus();
  await quiz();
  await guess().waitFor();
  for (const key of ["2", "1", "2", "Enter", "1"]) {
    await page.waitForFunction(() => document.activeElement.matches(".quiz input"));
    await page.waitForTimeout(420); // a digit pressed twice is not the beginning of a guess
    const before = await heading();
    await page.keyboard.type("n 1 2");
    assert.equal(await guess().inputValue(), "n 1 2", "letters and digits belong to the guess");
    await page.keyboard.press("Enter");
    await page.getByText("You wrote “n 1 2”").waitFor();
    assert.equal(await focused(), "Knew it");
    await page.waitForTimeout(260); // two presses in one go do not answer
    await page.keyboard.press(key);
    await page.waitForFunction((before) => document.querySelector(".quiz h1").innerText !== before, before);
  }
  assert.equal(await heading(), "Three of five.");
  assert.ok(await page.getByText("the tide :: la marea").isVisible(), "how a question is made is said also when there are some");
  const [done, more] = [await page.getByRole("button", { name: "Done" }).boundingBox(), await page.getByRole("button", { name: "Five more" }).boundingBox()];
  assert.ok(done.x > more.x, "what leads on is to the right, as in the questions");
  const waits = await page.locator(".quiz li span").allInnerTexts();
  assert.deepEqual(waits.map((w) => /(Tomorrow|In 5 days)\.$/.exec(w)?.[1]), ["In 5 days", "Tomorrow", "In 5 days", "In 5 days", "Tomorrow"]);
  assert.deepEqual(await log(), [true, false, true, true, false]);
  assert.equal(await focused(), "Done");
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => minna.app.page), "lisbon");
});

test("an unfinished round survives a reload, with the guess and the shown answer", async () => {
  await quiz("italian");
  await guess().waitFor();
  await page.keyboard.press("Enter");
  await page.keyboard.press("2");
  await page.getByText("Question 2 of 5, from Italian").waitFor();
  await page.keyboard.type("perhaps");
  const asked = await heading();
  await page.reload();
  await guess().waitFor();
  assert.deepEqual([await heading(), await guess().inputValue(), await focused()], [asked, "perhaps", "Your guess"]);
  await page.waitForTimeout(260); // a press just after a question has come is not meant for it
  await page.keyboard.press("Enter");
  await page.reload();
  await page.getByText("You wrote “perhaps”").waitFor();
  assert.deepEqual(await log(), [true]);
});

test("what has been answered rests, and is known from the log after a reload", async () => {
  await quiz("house");
  for (let i = 0; i < 4; i++) {
    await guess().waitFor();
    await page.waitForTimeout(260);
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Knew it" }).click();
  }
  const known = () => page.evaluate(() => Object.values(minna.questions.known).filter((k) => k > 0).length);
  await page.waitForFunction(() => Object.keys(minna.questions.known).length === 4);
  const more = page.getByRole("button", { name: /more$/ });
  while (await guess().isVisible()) {
    await page.waitForTimeout(260);
    await page.keyboard.press("Enter");
    await page.keyboard.press("2");
    await page.waitForTimeout(80);
  }
  assert.equal(await heading(), "All of them.");
  assert.equal(await more.count(), 0, "no more than there is");
  const count = await known();
  await page.reload();
  await page.getByRole("heading", { name: "All of them." }).waitFor();
  await page.waitForFunction((count) => Object.keys(minna.questions.known).length === count, count);
  await page.getByRole("button", { name: "Done" }).click();
  await quiz("house");
  await page.getByRole("heading", { name: "Nothing to ask today." }).waitFor();
  await page.getByText(`${count} questions rest. The next one comes back in 5 days`).waitFor();
});

test("a part without questions says how to make one", async () => {
  await quiz("news");
  await page.getByRole("heading", { name: "No questions yet." }).waitFor();
  assert.equal(await focused(), "Done");
});

test("turned off it leaves nothing, and turned on again it remembers", async () => {
  await quiz();
  await guess().waitFor();
  await page.keyboard.press("Enter");
  await page.keyboard.press("2");
  await page.getByText("Question 2 of 5").waitFor();
  await page.evaluate(() => minna.deny("flashcards"));
  await page.locator(".quiz").waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => minna.get("command", "quiz")), undefined);
  assert.deepEqual(await page.evaluate(() => minna.questions.known), {}, "nor what it knew");
  await page.evaluate(() => minna.allow("flashcards", ""));
  await page.getByText("Question 2 of 5").waitFor();
});

/** A sheet with questions on a page among others. */
const beside = (...sheets) => page.evaluate((sheets) => {
  minna.go("lisbon");
  minna.changePage("Sheets", (p) => {
    p.layout = "tidy";
    const kids = sheets.map((s, i) => ({ t: "leaf", id: `q${i}`, on: 0, tabs: [{ id: `s${i}`, form: "quiz", ...s }] }));
    p.root = { t: "row", size: kids.map(() => 1 / kids.length), kids };
  });
}, sheets);
const nth = (i) => page.locator(`[data-leaf="q${i}"]`);
const entries = () => page.evaluate(() => JSON.parse(localStorage[Object.keys(localStorage)[0]]).log?.flashcards?.map((e) => e.data) ?? []);

/** As when the note it stands in has been removed. */
const without = (id) => page.evaluate((id) => {
  const round = minna.app.remembered["flashcards/rounds"][""];
  minna.remember("flashcards/rounds", { "": { ...round, ids: round.ids.filter((x) => x !== id) } });
}, id);

test("the answer is never larger than the question, stays inside its margins and leaves the buttons alone", async () => {
  await quiz();
  for (let i = 1; i <= 5; i++) {
    await page.getByText(`Question ${i} of 5`).waitFor();
    await page.getByRole("button", { name: "Show the answer" }).click();
    for (const [width, height] of [[1920, 1080], [1280, 800], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(200);
      const at = await page.evaluate(() => {
        const size = (e) => parseFloat(getComputedStyle(e).fontSize);
        const [question, answer, reply] = [".quiz h1", ".answer .big", ".reply"].map((e) => document.querySelector(e));
        const range = new Range();
        range.selectNodeContents(answer);
        return {
          question: size(question), answer: size(answer), over: range.getBoundingClientRect().right - answer.parentElement.getBoundingClientRect().right,
          room: reply.querySelector(".acts").getBoundingClientRect().top - (reply.querySelector(".source") ?? answer).getBoundingClientRect().bottom,
        };
      });
      assert.ok(at.answer <= at.question && at.over <= 0 && at.room >= 10, `question ${i} at ${width}: ${JSON.stringify(at)}`);
    }
    await page.getByRole("button", { name: "Knew it" }).click();
  }
});

test("a double click turns the question over, and answers nothing", async () => {
  await quiz();
  const { x, y, width, height } = await page.getByRole("button", { name: "Show the answer" }).boundingBox();
  const asked = await heading();
  await page.mouse.dblclick(x + width / 2, y + height / 2);
  await page.getByRole("button", { name: "Didn't" }).waitFor();
  await page.waitForTimeout(300);
  assert.deepEqual([await heading(), await entries()], [asked, []]);
  await page.getByRole("button", { name: "Didn't" }).dblclick();
  await page.getByText("Question 2 of 5").waitFor();
  await page.waitForTimeout(100);
  assert.equal(await guess().count(), 1, "nor is the next one turned over");
  assert.equal((await entries()).length, 1);
});

test("a wrong press is corrected with a new entry", async () => {
  await quiz();
  await guess().waitFor();
  const first = await heading();
  await page.keyboard.press("Enter");
  // Twice in one go, however busy the computer is: the page's clock stands still in between.
  await page.evaluate(() => { const at = performance.now(); performance.now = () => at; });
  await page.keyboard.press("1");
  await page.getByText("Question 2 of 5").waitFor();
  await page.keyboard.press("1");
  assert.equal(await guess().inputValue(), "");
  await page.evaluate(() => void delete performance.now);
  await page.getByRole("button", { name: "Change the last answer" }).click();
  assert.equal(await heading(), first);
  await page.waitForTimeout(260);
  await page.keyboard.press("2");
  await page.getByText("Question 2 of 5").waitFor();
  const [one, two] = await entries();
  assert.deepEqual([one, two], [{ q: one.q, ok: false }, { q: one.q, ok: true, instead: 1 }]);
  await page.reload();
  await page.getByText("Question 2 of 5").waitFor();
  assert.ok((await page.evaluate(() => Object.values(minna.questions.known)))[0] > 0);
});

test("a question that goes away takes its guess and its answer along", async () => {
  await quiz();
  await guess().waitFor();
  await page.keyboard.type("mine");
  await page.keyboard.press("Enter");
  await page.getByText("You wrote “mine”").waitFor();
  const asked = await heading();
  await without(await page.evaluate((front) => minna.questions.all.find((q) => q.front === front).id, asked));
  await page.waitForFunction((asked) => document.querySelector(".quiz h1").innerText !== asked, asked);
  assert.deepEqual([await guess().inputValue(), await page.getByRole("button", { name: "Knew it" }).count()], ["", 0]);
});

test("an answer that is being saved belongs to the question it was given to", async () => {
  await quiz();
  await guess().waitFor();
  await page.keyboard.press("Enter");
  const [id, next] = await page.evaluate(() => {
    const { core } = minna, was = core.logAppend;
    core.logAppend = async (...a) => { await new Promise((ok) => (window.saves = ok)); return was(...a); };
    return minna.app.remembered["flashcards/rounds"][""].ids;
  });
  await page.keyboard.press("2");
  await page.waitForFunction(() => window.saves);
  await without(id);
  await page.evaluate(() => window.saves());
  await page.getByText("Question 1 of 4").waitFor();
  await page.waitForTimeout(100);
  assert.deepEqual([await entries(), await guess().count()], [[{ q: id, ok: true }], 1]);
  assert.ok(next !== id);
});

test("two quizzes on a page take turns, and neither takes the focus by itself", async () => {
  await beside({ part: "italian" }, {});
  await nth(0).getByRole("textbox").waitFor();
  await nth(1).getByRole("textbox").waitFor();
  assert.equal(await page.evaluate(() => !!document.activeElement.closest(".quiz")), false);
  const all = await page.evaluate(() => minna.app.remembered["flashcards/rounds"] ?? null);
  assert.equal(all, null, "looking keeps nothing");
  // Both have begun, and now one answers what the other was going to ask.
  await nth(1).getByRole("textbox").fill("x");
  await nth(0).getByRole("textbox").fill("y");
  const { "": general, italian } = await page.evaluate(() => minna.app.remembered["flashcards/rounds"]);
  const both = general.ids.filter((id) => italian.ids.includes(id));
  assert.ok(both.length, "they share a question");
  const front = await page.evaluate((id) => minna.questions.all.find((q) => q.id === id).front, both[0]);
  for (let i = 0; i < 5 && (await nth(0).locator("h1").innerText()) !== front; i++) {
    await nth(0).getByRole("button", { name: "Show the answer" }).click();
    await page.waitForTimeout(260);
    await nth(0).getByRole("button", { name: "Knew it" }).click();
    await page.waitForTimeout(260);
  }
  await nth(0).getByRole("button", { name: "Show the answer" }).click();
  await page.waitForTimeout(260);
  await nth(0).getByRole("button", { name: "Knew it" }).click();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => document.activeElement.closest("[data-leaf]").dataset.leaf), "q0", "the focus stays where one answers");
  const seen = [];
  for (let i = 0; i < 5 && (await nth(1).getByRole("textbox").count()); i++) {
    seen.push(await nth(1).locator("h1").innerText());
    await nth(1).getByRole("button", { name: "Show the answer" }).click();
    await page.waitForTimeout(260);
    await nth(1).getByRole("button", { name: "Knew it" }).click();
    await page.waitForTimeout(260);
  }
  assert.ok(!seen.includes(front), front);
  const said = (await entries()).map((e) => e.q);
  assert.equal(new Set(said).size, said.length, "nothing is asked twice");
});

test("a new day comes also to a window that is never left", async () => {
  await page.clock.install();
  await page.reload();
  await page.locator("[data-leaf]").first().waitFor();
  const waits = () => page.evaluate(() => minna.get("form", "quiz").waits());
  await quiz("italian");
  await page.locator(".quiz h1").waitFor();
  assert.equal(await waits(), 0, "what is new does not wait");
  while (await guess().count()) {
    await page.keyboard.press("Enter");
    await page.clock.runFor(300);
    await page.waitForTimeout(120);
    await page.keyboard.press("1");
    await page.clock.runFor(500);
    await page.waitForTimeout(120);
  }
  await page.getByText("That is it for now").waitFor();
  assert.equal(await waits(), 0);
  await page.clock.fastForward("25:00:00");
  await guess().waitFor();
  assert.equal(await waits(), 5);
});

test("an answer on its way when it is turned off is kept, and tells nobody", async () => {
  await quiz();
  await guess().waitFor();
  await page.keyboard.press("Enter");
  await page.evaluate(() => {
    const { core } = minna, was = core.logAppend;
    core.logAppend = async (...a) => { await new Promise((ok) => (window.saves = ok)); return was(...a); };
  });
  await page.keyboard.press("2");
  await page.waitForFunction(() => window.saves);
  const kept = await page.evaluate(async () => {
    await minna.deny("flashcards");
    const before = JSON.stringify(minna.app.remembered);
    window.saves();
    await new Promise((ok) => setTimeout(ok, 100));
    return [Object.keys(minna.questions.known).length, before === JSON.stringify(minna.app.remembered)];
  });
  assert.deepEqual([kept, (await entries()).length], [[0, true], 1]);
});

test("a question that goes away while its answer is corrected leaves the others", async () => {
  await quiz();
  await guess().waitFor();
  await page.keyboard.press("Enter");
  await page.keyboard.press("2");
  await page.getByText("Question 2 of 5").waitFor();
  await page.getByRole("button", { name: "Change the last answer" }).click();
  await page.getByText("Question 1 of 5").waitFor();
  await without(await page.evaluate(() => minna.app.remembered["flashcards/rounds"][""].redo));
  await page.getByText("Question 1 of 4").waitFor();
  await page.reload();
  await page.getByText("Question 1 of 4").waitFor();
});

test("whatever is remembered of a round, there is a quiz, and what is wrong begins a new one", async () => {
  await page.evaluate(() => minna.go("lisbon"));
  const ids = await page.evaluate(() => minna.questions.all.slice(0, 3).map((q) => q.id)).catch(() => []);
  const wrong = [
    { ids, since: 0, redo: "gone" }, { ids, since: 0, redo: ids[0] }, { ids: ["gone"], since: 0, redo: "gone" }, { ids, since: 99 }, { ids, done: {}, guess: "", shown: true, last: 0 },
    { ids: "abc", since: 0 }, { ids: [null, 3, {}], since: 0 }, { ids, since: 0, on: "x" }, { ids, since: 0, on: { q: ids[0], shown: true } }, { ids, since: 0, on: { q: ids[0], guess: 5 } }, 7, "x", [], null,
  ].map((round) => ({ "": round }));
  for (const rounds of [...wrong, null, "x", 3, []]) {
    await page.evaluate((rounds) => { minna.go("lisbon"); minna.remember("flashcards/rounds", rounds); }, rounds);
    await page.locator(".quiz").waitFor({ state: "detached" });
    await quiz();
    await page.getByText(/^Question 1 of \d/).waitFor({ timeout: 4000 }).catch(() => assert.fail(JSON.stringify(rounds)));
    await page.locator(".quiz h1").waitFor();
  }
});

test("a quiz that has been written in and grows again leaves the focus where it is", async () => {
  await beside({});
  await page.evaluate(() => minna.changePage("Wall", (p) => { p.layout = "free"; p.data = { free: { at: { q0: { x: 0, y: 0, w: 420, h: 420, z: 1 } }, areas: [] } }; }));
  await nth(0).getByRole("textbox").fill("mine");
  await page.locator('[data-drag="leaf:q0"]').focus();
  const press = async (key, times) => {
    for (let i = 0; i < times; i++) await page.keyboard.press(`Control+Alt+${key}`);
    await page.waitForTimeout(500);
  };
  await page.evaluate(() => document.querySelector(".quiz input").focus());
  await page.evaluate(() => minna.changePage("Low", (p) => { p.data = { free: { at: { q0: { x: 0, y: 0, w: 420, h: 200, z: 1 } }, areas: [] } }; }));
  await nth(0).getByRole("textbox").waitFor({ state: "detached" });
  await page.locator('[data-drag="leaf:q0"]').focus();
  await press("ArrowDown", 8);
  await press("ArrowDown", 8);
  assert.equal(await page.evaluate(() => minna.openPage().data.free.at.q0.h), 200 + 256);
  assert.equal(await page.evaluate(() => document.activeElement.dataset.drag), "leaf:q0");
});

test("a plugin that has stopped can read, and nothing else that it was given works", async () => {
  await page.route("**/plugins/hello/*/main.js", (route) => route.fulfill({ contentType: "text/javascript", body: "export const start = (minna) => { window.own = minna; return () => { minna.add('command', { id: 'late', title: 'Late', run() {} }); }; };" }));
  const said = await page.evaluate(async () => {
    await minna.allow("hello", "1");
    // Every function there is, so that one that is added later is tried too.
    const all = [];
    const look = (of, name, deep) => {
      for (let o = of; o && o !== Object.prototype; o = Object.getPrototypeOf(o))
        for (const key of Object.getOwnPropertyNames(o)) {
          if (key === "constructor" || ["state", "signal"].includes(key)) continue;
          const value = of[key];
          if (typeof value === "function") all.push([name + key, value]);
          else if (deep && value && typeof value === "object") look(value, `${name}${key}.`, false);
        }
    };
    look(own, "", true);
    minna.stop("hello");
    const now = () => JSON.stringify([minna.app.arrangement, minna.app.remembered, minna.app.page, own.list("command").map((c) => c.id), minna.notes.all.length, { ...localStorage }]);
    const before = now();
    const works = [];
    for (const [name, call] of all) {
      try {
        if (await Promise.race([Promise.resolve(call("command", () => {})).then(() => true, (e) => e?.name !== "AbortError"), new Promise((ok) => setTimeout(ok, 1000, true))])) works.push(name);
      } catch { works.push(name); }
    }
    return { works: works.sort(), count: all.length, same: before === now(), late: !!own.get("command", "late") };
  });
  assert.deepEqual(said.works, ["core.others", "core.read", "core.readOther", "core.search", "files.get", "files.read", "get", "list", "log.read", "notes.get", "notes.links", "notes.of", "notes.partOf", "notes.properties", "notes.search", "notes.text", "settings.get", "url"]);
  assert.ok(said.count > 40, String(said.count));
  assert.deepEqual([said.same, said.late], [true, false]);
});

test("a quiz that is closed before the letters have come measures nothing any more", async () => {
  await page.evaluate(() => {
    Object.defineProperty(document.fonts, "status", { value: "loading" });
    Object.defineProperty(document.fonts, "ready", { value: new Promise((go) => (window.come = go)) });
  });
  await quiz();
  await guess().waitFor();
  await page.evaluate(() => minna.deny("flashcards"));
  await page.locator(".quiz").waitFor({ state: "detached" });
  await page.evaluate(() => come());
  await page.waitForTimeout(200); // an error in the page fails it
});

test("the guess is on the line where the question ends, and in a very large window they stay together", async () => {
  for (const [width, height] of [[1280, 800], [2560, 1440]]) {
    await page.setViewportSize({ width, height });
    await quiz();
    await guess().waitFor();
    // All at one moment, and when the page has come to rest in its new size.
    const boxes = () => guess().evaluate((g) => JSON.stringify([document.querySelector(".quiz h1"), g, document.querySelector(".quiz")].map((e) => { const { x, y, width, height } = e.getBoundingClientRect(); return { x, y, width, height }; })));
    let [was, now] = ["", await boxes()];
    for (let still = 0; still < 3; still = was === now ? still + 1 : 0) {
      await page.waitForTimeout(150);
      [was, now] = [now, await boxes()];
    }
    const [q, g, all] = JSON.parse(now);
    assert.ok(Math.abs(q.y + q.height - g.y - g.height) < 12, JSON.stringify([q, g]));
    assert.ok(g.x + g.width - q.x <= 1500);
    assert.ok(Math.abs(q.x - all.x - (all.x + all.width - g.x - g.width)) < 12, "in the middle");
  }
});

test("how many have come back is told in the column before the quiz has been opened", async () => {
  await quiz();
  await guess().waitFor();
  for (let i = 0; i < 2; i++) {
    await page.waitForTimeout(300);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    await page.keyboard.press("1");
  }
  await page.waitForTimeout(700);
  const said = page.locator('.foot [data-drag="form:quiz"] small');
  assert.equal(await said.count(), 0, "new ones and those that rest are not counted");
  await page.evaluate(() => minna.go("today"));
  await page.clock.install({ time: Date.now() + 25 * 36e5 });
  await page.reload();
  await said.waitFor();
  assert.equal(await said.innerText(), "2");
  assert.equal(await page.locator(".quiz").count(), 0);
});
