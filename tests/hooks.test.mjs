// What plugins do when something happens to a note, and now and then. No words are lost, nobody waits, and nothing goes on without end.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors, expected;
beforeEach(async () => {
  context = await app.context();
  page = await context.newPage();
  page.setDefaultTimeout(10_000);
  [errors, expected] = [[], undefined];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(app.url, { timeout: 30_000 });
  await page.waitForFunction(() => window.minna?.notes.all.length && document.querySelector("[data-leaf]"));
});
afterEach(async () => {
  if (expected) assert.ok(errors.length && errors.every((e) => expected.test(e)), errors.join("\n"));
  else assert.deepEqual(errors, []);
  await context.close();
});

const boiler = "The house/Boiler service";
const allow = (id) => page.evaluate((id) => minna.allow(id, "1"), id);
const deny = (id) => page.evaluate((id) => minna.deny(id), id);
const until = (what, arg) => page.waitForFunction(what, arg);
const text = (id = boiler) => page.evaluate(async (id) => (await minna.core.read([id]))[0]?.text ?? null, id);
const told = () => page.evaluate(() => (window.told ?? []).splice(0));
const listed = () => page.evaluate(async () => (await minna.core.changes(0, "outside")).list.filter((c) => c.plugin).map((c) => [c.plugin, c.kind, c.note]));
const outside = (more, id = boiler) => page.evaluate(async ([id, more]) => { const [{ head, text }] = await minna.core.read([id]); await minna.core.write(id, head, text + more, "outside"); }, [id, more]);
/** Turns it on with these, written as code. */
async function hook(id, how) {
  await page.evaluate(([id, code]) => void ((window.hooks ??= {})[id] = new Function(`return (${code})`)()), [id, how]).catch(async () => {
    // The page allows no code from words, so they come as a file.
    await page.route("**/how.js", (route) => route.fulfill({ contentType: "text/javascript", body: `export default ${how}` }));
    await page.evaluate(async ([id, n]) => void ((window.hooks ??= {})[id] = (await import(`/how.js?${n}`)).default), [id, String(Math.random())]);
    await page.unroute("**/how.js");
  });
  await allow(id);
}
async function write(more) {
  await page.evaluate((id) => minna.run("open", id), boiler);
  await page.locator("section.beside").getByRole("button", { name: "Edit" }).click();
  await page.locator("section.beside .ed").focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(more);
}
const has = async (words) => {
  for (let i = 0; i < 80; i++) {
    if ((await text())?.includes(words)) return;
    await page.waitForTimeout(100);
  }
  assert.fail(`“${words}” never reached the file: ${await text()}`);
};

test("a plugin that is off until the person says yes has no hook and no timer, and one that is turned off neither", async () => {
  await page.clock.install();
  await page.evaluate(() => (window.hooks = { "hook-a": { every: 10 } }));
  await page.evaluate(() => computer.upgraded("hook-a"));
  await until(() => minna.plugins.list.find((p) => p.id === "hook-a").waits);
  await outside("\nOne line more\n");
  await page.clock.runFor(30_000);
  assert.deepEqual(await told(), []);
  await allow("hook-a");
  await page.clock.runFor(12_000);
  assert.deepEqual([...new Set((await told()).map((t) => t[1]))], ["tick"]);
  await deny("hook-a");
  await outside("\nAnd one more\n");
  await page.clock.runFor(30_000);
  assert.deepEqual(await told(), []);
});

test("a hook changes what was written, in its own name, and it can be undone where it is told", async () => {
  await hook("hook-a", `{ before: (d) => d.text?.replaceAll("teh", "the") }`);
  await write("\nteh boiler ");
  await has("the boiler ");
  assert.match(await page.locator("section.beside .ed").textContent(), /the boiler/);
  // The hand is where it was.
  await page.keyboard.type("hums");
  await has("the boiler hums");
  assert.deepEqual(await listed(), [["hook-a", "edited", boiler]]);
  await page.evaluate(() => minna.go("form:night"));
  await page.getByText("What the plugin Hook A did by itself: 1 changed").waitFor();
  assert.ok((await told()).every(([, , kind, note, by]) => kind === "save" && note === boiler && by === "app"), "it is not asked about its own");
});

for (const [what, code, said] of [
  ["hangs", "() => new Promise(() => {})", /took too long, so “Boiler service” was saved as it was written/],
  ["throws", "() => { throw new Error('oh no') }", /oh no/],
  ["fails later", "async () => { throw new Error('oh no') }", /oh no/],
])
  test(`a hook that ${what} loses no words and holds up nothing, and is taken away after three times`, async () => {
    expected = said;
    await hook("hook-a", `{ before: (d) => d.text && (${code})() }`);
    await hook("hook-b", `{ before: (d) => d.text?.replace("!b", "from b") }`);
    await write("\none !b");
    await has("one ");
    await until((words) => new RegExp(words).test(window.report ?? ""), said.source);
    await has("one from b");
    for (const more of [" two", " three", " four"]) {
      await page.keyboard.type(more);
      await has(more.trim());
      await page.waitForTimeout(1300);
    }
    await until(() => window.report?.includes('without the hook "hook-a"'));
    assert.match(await text(), /one from b two three four/);
    await told();
    await page.keyboard.type(" five");
    await has("five");
    await page.waitForTimeout(300);
    assert.ok((await told()).every(([id]) => id === "hook-b"));
  });

test("a slow answer never takes the place of what was written since", async () => {
  await hook("hook-a", `{ before: (d) => d.text && new Promise((ok) => setTimeout(ok, 700, d.text.replace(/first.*/, "FIRST"))) }`);
  await write("\nfirst");
  await has("first");
  for (const letter of " and all that came after it") {
    await page.keyboard.type(letter);
    await page.waitForTimeout(60);
  }
  await has("and all that came after it");
  assert.match(await page.locator("section.beside .ed").textContent(), /first and all that came after it/);
  await has("FIRST"); // when the hand has rested, it was asked about all of it
});

test("Ctrl Z takes back what a hook did, then the person's own words, and the hook does not do it again", async () => {
  await hook("hook-a", `{ before: (d) => d.text?.replaceAll("(c)", "©").replace("Zz", "zz") }`);
  const was = await text();
  await write("\nlong words (c)");
  await has("long words ©");
  const ed = page.locator("section.beside .ed");
  await page.keyboard.press("Control+z");
  await has("long words (c)");
  await page.waitForTimeout(1500);
  assert.match(await text(), /long words \(c\)/, "it was taken back, so it stays so");
  // Not when they write on in that paragraph either, before it or after it, but in another one it does what it does.
  await page.keyboard.type(" more");
  await page.keyboard.press("Home");
  await page.keyboard.type("Very ");
  await has("Very long words (c) more");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("And (c)");
  await has("And ©");
  assert.match(await text(), /Very long words \(c\) more/);
  for (let i = 0; i < 14 && !(await ed.textContent()).endsWith("twice a year."); i++) await page.keyboard.press("Control+z");
  await page.waitForTimeout(1500);
  assert.equal(await text(), was, "and the words before it go too");
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\nlong words (c)");
  await has("long words ©");
  // In two paragraphs at once it is one step.
  await page.keyboard.type(" (c)");
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("Zz ");
  await has("words © ©");
  await until(() => document.querySelector("section.beside .ed").textContent.startsWith("zz "));
  await page.keyboard.press("Control+z");
  await until(() => document.querySelector("section.beside .ed").textContent.startsWith("Zz "));
  assert.match(await ed.textContent(), /words © \(c\)/);
});

test("a hook that makes other paragraphs is not asked to do it again either when it was taken back", async () => {
  await hook("hook-a", `{ before: (d) => d.text?.replace("one / two", "one\\n\\ntwo") }`);
  await write("\none / two");
  await has("one\n\ntwo");
  await page.keyboard.press("Control+z");
  await has("one / two");
  await page.waitForTimeout(1500);
  assert.match(await text(), /one \/ two/);
});

test("an agent's words and the person's in one paragraph are asked about, also when a plugin saves right after the agent", async () => {
  await hook("hook-a", `{ after: (_, minna) => { window.own = minna; } }`);
  await write("\nMine and");
  await has("Mine and");
  await until(() => window.own);
  await page.evaluate(async (id) => {
    const { read } = minna.core;
    const [{ head, text }] = await read([id]);
    const theirs = text.replace("Mine and", "Theirs and");
    window.both = () => {
      void minna.core.write(id, head, theirs, "outside");
      void own.core.write(id, head + 1, theirs.replace("The boiler showed", "Tidied: the boiler showed"));
    };
    // The page does not read the note before both have written.
    minna.core.read = async (ids) => (await new Promise((ok) => setTimeout(ok, 1500)), read(ids));
  }, boiler);
  await page.evaluate(() => both());
  await page.keyboard.type(" more");
  await until(() => document.querySelector("section.beside .ed").textContent.includes("Tidied:"));
  assert.match(await page.locator("section.beside .ed").textContent(), /Mine and more/);
  await page.locator(".clash").getByText(/Theirs and/).waitFor();
});

test("a hook cannot empty a note, and it is told when much of one goes", async () => {
  expected = /gave back an empty text, so “Boiler service[^”]*” was left as it was/; // also while it is half written, when the letters come slowly
  await hook("hook-a", `{ before: (d) => d.text && (d.text.includes("less") ? "# Boiler service\\n" : "") }`);
  await write("\nkept");
  await has("kept");
  await until(() => window.report?.includes("gave back an empty text"));
  await page.waitForTimeout(500);
  assert.match(await text(), /kept/);
  await page.keyboard.type(` less ${"word ".repeat(80)}`);
  await page.getByText("Hook A took away much of “Boiler service”.").waitFor();
  await page.getByRole("button", { name: "See what" }).click();
  await page.getByText("What the plugin Hook A did by itself").waitFor();
});

test("a hook that never answers does not keep its plugin from writing for good", async () => {
  expected = /took too long/;
  await hook("hook-a", `{ before: (d, minna) => { window.own = minna; return d.text && !window.free ? new Promise(() => {}) : undefined; } }`);
  await write("\nwords");
  await until(() => window.own);
  assert.equal(await page.evaluate(() => own.writing), null);
  await until(() => own.writing?.before?.endsWith("words"));
  // Turned off and on in the middle of it.
  await page.keyboard.type(" more");
  await has("words more");
  await page.evaluate(() => (window.own = undefined));
  await page.keyboard.type(" again");
  await until(() => window.own);
  await deny("hook-a");
  await page.evaluate(() => ((window.free = true), (window.own = undefined)));
  await allow("hook-a");
  await page.keyboard.type(" now");
  await until(() => window.own?.writing);
});

test("what anybody does is heard afterwards, with who it was", async () => {
  await hook("hook-a", "{}");
  await outside("\nagent");
  await until(() => window.told?.length);
  assert.deepEqual(await told(), [["hook-a", "after", "save", boiler, "outside"]]);
  await page.evaluate(async (id) => {
    const made = await minna.notes.create("# Hooked\n\nnew");
    await minna.notes.rename(made.id, "Diary/Hooked");
    await minna.notes.remove("Diary/Hooked");
  }, boiler);
  await until(() => window.told?.length >= 6);
  await page.waitForTimeout(200);
  const all = await told();
  assert.deepEqual(all.filter((t) => t[1] === "after"), [
    ["hook-a", "after", "make", "inbox/Hooked", "app"],
    ["hook-a", "after", "move", "inbox/Hooked", "app"],
    ["hook-a", "after", "remove", "Diary/Hooked", "app"],
  ]);
  assert.deepEqual(all.filter((t) => t[1] === "before").map((t) => t[2]).sort(), ["make", "move", "remove"]);
  // Another plugin's work has its name.
  await hook("hook-b", `{ after: async (d, minna) => { if (d.by !== "outside") return; const [now] = await minna.core.read([d.note]); await minna.notes.save(d.note, now.text + "\\nb", now.head); } }`);
  await outside("\nagain");
  await until(() => window.told?.some((t) => t[0] === "hook-a" && t[4] === "hook-b"));
  assert.ok(!(await told()).some((t) => t[0] === "hook-b" && t[4] === "hook-b"));
  assert.deepEqual(await listed(), [["hook-b", "edited", boiler]]);
  assert.ok(!(await page.evaluate(() => minna.app.steps.some((s) => s.say.includes("Boiler")))), "it is no step of the person's");
});

test("a removal waits for a hook that hangs, but not for long", async () => {
  expected = /took too long, so “Boiler service” was removed without it/;
  await hook("hook-a", `{ before: () => new Promise(() => {}) }`);
  const took = await page.evaluate(async (id) => {
    const start = performance.now();
    await minna.notes.remove(id);
    return performance.now() - start;
  }, boiler);
  assert.ok(took < 1000, `${took}`);
  assert.equal(await text(), null);
});

test("two plugins that answer each other are stopped, and a hook that saves does not wake itself", async () => {
  expected = /because of each other/;
  const more = (x) => `{ after: async (d, minna) => { const [now] = await minna.core.read([d.note]); await minna.core.write(d.note, now.head, now.text + "${x}"); } }`;
  await hook("hook-a", more("a"));
  await outside("\nx");
  await has("\nxa");
  await page.waitForTimeout(500);
  assert.match(await text(), /\nxa$/);
  await hook("hook-b", more("b"));
  await outside("\ny");
  await until(() => window.report?.includes("because of each other"));
  await page.waitForTimeout(500);
  const once = await text();
  await page.waitForTimeout(500);
  assert.equal(await text(), once, "it is quiet");
  assert.ok(once.length < (await page.evaluate(() => 100)) + once.indexOf("\ny"), once.slice(-100));
  // Those who write are still heard.
  await told();
  await outside("\nz");
  await until(() => window.told?.some((t) => t[4] === "outside"));
});

test("a hook cannot write where the caret is, and one that is turned off is asked no more", async () => {
  await hook("hook-a", `{ before: (d, minna) => { window.hand = minna.writing; }, after: async (d, minna) => { await null; window.later = minna.writing; } }`);
  await write("\nwords");
  await has("words");
  await until(() => window.later !== undefined && window.hand !== undefined);
  assert.deepEqual(await page.evaluate(() => [window.hand, window.later]), [null, null]);
  await deny("hook-a");
  await told();
  await page.keyboard.type(" more");
  await has("words more");
  await page.waitForTimeout(300);
  assert.deepEqual(await told(), []);
});

test("timers run apart from each other after a sleep, once each, and end with their plugin", async () => {
  await page.clock.install();
  await hook("hook-a", "{ every: 10, tick: () => new Promise((ok) => (window.free = ok)) }");
  await hook("hook-b", "{ every: 1 }");
  const ticks = async () => (await told()).filter((t) => t[1] === "tick").map((t) => t[0]);
  await page.clock.runFor(9000);
  assert.deepEqual(await ticks(), []);
  await page.clock.runFor(4000);
  assert.deepEqual((await ticks()).sort(), ["hook-a", "hook-b"], "never more often than every ten seconds");
  await page.clock.runFor(11_000);
  assert.deepEqual(await ticks(), ["hook-b"], "one that is not done is not begun again");
  await page.evaluate(() => window.free());
  // The computer sleeps for an hour.
  await page.clock.fastForward(3_600_000);
  const first = await ticks();
  assert.ok(first.length <= 1, `${first}`);
  await page.clock.runFor(3000);
  assert.deepEqual([...first, ...(await ticks())].sort(), ["hook-a", "hook-b"]);
  await page.evaluate(() => window.free());
  await deny("hook-a");
  await page.clock.runFor(30_000);
  assert.deepEqual([...new Set(await ticks())], ["hook-b"]);
});
