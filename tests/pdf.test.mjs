// PDF files with notes in their margin, in the example "pdf".
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors;
async function start(options) {
  await context?.close();
  context = await app.context(options);
  page = await context.newPage();
  page.setDefaultTimeout(10_000);
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => /error|warning/.test(m.type()) && errors.push(m.text()));
  await page.goto(app.url, { timeout: 30_000 });
  await page.waitForFunction(() => window.minna?.notes.all.length && document.querySelector("[data-leaf]"));
  await page.evaluate(() => minna.allow("pdf", "1"));
}
beforeEach(() => start());
afterEach(async () => {
  // Svelte says this now and then when a page fades away: it is from a sheet of Minna's own, and nothing comes of it.
  assert.deepEqual(errors.filter((e) => !e.includes("derived_inert")), []);
  await context.close();
  context = undefined;
});

/** A small PDF: `pages` are lists of lines. */
function pdf(pages, [w, h] = [420, 595]) {
  const all = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] >>`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  pages.forEach((lines, i) => {
    const text = `BT /F1 14 Tf 40 ${h - 60} Td 20 TL ${lines.map((s) => `(${s}) Tj T*`).join(" ")} ET`;
    all.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`, `<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  });
  let out = "%PDF-1.4\n";
  const at = all.map((s, i) => { const from = out.length; out += `${i + 1} 0 obj\n${s}\nendobj\n`; return from; });
  const table = out.length;
  return `${out}xref\n0 ${all.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${all.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
}
const FILE = "The house/Manual.pdf", NOTE = "The house/Notes on Manual";
const PAGES = Array.from({ length: 40 }, (_, i) => [`This is page ${i + 1}`, "Turn the boiler off before", "it is opened, and wait.", ...(i % 10 === 4 ? ["The red valve is here."] : [])]);
const until = (what, arg) => page.waitForFunction(what, arg);
const run = (command, arg) => page.evaluate(([command, arg]) => minna.run(command, arg), [command, arg]);
async function show(text = pdf(PAGES), id = FILE) {
  await until(() => minna.list("file").some((f) => f.id === ".pdf"));
  await page.evaluate(([id, text]) => minna.core.writeOther(id, "", new TextEncoder().encode(text)), [id, text]);
  for (let i = 0; i < 50 && !(await page.getByRole("toolbar", { name: id.split("/").pop().replace(".pdf", "") }).count()); i++) await run("open", id), await page.waitForTimeout(100); // it is known a moment later
}
const text = (id = NOTE) => page.evaluate((id) => minna.core.read([id]).then(([n]) => n?.text.replace(/^---\ndate: .*\n/, "---\n").replace(/^---\n---\n/, "")), id);
const has = (id, words) => until(([id, words]) => minna.core.read([id]).then(([n]) => n?.text.includes(words)), [id, words]);
const paper = (n) => page.locator(`.pdf-page[data-page="${n}"] .pdf-paper`);
/** The words on a page chosen as with a mouse. */
async function choose(n, from, to) {
  const span = (words) => paper(n).locator(".pdf-text span", { hasText: words }).first();
  await span(from).waitFor();
  for (let was, now; (now = JSON.stringify(await span(to).boundingBox())) !== was; was = now) await page.waitForTimeout(150); // it has come to rest
  const [a, b] = [await span(from).boundingBox(), await span(to).boundingBox()];
  await page.mouse.move(a.x + 1, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width - 1, b.y + b.height / 2, { steps: 4 });
  await page.mouse.up();
}
const shot = async (name) => process.env.SHOTS && (await page.waitForTimeout(300), await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }));

test("a PDF is drawn page by page, only those that are seen, and it opens where one was", async () => {
  await show();
  await paper(1).locator("canvas").waitFor();
  await page.getByText("of 40").waitFor();
  // Something is drawn, and not only white.
  assert.ok(await paper(1).locator("canvas").evaluate((c) => c.getContext("2d").getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 < 3 && v < 90)));
  await page.locator(".pdf-pages").focus();
  await page.getByLabel("Page", { exact: true }).fill("30");
  await page.keyboard.press("Enter");
  await paper(30).locator(".pdf-text").waitFor();
  await until(() => !document.querySelector('.pdf-page[data-page="1"] canvas'));
  assert.ok((await page.locator(".pdf canvas").count()) < 8);
  await page.locator(".pdf-pages").focus();
  await page.keyboard.press("ArrowRight");
  await until(() => document.querySelector(".pdf-number").value === "31");
  // Larger, and still there.
  const wide = (await paper(31).boundingBox()).width;
  await page.keyboard.press("+");
  await until((wide) => document.querySelector('.pdf-page[data-page="31"] .pdf-paper').getBoundingClientRect().width > wide, wide);
  assert.equal(await page.evaluate(() => document.querySelector(".pdf-number").value), "31");
  await until(() => minna.app.remembered["pdf/at"]?.["The house/Manual.pdf"]?.page === 31);
  await page.evaluate(() => minna.run("close-note"));
  await page.locator(".pdf").waitFor({ state: "detached" });
  await until(() => !document.querySelector("body > canvas"));
  assert.deepEqual(await page.evaluate(() => [...CSS.highlights].filter(([name]) => name.startsWith("pdf")).map(([, all]) => all.size)), [0, 0, 0]);
  await run("open", FILE);
  await paper(31).locator("canvas").waitFor();
  // A link leads to a page, also when the file is open.
  await run("open", "Manual.pdf#page=12&at=0,10");
  await paper(12).locator("canvas").waitFor();
  // Turned off nothing is left of it, and it can be turned on again.
  await page.evaluate(() => minna.deny("pdf"));
  await page.locator(".pdf").waitFor({ state: "detached" });
  await until(() => !globalThis.pdfjsWorker && ![...CSS.highlights.keys()].some((name) => name.startsWith("pdf")) && !document.querySelector("body > canvas"));
  await page.evaluate(() => minna.allow("pdf", "1"));
  await run("open", FILE);
  await paper(12).locator("canvas").waitFor();
});

test("chosen words get a note in the margin, kept in an ordinary note that an agent can write in too", async () => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await show();
  await choose(1, "Turn the boiler", "it is opened");
  await page.getByRole("button", { name: "Note in the margin", exact: true }).click();
  await page.keyboard.type("Ask Ada first.");
  await page.keyboard.press("Control+Enter");
  await has(NOTE, "Ask Ada first.");
  assert.match(await text(), /^---\npdf: "\[\[The house\/Manual\.pdf\]\]"\n---\n# Notes on Manual\n\n- \[\[The house\/Manual\.pdf#page=1&at=\d+,\d+\|Page 1\]\] “Turn the boiler off before it is opened, and wait\.” Ask Ada first\.\n$/);
  await page.locator(".pdf-note", { hasText: "Ask Ada first." }).waitFor();
  assert.equal(await page.evaluate(() => CSS.highlights.get("pdf-quote").size), 1);
  // Beside its words.
  const [card, words] = [await page.locator(".pdf-note").boundingBox(), await paper(1).locator(".pdf-text span", { hasText: "Turn the" }).boundingBox()];
  assert.ok(card.x > words.x + words.width && Math.abs(card.y - words.y) < 12, JSON.stringify([card, words]));
  await shot("pdf-margin");
  // An agent writes one, with nothing but the page and the words.
  await page.evaluate(async (id) => { const [n] = await minna.core.read([id]); await minna.core.write(id, n.head, `${n.text}- [[Manual.pdf#page=1]] "This is page 1" From an agent.\n`, ""); }, NOTE);
  await page.locator(".pdf-note", { hasText: "From an agent." }).waitFor();
  await until(() => CSS.highlights.get("pdf-quote").size === 2);
  // It is changed, and undone, and taken away.
  await page.locator(".pdf-note", { hasText: "Ask Ada first." }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Or Bo.");
  await page.getByRole("button", { name: "Done" }).click();
  await has(NOTE, "Ask Ada first. Or Bo.");
  await page.evaluate(() => minna.undo());
  await page.locator(".pdf-note", { hasText: "Ask Ada first." }).waitFor();
  await page.locator(".pdf-note", { hasText: "From an agent." }).click();
  await page.getByRole("button", { name: "Remove" }).click();
  await until((id) => minna.core.read([id]).then(([n]) => !n.text.includes("From an agent")), NOTE);
  assert.match(await text(), /Ask Ada first\.\n$/);
  // Half written when the sheet closes: it is kept.
  await page.locator(".pdf-pages").focus();
  await page.keyboard.press("m");
  await page.keyboard.type("Half a th");
  await page.evaluate(() => minna.run("close-note"));
  await has(NOTE, "Half a th");
});

test("chosen words go to a note with a link back to the page", async () => {
  await show();
  await page.getByLabel("Search in the PDF").fill("red valve");
  await page.getByText("1 of 4").waitFor();
  await paper(5).locator(".pdf-text").waitFor();
  await until(() => CSS.highlights.get("pdf-now").size === 1);
  await page.keyboard.press("Enter");
  await page.getByText("2 of 4").waitFor();
  await page.keyboard.press("Shift+Enter");
  await page.getByText("1 of 4").waitFor();
  await choose(5, "The red valve", "The red valve");
  await page.getByRole("button", { name: "To a new note" }).click();
  await page.locator("section.beside", { hasText: "The red valve is here." }).locator("a", { hasText: "Manual, page 5" }).click();
  await paper(5).locator("canvas").waitFor();
  assert.match(await text("The house/The red valve is here"), /^# The red valve is here\.\n\n> The red valve is here\.\n\n\[\[The house\/Manual\.pdf#page=5&at=\d+,\d+\|Manual, page 5\]\]\n$/);
  await page.getByLabel("Search in the PDF").fill("nothing such");
  await page.getByText("Not found").waitFor();
});

test("what changes in the midst of a press takes no press away, and a file that is no PDF is told of", async () => {
  await show();
  await page.evaluate(([id, name]) => minna.core.create("The house", `---\npdf: "[[${name}]]"\n---\n# ${id}\n\n- [[${name}#page=1]] One\n`), ["Notes on Manual", "Manual.pdf"]);
  const card = page.getByRole("button", { name: "One", exact: true });
  await card.waitFor();
  const box = await card.boundingBox();
  await page.mouse.move(box.x + 20, box.y + 10);
  await page.mouse.down();
  await page.evaluate(async (id) => { const [n] = await minna.core.read([id]); await minna.core.write(id, n.head, `${n.text}- [[Manual.pdf#page=1]] Two\n`, ""); }, NOTE);
  await until((id) => minna.notes.text(id)?.includes("Two"), NOTE);
  await page.mouse.up();
  await page.getByLabel("Note on page 1").waitFor();
  await page.keyboard.press("End");
  await page.keyboard.type(" more");
  await page.keyboard.press("Control+Enter");
  await has(NOTE, "One more\n- [[Manual.pdf#page=1]] Two");
  await show("no pdf at all", "The house/Odd.pdf");
  await page.getByText("This file is not a PDF that can be read. It is as it was.").waitFor();
  errors = errors.filter((e) => !/InvalidPDF/.test(e));
});

test("it lies on a page and on the free wall, and a small sheet shows only the page", async () => {
  await show();
  await page.evaluate(() => minna.run("close-note"));
  await run("put", `file:${FILE}`);
  await paper(1).locator("canvas").waitFor();
  await page.getByRole("button", { name: "Free", exact: true }).click();
  await page.waitForTimeout(800);
  await shot("pdf-wall");
  await paper(1).locator(".pdf-text").waitFor({ state: "attached" });
  await page.locator(".pdf-pages").evaluate((it) => (it.scrollTop = 0));
  await choose(1, "Turn the boiler", "Turn the boiler");
  assert.match(await page.evaluate(() => String(getSelection())), /Turn the boiler off before/);
});

test("on a phone the margin is below the page", async () => {
  await start({ viewport: { width: 390, height: 780 }, hasTouch: true });
  await show();
  await paper(1).locator(".pdf-text").waitFor();
  await page.getByRole("button", { name: "A note in the margin (M)" }).click();
  await page.keyboard.type("On the way");
  await shot("pdf-phone-open");
  await page.getByRole("button", { name: "Done" }).click();
  await has(NOTE, "On the way");
  const [card, sheet] = [await page.locator(".pdf-note").boundingBox(), await paper(1).boundingBox()];
  assert.ok(card.y >= sheet.y + sheet.height && card.x + card.width <= 390, JSON.stringify([card, sheet]));
  await shot("pdf-phone");
});

const agent = (from, to) => page.evaluate(async ([id, from, to]) => { const [n] = await minna.core.read([id]); await minna.core.write(id, n.head, n.text.replace(from, () => to), ""); }, [NOTE, from, to]);
const jot = async (words) => { await page.locator(".pdf-pages").focus(); await page.keyboard.press("m"); await page.keyboard.type(words); };

test("no words are lost when the PDF is replaced, or an agent writes, while somebody writes in the margin", async () => {
  await show();
  await page.getByText("of 40").waitFor();
  await jot("Half ");
  await page.evaluate(async ([id, text]) => { const all = await minna.core.readOther(id); await minna.core.writeOther(id, new TextDecoder().decode(all.subarray(0, all.indexOf(10))), new TextEncoder().encode(text)); }, [FILE, pdf(PAGES.slice(0, 12))]);
  await page.waitForTimeout(700);
  await page.keyboard.type("a thought, no key");
  assert.equal(await page.evaluate(() => document.activeElement.value), "Half a thought, no key");
  await page.getByText("of 40").waitFor();
  // Escape keeps it, and then the new pages come.
  await page.keyboard.press("Escape");
  await has(NOTE, "Half a thought, no key");
  await page.getByText("of 12").waitFor();
  await page.locator(".pdf-note", { hasText: "Half a thought" }).waitFor();
  assert.ok(await page.evaluate(() => document.activeElement.matches(".pdf-pages")));
  // Nothing written is no note.
  await jot("");
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".pdf-note").count(), 1);
  // Both have changed it.
  await page.locator(".pdf-note").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" of mine");
  await agent("no key", "said the agent");
  await page.keyboard.press("Control+Enter");
  await page.getByText("both are kept").waitFor();
  await has(NOTE, "Half a thought, no key of mine");
  await has(NOTE, "Half a thought, said the agent");
  await page.locator(".pdf-note", { hasText: "said the agent" }).click();
  await agent("said the agent", "said it again");
  await page.getByRole("button", { name: "Remove" }).click();
  await page.getByText("so it stays").waitFor();
  await page.locator(".pdf-note", { hasText: "said it again" }).waitFor();
  assert.match(await text(), /said it again/);
  // Changed twice in a row it is still one.
  await page.locator(".pdf-note", { hasText: "of mine" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type("1");
  await page.keyboard.press("Control+Enter");
  await page.locator(".pdf-note", { hasText: "of mine1" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type("2");
  await page.keyboard.press("Control+Enter");
  await has(NOTE, "of mine12");
  assert.equal((await text()).match(/of mine/g).length, 1);
});

test("any name, two of one name, and one with another name have the right margin", async () => {
  const odd = "The house/Plan [2] #3.pdf";
  await show(undefined, odd);
  await page.getByText("of 40").waitFor();
  await jot("On the plan");
  await page.keyboard.press("Escape");
  await page.locator(".pdf-note", { hasText: "On the plan" }).waitFor();
  const its = await page.evaluate(() => minna.notes.all.find((n) => /^\[?\[?The house.Plan/.test(n.meta.pdf)).id);
  await run("open", its);
  await page.locator("section.beside a", { hasText: "Page 1" }).first().click();
  await page.locator(".pdf-note", { hasText: "On the plan" }).waitFor();
  await show();
  await jot("In the house");
  await page.keyboard.press("Escape");
  await page.locator(".pdf-note", { hasText: "In the house" }).waitFor();
  await show(undefined, "Italian/Manual.pdf");
  await until(() => minna.list("file").length && minna.core.others().then((all) => all.some((f) => f.id === "Italian/Manual.pdf")));
  await run("open", "Italian/Manual.pdf");
  await until(() => minna.app.remembered.open?.beside.tabs[0].note === "Italian/Manual.pdf");
  await paper(1).locator("canvas").waitFor();
  assert.equal(await page.locator(".pdf-note").count(), 0);
  assert.ok(await page.locator(".pdf-lost").isHidden());
  // One that got another name outside Minna.
  await page.evaluate(() => minna.core.create("Italian", '---\npdf: "[[Italian/Old.pdf]]"\n---\n# Notes on Old\n\n- [[Italian/Old.pdf#page=1]] From before\n'));
  await page.getByText("is about Old.pdf, which is not there any more").waitFor();
  await shot("pdf-lost");
  await page.getByRole("button", { name: "Yes, show the notes here" }).click();
  await page.locator(".pdf-note", { hasText: "From before" }).waitFor();
  assert.ok(await page.locator(".pdf-lost").isHidden());
});

test("a PDF that Minna never came to the end of is asked about, and nothing listens when all are closed", async () => {
  await page.addInitScript(() => {
    window.heard = new Map();
    for (const it of [EventTarget.prototype]) {
      const { addEventListener, removeEventListener } = it;
      const mine = (el) => el === window || el === document || el === undefined;
      it.addEventListener = function (what, run, how) { if (mine(this) && !how?.once) { heard.set(run, what); how?.signal?.addEventListener("abort", () => heard.delete(run)); } return addEventListener.call(this ?? window, what, run, how); };
      it.removeEventListener = function (what, run, how) { if (mine(this)) heard.delete(run); return removeEventListener.call(this ?? window, what, run, how); };
    }
  });
  // It is known while it is drawn.
  await page.evaluate(() => {
    const { fillText } = CanvasRenderingContext2D.prototype, { fill } = CanvasRenderingContext2D.prototype;
    for (const [name, was] of [["fillText", fillText], ["fill", fill]]) CanvasRenderingContext2D.prototype[name] = function (...all) { window.known ??= localStorage["pdf/busy"]; return was.apply(this, all); };
  });
  await show();
  await paper(1).locator(".pdf-text").waitFor();
  assert.match(await page.evaluate(() => window.known), /The house\/Manual\.pdf m\d/);
  await until(() => !localStorage["pdf/busy"]);
  const mark = await page.evaluate((id) => minna.core.readOther(id).then((all) => new TextDecoder().decode(all.subarray(0, all.indexOf(10)))), FILE);
  await page.evaluate(() => minna.run("close-note"));
  await page.addInitScript((key) => { if (!sessionStorage.halt) (sessionStorage.halt = 1), (localStorage["pdf/busy"] = JSON.stringify({ 1: key })); }, `${FILE} ${mark}`);
  await page.reload();
  await until(() => window.minna?.list("file").some((f) => f.id === ".pdf"));
  await show(); // the demo has forgotten it, and gives it the same mark
  await page.getByText("came to a halt over this PDF").waitFor();
  assert.ok(await page.evaluate((mark) => localStorage["pdf/busy"].includes(mark), mark), "and it is asked again another time");
  await shot("pdf-halt");
  assert.equal(await page.locator(".pdf canvas").count(), 0);
  await page.getByRole("button", { name: "Open it all the same" }).click();
  await paper(1).locator(".pdf-text").waitFor();
  await until(() => !localStorage["pdf/busy"]);
  const close = async () => { await page.evaluate(() => minna.run("close-note")); await page.locator(".pdf").waitFor({ state: "detached" }); await page.waitForTimeout(300); return page.evaluate(() => [...heard.values()].sort()); };
  const before = await close();
  await page.evaluate(() => { const { setTimeout } = window; window.timers = 0; window.setTimeout = (...all) => (window.timers++, setTimeout(...all)); });
  for (let i = 0; i < 3; i++) {
    await run("open", FILE);
    await paper(1).locator(".pdf-text").waitFor();
    await jot("x");
    await page.keyboard.press("Escape");
    assert.deepEqual(await close(), before);
    await page.waitForTimeout(500);
    const timers = await page.evaluate(() => window.timers);
    await page.waitForTimeout(500);
    assert.ok((await page.evaluate(() => window.timers)) - timers < 5, "a sheet that is closed goes on");
  }
});
