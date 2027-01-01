// Reading and writing in the app itself, with a core that is made to misbehave.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { open } from "./browser.mjs";

const app = await open();
after(() => app.close());

let context, page, errors;
beforeEach(() => start());
async function start(options) {
  await context?.close();
  context = await app.context(options);
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.setDefaultNavigationTimeout(30_000); // patience with a busy computer
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(app.url);
  await ready();
}
const ready = () => page.waitForFunction(() => window.minna?.notes.all.length && document.querySelector("[data-leaf]"));
afterEach(() => assert.deepEqual(errors, []));

const boiler = "The house/Boiler service";
const show = async (id) => {
  await page.evaluate((id) => minna.run("open", id), id);
  await page.locator("section.beside .ed").waitFor();
  await page.waitForTimeout(400);
  await page.locator("section.beside").evaluate((e) => Promise.all(e.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {})))); // it has slid in
};
/** Begins writing at the end of a paragraph, by default the short "A: 1.5 bar". */
const edit = async (at = "section.beside .ed p >> nth=5") => {
  await page.locator("section.beside").getByRole("button", { name: "Edit" }).click();
  await page.locator(at).click();
  await page.keyboard.press("End");
};
const inFolder = (id = boiler) => page.evaluate(async (id) => (await minna.core.read([id]))[0]?.text ?? null, id);
const folderHas = async (id, words) => {
  for (let i = 0; i < 80; i++) {
    if ((await inFolder(id))?.includes(words)) return;
    await page.waitForTimeout(100);
  }
  assert.fail(`“${words}” never reached ${id}: ${await inFolder(id)}`);
};
const elsewhere = (id, from, to, by = "outside") =>
  page.evaluate(async ([id, from, to, by]) => {
    const [{ head, text }] = await minna.core.read([id]);
    if (!text.includes(from)) throw Error(`no ${from}`);
    await minna.core.write(id, head, text.replace(from, to), by);
  }, [id, from, to, by]);
const shown = () => page.evaluate(() => document.querySelector("section.beside .ed").textContent);
const say = (words) => page.getByText(words).first().waitFor();
const steps = () => page.evaluate(() => minna.app.steps.length);
test("a link to a heading goes there, in another note, in the same one, and in one that is written in", async () => {
  const far = "The house/Far";
  await page.evaluate(async () => {
    await minna.core.create("The house", `# Far\n\n[[#Last one]]\n\n${"Words.\n\n".repeat(80)}## Heating: *hot* water\n\n${"More.\n\n".repeat(80)}## Last one\n\nA line of its own ^own\n`);
    const [{ head, text }] = await minna.core.read(["The house/Boiler service"]);
    await minna.core.write("The house/Boiler service", head, `${text.trimEnd()}\n\n[[Far#Heating hot water]] [[Far#Nowhere]] [[Far#^own]]\n`, "outside");
  });
  await page.waitForFunction((id) => minna.notes.get(id), far);
  const top = (words) => page.locator("section.beside .ed :is(h2, p)", { hasText: words }).evaluate((e) => e.getBoundingClientRect().top - e.closest(".scroll").getBoundingClientRect().top);
  const near = async (words) => { for (let i = 0; i < 40; i++, await page.waitForTimeout(50)) if (await top(words).then((y) => y >= 0 && y < 90, () => false)) return; assert.fail(`${words}: ${await top(words)}`); };
  await show(boiler);
  const link = (words) => page.locator("section.beside .ed a", { hasText: words }).click();
  await link("Heating");
  await near("Heating");
  await page.evaluate(() => minna.run("back"));
  await link("Nowhere");
  await say("There is no “Nowhere” in this note.");
  await page.evaluate((id) => minna.run("open", `${id}#Last one`), far);
  const low = () => page.locator("section.beside .scroll").evaluate((e) => e.scrollTop + e.clientHeight > e.scrollHeight - 2);
  await page.waitForFunction(() => document.querySelector("section.beside .scroll").scrollTop > 1000);
  assert.ok(await low());
  await page.locator("section.beside .scroll").evaluate((e) => e.scrollTo(0, 0));
  await link("Last one");
  await page.waitForFunction(() => document.querySelector("section.beside .scroll").scrollTop > 1000);
  // Written in: the caret goes with it.
  await page.locator("section.beside").getByRole("button", { name: "Edit" }).click();
  await page.evaluate((id) => minna.run("open", `${id}#heating HOT water`), far);
  await near("Heating");
  await page.keyboard.type("Good ");
  await folderHas(far, "## Good Heating: *hot* water");
});

/** A picture of 40 by 30, as from the clipboard. */
const paste = () =>
  page.evaluate(async () => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 40, height: 30 });
    const data = new DataTransfer();
    data.items.add(new File([await new Promise((ok) => canvas.toBlob(ok))], "image.png", { type: "image/png" }));
    document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });

test("a note is read as a page: its title once, no front matter, who changed what, and its neighbours", async () => {
  await show(boiler);
  const words = await page.locator("section.beside").innerText();
  assert.equal(await page.locator("section.beside h1").count(), 1);
  assert.doesNotMatch(words, /---|gist:|date:|near:/);
  for (const part of ["The house", "14 October 2026", "E4 means low pressure. Top up to 1.5 bar.", "Reworded by the agent", "Goes with", "In your diary", "In the news", "Remove this note"]) assert.ok(words.includes(part), part);
  assert.equal(await page.locator("section.beside .ed").getAttribute("contenteditable"), null);
  // What hangs under a paragraph lies between it and the next, over neither.
  const [p, cap] = await page.evaluate(() => ["section.beside .ed p:last-of-type", "section.beside aside.hung"].map((s) => document.querySelector(s).getBoundingClientRect().toJSON()));
  assert.ok(Math.abs(cap.top - p.bottom) < 1, `${cap.top} ${p.bottom}`);
  await page.locator("section.beside").getByRole("button", { name: /Paint colours/ }).click();
  await page.waitForFunction(() => document.querySelector("section.beside h1")?.textContent === "Paint colours");
});

test("Edit moves nothing, what is typed is saved by itself as one step, Escape is the way out", async () => {
  await show(boiler);
  const places = () => page.evaluate(() => JSON.stringify([...document.querySelectorAll("section.beside .ed > *, section.beside aside, section.beside nav")].map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); })));
  const before = await places();
  await page.locator("section.beside").getByRole("button", { name: "Edit" }).click();
  assert.equal(await places(), before);
  await page.locator("section.beside .ed p").first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Å, ä och ö.", { delay: 20 });
  await folderHas(boiler, "Å, ä och ö.");
  await page.keyboard.type(" More.");
  await page.keyboard.press("Escape");
  await folderHas(boiler, "Å, ä och ö. More.");
  assert.equal(await steps(), 1);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "Edit");
  assert.equal(await page.locator("section.beside").count(), 1, "Escape left the text, not the note");
  await page.keyboard.press("Control+z");
  await page.waitForFunction(() => !document.querySelector("section.beside .ed").textContent.includes("och"));
  assert.ok(!(await inFolder()).includes("och"));
});

test("two clicks on a word begin writing there, and two more choose it, with a bar for that", async () => {
  await show(boiler);
  const word = page.locator("section.beside .ed p").first();
  await word.dblclick({ position: { x: 60, y: 12 } });
  await page.waitForFunction(() => document.activeElement.matches("section.beside .ed"));
  assert.equal(await page.evaluate(() => String(getSelection())), "", "the next letter takes nothing away");
  await page.waitForTimeout(600); // or it would be four clicks
  await word.dblclick({ position: { x: 60, y: 12 } });
  const bar = page.getByRole("toolbar", { name: "What to do with these words" });
  await bar.waitFor();
  const over = await page.evaluate(() => {
    const [a, b] = [document.querySelector(".tools[popover]"), getSelection().getRangeAt(0)].map((x) => x.getBoundingClientRect());
    return b.top - a.bottom;
  });
  assert.ok(over >= 0 && over < 12, `it lies beside the words: ${over}`);
  await bar.getByRole("button", { name: /^Bold/ }).click();
  await folderHas(boiler, "The **boiler** showed");
  await bar.getByRole("button", { name: /^List/ }).click();
  await folderHas(boiler, "- The **boiler** showed");
  await bar.getByRole("button", { name: /^Link/ }).click();
  await page.keyboard.type("Lena"); // the field has the keys
  await page.keyboard.press("Enter");
  await folderHas(boiler, "- The **[[Lena|boiler]]** showed");
  await page.keyboard.press("ArrowRight");
  await bar.waitFor({ state: "hidden" });
});

test("a new note may begin with a picture, and undoing it is said and can be taken back", async () => {
  const count = await page.evaluate(() => minna.notes.all.length);
  await page.evaluate(() => minna.run("write"));
  await page.waitForFunction(() => document.activeElement?.matches(".titled .ed"));
  await paste();
  await page.locator(".titled .ed .picture").waitFor();
  await page.keyboard.type("Below it");
  await page.keyboard.press("Escape");
  await page.waitForFunction((n) => minna.notes.all.length === n + 1, count);
  const id = await page.evaluate(() => minna.notes.all.find((n) => n.id.startsWith("inbox/Note") || /pictures/.test(n.title) || /Below/.test(n.title))?.id);
  await folderHas(id, "Below it");
  assert.match(await inFolder(id), /!\[\]\(pictures\/[^)]+\)\n\nBelow it/);
  await page.evaluate(() => minna.undo());
  await say("The note is not in your folder now.");
  await page.locator(".message button", { hasText: "Redo" }).click();
  await page.waitForFunction((n) => minna.notes.all.length === n + 1, count);
  await folderHas(id, "Below it");
});

test("changed by others while somebody writes: put together, and shown where both changed the same", async () => {
  await show(boiler);
  await edit();
  await page.keyboard.type(" Mine");
  await elsewhere(boiler, "Open the small valve", "Slowly open the small valve");
  await page.waitForFunction(() => /Slowly open[^]*Mine/.test(document.querySelector("section.beside .ed").textContent));
  await page.keyboard.type(" too.");
  await folderHas(boiler, "Mine too.");

  await page.evaluate(() => {
    const { write } = minna.core;
    // Somebody else is just before our next save.
    minna.core.write = async (id, head, text) => {
      minna.core.write = write;
      const [now] = await minna.core.read([id]);
      await write(id, now.head, now.text.replace("Mine too.", "Theirs."));
      return write(id, head, text);
    };
  });
  await page.keyboard.type(" Again.");
  await say("This was also changed somewhere else, to:");
  assert.match(await inFolder(), /Mine too\. Again\./);
  assert.match(await page.locator(".clash").innerText(), /Theirs\./);
  await page.locator(".clash").getByRole("button", { name: "Keep both" }).click();
  await folderHas(boiler, "Theirs.");
  const now = await inFolder();
  assert.match(now, /1\.5 bar Mine too\. Again\.\n\nQ: .*\nA: 1\.5 bar Theirs\.\n/);
  assert.equal(await page.locator(".clash").count(), 0);
});

for (const [code, words] of [["busy", "Another program is using the file."], ["full", "The disk is full."], ["folder", "Your notes folder is away."], ["readonly", "This file cannot be changed."]])
  test(`${code}: said calmly, typing goes on, and nothing is lost after a reload`, async () => {
    await show(boiler);
    await edit();
    const broken = () =>
      page.evaluate((code) => {
        minna.core.real ??= minna.core.write;
        minna.core.write = async () => { throw { code, message: code }; };
      }, code);
    await broken();
    await page.keyboard.type(" Not lost");
    await say(words);
    await page.keyboard.type(" at all");
    assert.ok((await shown()).includes("Not lost at all"));
    if (code === "readonly") {
      await page.getByRole("button", { name: "Keep it as a new note" }).click();
      await say("What you wrote is kept as a new note.");
      assert.ok(await page.evaluate(() => minna.core.read(minna.notes.all.filter((n) => n.folder === "inbox").map((n) => n.id)).then((all) => all.some((t) => t.text.includes("Not lost at all")))));
      return;
    }
    await page.reload(); // the core works again
    await ready();
    await folderHas(boiler, "Not lost at all");
  });

test("reloading in the middle of a sentence, in a note and in a new one", async () => {
  await show(boiler);
  await edit();
  await page.keyboard.type(" In the middle of a sen");
  await page.reload();
  await ready();
  await folderHas(boiler, "In the middle of a sen");

  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press("n");
  await page.locator(".titled .ed").waitFor();
  await page.keyboard.type("Half a ti");
  await page.reload();
  await ready();
  await page.waitForFunction(() => document.querySelector(".titled .ed h1")?.textContent === "Half a ti");
  await page.waitForFunction(() => minna.notes.get("inbox/Half a ti"));
  assert.equal(await page.evaluate(() => minna.notes.all.filter((n) => n.title.startsWith("Half")).length), 1);
});

test("a page to write on: the caret is there, the first line is the title, relatives are shown, Escape is done", async () => {
  await page.evaluate(() => minna.go("lisbon"));
  await page.evaluate(() => minna.run("write", "Bread for Sunday"));
  await page.waitForFunction(() => document.activeElement?.matches(".titled .ed"));
  await page.keyboard.press("Enter");
  await page.keyboard.type("Sourdough, slowly.");
  await page.getByRole("button", { name: "Sourdough routine" }).waitFor();
  await page.keyboard.press("Escape");
  await say("Kept in your inbox.");
  assert.equal(await page.evaluate(() => minna.app.page), "lisbon");
  assert.match(await inFolder("inbox/Bread for Sunday"), /^---\ndate: [\d-]+\n---\n# Bread for Sunday\n\nSourdough, slowly\.\n?$/);
  assert.equal(await steps(), 1);
  // Nothing written is no note.
  const count = await page.evaluate(() => minna.notes.all.length);
  await page.evaluate(() => minna.run("write"));
  await page.waitForFunction(() => document.querySelector(".hint") && document.activeElement?.matches(".titled .ed"));
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => minna.app.page === "lisbon");
  assert.equal(await page.evaluate(() => minna.notes.all.length), count);
  // In a part of its own.
  await page.evaluate(() => minna.run("write", "house"));
  await page.waitForFunction(() => document.activeElement?.matches(".titled .ed"));
  await page.keyboard.type("Keys");
  await page.keyboard.press("Control+Enter");
  await say("Kept in The house.");
  assert.ok(await inFolder("The house/Keys"));
});

test("letters typed with the hand somewhere else land in the open text, and a sheet to write on becomes the note", async () => {
  await page.evaluate(() => minna.run("write"));
  await page.locator(".hint").waitFor();
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.type("not enough pressure");
  assert.equal(await page.locator(".titled .ed").innerText(), "not enough pressure");
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Put it here" }).click();
  await page.locator("section").filter({ hasText: "In your inbox" }).waitFor();

  await page.evaluate(() => minna.run("put", "form:write"));
  await page.locator(".hint").waitFor();
  await page.waitForTimeout(300); // its heading has taken the focus
  await page.keyboard.type("Next");
  await page.keyboard.press("Escape");
  await page.locator("section .small b", { hasText: "Next" }).waitFor();
  assert.equal(await page.locator(".write").count(), 0);
});

/** Letters are words, not commands: nothing new has opened. */
const stillHere = async () => assert.deepEqual(await page.evaluate(() => [minna.app.page, document.activeElement.isContentEditable]), ["today", true]);
test("a word is composed while somebody else writes in another paragraph", async () => {
  await show(boiler);
  await edit();
  const cdp = await context.newCDPSession(page);
  const compose = (text) => cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  await compose(" he");
  await elsewhere(boiler, "Open the small valve", "Slowly open the small valve");
  await compose(" hel");
  await page.waitForTimeout(1200); // a save falls in the middle of it
  assert.doesNotMatch(await shown(), /Slowly/, "not while a word is composed");
  await cdp.send("Input.insertText", { text: " hello" });
  await page.waitForFunction(() => /Slowly open[^]* hello/.test(document.querySelector("section.beside .ed").textContent));
  await page.keyboard.type(" you");
  await folderHas(boiler, " hello you");
  assert.match(await inFolder(), /Slowly open the small valve/);
});
test("removed by somebody else while a person writes: the text stays, and the next letters are words", async () => {
  for (const unsaved of [true, false]) {
    await start();
    await show(boiler);
    await edit();
    await page.keyboard.type(" One");
    if (!unsaved) await folderHas(boiler, " One");
    const remove = page.evaluate(async (id) => {
      const [{ head }] = await minna.core.read([id]);
      await minna.core.remove(id, head);
    }, boiler);
    await page.keyboard.type(" note later on", { delay: 15 });
    await remove;
    await page.keyboard.type(", new.", { delay: 15 });
    await stillHere();
    await say("What you wrote is kept as a new note.");
    assert.match(await shown(), / One note later on, new\./);
    const id = await page.evaluate(() => minna.notes.all.find((n) => n.title === "Boiler service").id);
    await page.keyboard.type(" More");
    await folderHas(id, " One note later on, new. More");
    await stillHere();
    assert.equal(await page.evaluate(() => minna.notes.all.filter((n) => n.title === "Boiler service").length), 1);
  }
});
test("a new note on a full disk: Escape says where it is", async () => {
  await page.evaluate(() => {
    minna.core.create = async () => { throw { code: "full", message: "full" }; };
  });
  await page.evaluate(() => minna.run("write"));
  await page.locator(".hint").waitFor();
  await page.keyboard.type("Not lost");
  await page.keyboard.press("Escape");
  await say("Kept on this device, and saved to your folder as soon as it can be.");
  await page.reload();
  await ready();
  await page.waitForFunction(() => minna.notes.get("inbox/Not lost"));
});
test("a box ticked while reading is one step at once", async () => {
  await elsewhere(boiler, "1.5 bar, then", "1.5 bar.\n\n- [ ] ring Lena\n\nThen");
  await elsewhere("The house/Paint colours", "left", "still left"); // so that the box is a sitting of its own
  await show(boiler);
  await page.locator("section.beside .box").click();
  await page.waitForTimeout(150); // long before typing would be saved
  assert.match(await inFolder(), /- \[x\] ring Lena/);
  assert.equal(await steps(), 1);
  await page.keyboard.press("Control+z");
  await folderHas(boiler, "- [ ] ring Lena");
});
test("a pasted picture is kept beside the note and shown", async () => {
  await show(boiler);
  await edit();
  await paste();
  await folderHas(boiler, "![](pictures/");
  await page.waitForFunction(() => document.querySelector("section.beside .ed img")?.naturalWidth === 40);
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(new File(["no"], "x.tiff", { type: "image/tiff" }));
    document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await say("Only png, jpg, gif and webp pictures can be kept.");
});

test("a picture that is slow to save is in the note, also when that is left at once", async () => {
  await page.evaluate(() => {
    const { savePicture } = minna.core;
    minna.core.savePicture = async (...all) => (await new Promise((go) => setTimeout(go, 900)), savePicture(...all));
  });
  await show(boiler);
  await edit();
  await paste();
  await page.evaluate(() => minna.run("open", "People/Lena"));
  await folderHas(boiler, "1.5 bar![](pictures/");
  // A new note with nothing else in it.
  await page.evaluate(() => minna.run("write"));
  await page.waitForFunction(() => document.activeElement?.matches(".titled .ed"));
  const before = await page.evaluate(() => minna.notes.all.map((n) => n.id));
  await paste();
  await page.keyboard.press("Escape");
  await page.waitForFunction((n) => minna.notes.all.length > n, before.length);
  const id = await page.evaluate((before) => minna.notes.all.find((n) => !before.includes(n.id)).id, before);
  await folderHas(id, "![](pictures/");
});

test("the window waits for a picture that is being saved", async () => {
  await show(boiler);
  await edit();
  const text = await page.evaluate(async () => {
    const { savePicture } = minna.core;
    minna.core.savePicture = async (...all) => (await new Promise((go) => setTimeout(go, 700)), savePicture(...all));
    const closed = new Promise((go) => (minna.core.closed = async () => go((await minna.core.read(["The house/Boiler service"]))[0].text)));
    const canvas = Object.assign(document.createElement("canvas"), { width: 40, height: 30 });
    const data = new DataTransfer();
    data.items.add(new File([await new Promise((ok) => canvas.toBlob(ok))], "image.png", { type: "image/png" }));
    document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    dispatchEvent(new Event("closing"));
    return closed;
  });
  assert.match(text, /1\.5 bar!\[\]\(pictures\//);
});
test("a question is made by typing it, in a new note and in an old one", async () => {
  const asked = (id) => page.evaluate(async (id) => (await minna.core.read([id]))[0].text.split("---\n").at(-1), id);
  await page.evaluate(() => minna.run("write", "The oven"));
  await page.waitForFunction(() => document.activeElement?.matches(".titled .ed"));
  for (const line of ["Q: How hot?", "A: 250 degrees, for the first ten minutes, and then 210 until the crust is dark.", "Q: How long?", "A: Forty minutes."]) {
    await page.keyboard.press("Enter");
    await page.keyboard.type(line);
  }
  await page.keyboard.press("Escape");
  await say("Kept in your inbox.");
  assert.match(await asked("inbox/The oven"), /\n\nQ: How hot\?\nA: 250 [^\n]* dark\.\n\nQ: How long\?\nA: Forty minutes\.\n?$/);
});
test("Ctrl Y and Ctrl Shift Z bring back a note, as Redo does", async () => {
  const count = await page.evaluate(() => minna.notes.all.length);
  const there = (n) => page.waitForFunction((n) => minna.notes.all.length === n, n);
  for (const redo of ["Control+y", "Control+Shift+z"]) {
    await page.evaluate(() => minna.run("write"));
    await page.waitForFunction(() => document.activeElement?.matches(".titled .ed"));
    await page.keyboard.type("Bread");
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await say("Kept in your inbox.");
    await there(count + 1);
    await page.keyboard.press("Control+z");
    await there(count);
    await say("The note is not in your folder now.");
    await page.keyboard.press(redo);
    await there(count + 1);
    await page.waitForTimeout(300);
    await page.evaluate(() => minna.undo());
    await there(count);
  }
});

test("a quick note from the bar", async () => {
  const field = page.getByPlaceholder("Write anything");
  await field.fill("Buy yeast");
  await page.reload();
  await ready();
  assert.equal(await field.inputValue(), "Buy yeast");
  await field.press("Enter");
  await say("Kept in your inbox.");
  assert.match(await inFolder("inbox/Buy yeast"), /\nBuy yeast$/);
  assert.equal(await field.inputValue(), "");
  await page.keyboard.type("Nuts for the cake"); // N would be a command
  await page.keyboard.press("Enter");
  await folderHas("inbox/Nuts for the cake", "Nuts for the cake");
  await field.fill("Figs");
  await page.getByRole("button", { name: "Keep", exact: true }).click();
  await page.keyboard.type("Dates");
  assert.equal(await field.inputValue(), "Dates", "ready for the next, also after the button");
  await field.fill("");
  await page.evaluate(() => minna.run("open", "inbox/Buy yeast"));
  await page.locator("section.beside .ed").waitFor();
  assert.equal((await page.locator("section.beside .scroll").innerText()).match(/Buy yeast/g).length, 1, "not both as a title and as text");
});

test("in a list with a note beside it one can go on writing through every save, and when others change the folder", async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => minna.go("part:house"));
  const half = page.locator("main .ed").first();
  await half.waitFor();
  const id = await page.evaluate(() => minna.notes.of("house")[0].id);
  await page.locator("main").getByRole("button", { name: "Edit", exact: true }).click();
  await half.locator("p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" one");
  await folderHas(id, " one"); // saved, and the list has a new idea of the note
  await page.keyboard.type(" two");
  await folderHas(id, " one two");
  // Somebody else makes a note that comes before it in the list.
  await page.evaluate(async () => { await minna.core.create(minna.notes.of("house")[0].folder, "---\ndate: 2026-12-24\n---\n# Newer than all\n\nWords."); });
  await page.waitForFunction(() => minna.notes.of("house")[0].title === "Newer than all");
  await page.keyboard.type(" three");
  await folderHas(id, " one two three");
  // And it is given another name.
  const to = await page.evaluate(async (id) => (await minna.core.rename(id, `${id} again`)).id, id);
  await page.waitForFunction((to) => minna.notes.get(to)?.id === to, to);
  await page.keyboard.type(" four");
  await folderHas(to, " one two three four");
  assert.equal(await page.evaluate(() => minna.notes.all.filter((n) => n.folder === "inbox").length), await page.evaluate(() => minna.notes.all.filter((n) => n.folder === "inbox" && !n.title.includes("four")).length));
});

test("N, and then letters at once: all of them are in the new note", async () => {
  await page.locator(".place").first().focus();
  await page.keyboard.type("nfun begins");
  await page.waitForFunction(() => document.querySelector(".write .ed")?.textContent === "fun begins");
});

test("letters that wait for a sheet are let go when the person goes on to something else", async () => {
  await start({ viewport: { width: 1500, height: 900 } });
  const begin = async () => {
    await page.setViewportSize({ width: 1500, height: 900 });
    await page.evaluate(() => minna.changePage("", (p) => (p.root = { t: "row", size: [0.7, 0.3], kids: [{ t: "leaf", id: "a", on: 0, tabs: [{ id: "a1", part: "house", form: "list" }] }, { t: "leaf", id: "b", on: 0, tabs: [{ id: "b1", part: "news" }] }] })));
    await page.locator('[data-leaf="a"]').getByRole("button", { name: "Edit" }).click();
    await page.keyboard.type("one");
    await page.setViewportSize({ width: 820, height: 600 }); // the half to write in goes away
    await page.locator('[data-leaf="a"] .ed').waitFor({ state: "detached" });
  };
  await begin();
  await page.keyboard.type("two");
  await page.locator("section.beside .ed", { hasText: "onetwo" }).waitFor();
  await page.waitForFunction(() => document.activeElement.matches("section.beside .ed"));
  await page.evaluate(() => minna.run("back"));
  await page.locator("section.beside").waitFor({ state: "detached" });
  await begin();
  await page.keyboard.press("Control+f");
  await page.keyboard.type("nf");
  await page.waitForTimeout(3000);
  assert.equal(await page.locator("section.beside").count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement.value), "nf");
});

test("in a part with one note one can go on writing when a second note comes", async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const id = await page.evaluate(async () => {
    const { id } = await minna.core.create("Alone", "---\ndate: 2026-12-01\n---\n# The only xylophone\n\nWords.");
    await minna.notes.setParts("A part", [...minna.notes.parts, { ...minna.notes.parts[0], id: "xylo", title: "Xylophones", about: "", folders: ["Alone"], form: "list" }]);
    minna.go("part:xylo");
    return id;
  });
  const note = page.locator("main .ed").first();
  await note.waitFor();
  assert.equal(await page.evaluate(() => minna.notes.of("xylo").length), 1);
  await page.locator("main").getByRole("button", { name: "Edit", exact: true }).click();
  await note.locator("p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" one");
  await page.evaluate(() => minna.core.create("Alone", "---\ndate: 2026-12-24\n---\n# A newer xylophone\n\nWords."));
  await page.waitForFunction(() => minna.notes.of("xylo").length === 2);
  await page.keyboard.type(" two");
  await folderHas(id, " one two");
});

test("a removed note says so, and comes back with one undo", async () => {
  await show(boiler);
  const was = await inFolder();
  await page.getByRole("button", { name: "Remove this note" }).click();
  await say("“Boiler service” is removed.");
  assert.equal(await inFolder(), null);
  await page.evaluate(() => minna.undo());
  await page.waitForFunction((id) => minna.notes.get(id), boiler);
  assert.equal(await inFolder(), was);
});

test("what was done outside: undone and done again, one by one or all, and explained when it cannot be", async () => {
  await page.evaluate(() => minna.go("form:night"));
  await page.locator(".night section").first().waitFor();
  assert.equal(await page.locator(".night section").count(), 3, "the note whose words moved is not told twice");
  assert.match(await page.locator(".night .intro").first().innerText(), /^What the agent did: (\d (removed|moved|new|changed)(, |\. ))+/);
  assert.equal(await page.locator(".night .sides").count(), 0, "one line each, until it is opened");
  for (const line of await page.locator(".night h2 button").all()) {
    assert.match(await line.innerText(), /(removed|moved|new|changed) \d\d:\d\d$/);
    await line.click();
  }
  await say("Merged with a note you wrote on 14 October.");
  assert.equal(await page.locator(".night ins").first().innerText(), "at Norr Heating");
  await page.getByRole("button", { name: "Undo the change to Boiler service" }).click();
  await say("Undone. That change is taken back.");
  assert.doesNotMatch(await inFolder(), /Norr Heating/);
  await page.getByRole("button", { name: "Redo the change to Boiler service" }).click();
  await folderHas(boiler, "Norr Heating");
  await page.getByRole("button", { name: "Undo all 3" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".night .off").length === 3);
  assert.ok(await inFolder("inbox/Burro"));
  assert.ok(!(await inFolder("Learning Italian/False friends")).includes("Burro"));
  assert.equal(await inFolder("People and places/Books people recommended"), null);
  await page.evaluate(() => minna.undo());
  await page.waitForFunction(() => document.querySelectorAll(".night .off").length === 0);

  await elsewhere(boiler, "Lena at Norr", "Now Lena at Norr", "app");
  await page.getByRole("button", { name: "Undo the change to Boiler service" }).click();
  await say("This could not be undone.");
  assert.match(await inFolder(), /Now Lena at Norr/);
  await page.getByRole("button", { name: "Keep the earlier text as a note of its own" }).click();
  await say("The earlier text is a note of its own, in your inbox.");
});

test("a change to a note that is gone since is not said to be written in, and its earlier text can be kept", async () => {
  await told([{ id: "901", title: "Milk", kind: "edited", note: "inbox/Milk" }, { id: "902", title: "Tea", kind: "new", note: "inbox/Tea" }]);
  await page.evaluate(() => {
    const side = { 901: { before: "# Milk\n\nAs it was.\n", now: null }, 902: { before: null, now: "# Tea\n\nMine.\n" } };
    minna.core.undo = async (ids) => ({ done: [], refused: ids.map((id) => ({ change: id, note: "inbox/Milk", why: "touched", ...side[id] })), seq: 0 });
  });
  await page.getByRole("button", { name: "Undo the change to Milk" }).click();
  await say("This could not be undone. The note has been taken away since, so nothing was done.");
  await page.getByRole("button", { name: "Keep the earlier text as a note of its own" }).click();
  await say("The earlier text is a note of its own, in your inbox.");
  await page.locator('[data-change="902"]').getByRole("button", { name: /^Undo/ }).click();
  await say("This could not be undone. It has been written in since, so nothing was done.");
  assert.equal(await page.getByRole("button", { name: "Keep the earlier text as a note of its own" }).count(), 0);
});

test("links lead to notes, also to those that do not exist yet, and pictures are shown", async () => {
  await elsewhere(boiler, "1.5 bar, then", "[[Paint colours]] and [[Hot tub]], then");
  await show(boiler);
  assert.equal(await page.locator("section.beside .ed a").first().getAttribute("data-note"), "The house/Paint colours");
  await page.locator("section.beside .ed a.nowhere").click();
  await say("There is no note called “Hot tub” yet.");
  await page.locator("section.beside .ed a").first().click();
  await page.waitForFunction(() => document.querySelector("section.beside h1")?.textContent === "Paint colours");
  await show("People and places/A week in Lisbon");
  await page.waitForFunction(() => document.querySelector("section.beside .ed img")?.naturalWidth > 0);
});

test("what is chosen is marked in the text", async () => {
  await show(boiler);
  await page.evaluate((id) => minna.choose({ label: "Boiler", word: "boiler", notes: [id], from: "diary" }), boiler);
  await page.waitForFunction(() => CSS.highlights.get("picked")?.size > 2);
  assert.deepEqual(await page.evaluate(() => [...CSS.highlights.get("picked")].slice(0, 2).map(String)), ["Boiler", "boiler"]);
  await page.evaluate(() => minna.choose(null));
  await page.waitForFunction(() => CSS.highlights.get("picked").size === 0);
});

test("20,000 words in the app: open, type and save", async () => {
  const id = await page.evaluate(async () => {
    const text = `# Long\n\n${Array.from({ length: 400 }, (_, i) => `Paragraph ${i} ${"with some words å ä ö ".repeat(8)}`).join("\n\n")}\n`;
    return (await minna.core.create("inbox", text)).id;
  });
  await show(id);
  await edit("section.beside .ed p >> nth=200");
  const times = await page.evaluate(async () => {
    const out = [];
    for (let i = 0; i < 60; i++) {
      const from = performance.now();
      document.execCommand("insertText", false, "x");
      document.body.offsetHeight;
      out.push(performance.now() - from);
      await new Promise((ok) => setTimeout(ok, 30));
    }
    return out.sort((a, b) => a - b).map((n) => Math.round(n * 10) / 10);
  });
  console.log(`a letter in 20,000 words: median ${times[30]} ms, slowest ${times.at(-1)} ms`);
  await folderHas(id, "x".repeat(60));
  assert.ok(times[30] < 50);
});

test("the size of text is also that of an open note, with its bar and its menu in place, and of a page to write on", async () => {
  await show(boiler);
  const line = () => page.locator("section.beside .ed p").nth(1).evaluate((e) => parseFloat(getComputedStyle(e).lineHeight) * e.currentCSSZoom); // however wide the note is
  const before = await line();
  await page.evaluate(() => (minna.app.arrangement = { ...minna.app.arrangement, look: { ...minna.app.arrangement.look, size: 3 } }));
  await page.waitForTimeout(200);
  assert.ok(Math.abs((await line()) / before - 1.17) < 0.02, `${before} ${await line()}`);
  const near = (one, other) => page.evaluate(([one, other]) => {
    const [a, b] = [one, other].map((x) => (x ? document.querySelector(x) : getSelection().getRangeAt(0)).getBoundingClientRect());
    return [a.left - b.left, Math.min(Math.abs(b.top - a.bottom), Math.abs(a.top - b.bottom))].map(Math.round);
  }, [one, other]);
  await page.getByRole("button", { name: /Move to another part/ }).click();
  const [x, y] = await near(".menu", ".way .tool");
  assert.ok(Math.abs(x) < 3 && y < 10, `menu ${x} ${y}`);
  await page.keyboard.press("Escape");
  await page.locator("section.beside").getByRole("button", { name: "Edit" }).click();
  await page.locator("section.beside .ed p").first().dblclick({ position: { x: 60, y: 12 } });
  await page.locator(".tools[popover]").waitFor();
  const [, up] = await near(".tools[popover]", "");
  assert.ok(up < 12, `bar ${up}`);
  await page.evaluate(() => minna.run("write", "A title"));
  await page.locator(".write").waitFor();
  assert.ok((await page.locator(".write").evaluate((e) => e.currentCSSZoom)) > 1.1);
});

test("while one writes, Done lies over no line, and the caret is never under it", async () => {
  const id = await page.evaluate(async () => (await minna.core.create("inbox", `# Long\n\n${Array(40).fill("Some words that fill a line and go on to the next one, as words do.").join("\n\n")}`)).id);
  await show(id);
  await page.locator("section.beside").getByRole("button", { name: "Edit" }).click();
  await page.locator("section.beside .ed p").first().click();
  const under = () => page.evaluate(() => {
    const done = [...document.querySelectorAll("section.beside button")].find((b) => b.textContent === "Done").getBoundingClientRect();
    const text = document.querySelector("section.beside .ed").getBoundingClientRect();
    // Where the button is, no letter is seen in the whole width of the text.
    const free = [0.02, 0.5, 0.98].every((x) => !document.elementFromPoint(text.left + text.width * x, done.top + 12).closest(".ed"));
    const caret = getSelection().getRangeAt(0).getClientRects()[0] ?? getSelection().anchorNode.parentElement.getBoundingClientRect();
    return { free, clear: caret.top >= done.bottom };
  });
  for (let i = 0; i < 30; i++) await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(100);
  assert.deepEqual(await under(), { free: true, clear: true });
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press("ArrowUp");
    assert.deepEqual(await under(), { free: true, clear: true }, `up ${i}`);
  }
});

test("a note is moved to another part where it says where it lies, and back with one undo", async () => {
  await show(boiler);
  await edit();
  await page.keyboard.type(" at least");
  await page.getByRole("button", { name: "The house. Move to another part" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Italian" }).click();
  await say("“Boiler service” is in Italian now.");
  const id = await page.evaluate((id) => minna.notes.get(id).id, boiler);
  assert.match(id, /^(?!The house).*\/Boiler service$/);
  await folderHas(id, "1.5 bar at least");
  await page.getByRole("button", { name: "Italian. Move to another part" }).waitFor();
  assert.equal(await page.evaluate(() => minna.app.steps.at(-1).say), "Moving “Boiler service”");
  await page.evaluate(() => minna.undo());
  await folderHas(boiler, "1.5 bar at least");
  await page.getByRole("button", { name: "The house. Move to another part" }).waitFor();
});

test("a note on a page, and one beside it, is still the same when it is moved and another gets its name", async () => {
  for (const [where, at] of [["page", "main [data-leaf]"], ["beside", "section.beside"]]) {
    await start();
    const id = await page.evaluate(async (where) => {
      const { id } = await minna.core.create("inbox", "# Ideas\n\nold words\n");
      if (where === "beside") minna.run("open", id);
      else minna.change("Only this", (draft) => void (draft.pages[0].root = { t: "leaf", id: "one", on: 0, tabs: [{ id: "one", form: "note", note: id }] }));
      return id;
    }, where);
    const sheet = page.locator(at).first();
    await sheet.getByText("old words").waitFor();
    await page.evaluate((id) => minna.core.rename(id, "The house/Ideas"), id);
    assert.equal(await page.evaluate(async () => (await minna.core.create("inbox", "# Ideas\n\nnew words\n")).id), id);
    await page.waitForTimeout(500);
    assert.match(await sheet.innerText(), /old words/, where);
    assert.doesNotMatch(await sheet.innerText(), /new words/, where);
  }
});

test("a link to a title that no file can have leads there also when the heading becomes another", async () => {
  const to = await page.evaluate(async () => (await minna.core.create("The house", "# What helps with colds?\n\nginger tea\n")).id);
  await line();
  await page.keyboard.type("See [[what helps");
  await page.getByRole("option", { name: "What helps with colds?" }).waitFor();
  await page.keyboard.press("Enter");
  await folderHas(boiler, "See [[What helps with colds|What helps with colds?]]");
  await elsewhere(to, "# What helps with colds?", "# Against a cold");
  await page.keyboard.press("Escape");
  const link = page.locator("section.beside .ed").getByText("What helps with colds?");
  assert.equal(await link.innerText(), "What helps with colds?");
  await link.click();
  await page.locator("section.beside .ed").getByText("ginger tea").waitFor();
});

test("the buttons for a table stand just above it, never over its words, and at the foot on a phone", async () => {
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    await start({ viewport });
    const id = await page.evaluate(async () => (await minna.core.create("inbox", "# Trip\n\nWhere we go.\n\n| Day | Place |\n|---|---|\n| Monday | Rome |\n")).id);
    await show(id);
    await page.locator("section.beside").getByRole("button", { name: "Edit" }).click();
    for (const choose of ["click", "dblclick"]) {
      await page.locator("section.beside td").first()[choose](); // the caret, then a word in the second row
      await page.locator(".tools[popover]").waitFor();
      await page.waitForTimeout(200);
      const [bar, table] = await page.evaluate(() => [".tools[popover]", "section.beside table"].map((x) => document.querySelector(x).getBoundingClientRect().toJSON()));
      if (viewport.width > 760) assert.ok(bar.bottom <= table.top && table.top - bar.bottom < 12 && (Math.abs(bar.left - table.left) < 12 || viewport.width - bar.right < 9), JSON.stringify([choose, bar, table]));
      else assert.ok(bar.bottom > viewport.height - 80 && bar.top > table.bottom, JSON.stringify([choose, bar, table]));
    }
  }
});

test("the chosen words become the answer to a question, and the caret waits for it", async () => {
  await page.evaluate(() => minna.allow("flashcards", ""));
  await show(boiler);
  await page.locator("section.beside").getByRole("button", { name: "Edit" }).click();
  await page.locator("section.beside .ed p").first().dblclick({ position: { x: 60, y: 12 } });
  await page.getByRole("button", { name: "Question", exact: true }).click();
  await page.keyboard.type("What broke?");
  await folderHas(boiler, "is broken.\n\nQ: What broke?\nA: boiler\n\nQ: What does");
});

test("a note that was only moved is shown with its words, where it is now, and without signs", async () => {
  await page.evaluate(async () => {
    const { id: one } = await minna.core.create("The house", "Buy milk");
    const { id: two } = await minna.core.create("The house", "# Costs\n\n- [ ] order gasket");
    const change = (id, note, title, more) => ({ id, run: 900, at: Date.now(), by: "outside", note, title, kind: "moved", from: `inbox/${title}`, pieces: [], cut: false, why: "Placed from your inbox.", undone: null, ...more });
    const piece = { before: "## Costs", after: "## Costs\n- [ ] order gasket\n- [x] pay", at: null, from: null };
    minna.core.changes = async () => ({ more: false, list: [change("901", one, "Buy milk"), change("902", two, "Costs", { kind: "edited", from: null, pieces: [piece] })] });
    await minna.core.create("inbox", "Something, so that the list is read again");
    minna.go("form:night");
  });
  await page.getByRole("button", { name: "Buy milk moved" }).click();
  await page.getByRole("button", { name: "Costs changed" }).click();
  await say("After, in The house");
  const words = await page.locator(".night").innerText();
  assert.ok(words.includes("Buy milk") && !words.includes("Taken away."), words);
  assert.match(words, /Costs\n☐ order gasket\n☑ pay/);
  assert.doesNotMatch(words, /##|- \[/);
});

test("a run of 620 notes can be undone whole, and older changes that are not listed are told", async () => {
  await page.evaluate(async () => {
    const list = Array.from({ length: 620 }, (_, i) => ({ id: `${9000 + i}`, run: 900, at: Date.now(), by: "outside", note: `many/N ${i}`, title: `N ${i}`, kind: "new", from: null, pieces: [], cut: false, wrote: "New", why: "", undone: null }));
    minna.core.changes = async (_, by) => (by === "outside" ? { more: true, list } : { more: false, list: [] });
    minna.core.undo = async (ids) => ((window.asked = ids.length), { done: [], refused: [], seq: 0 });
    await minna.core.create("inbox", "Something, so that the list is read again");
    minna.go("form:night");
  });
  await say("There are older changes that are not shown here.");
  await page.getByRole("button", { name: "Undo all 620" }).click();
  await page.waitForFunction(() => window.asked === 620);
});

test("of a long run some are drawn at a time, and all are reached by scrolling, or from the names of those that could not be undone", async () => {
  await page.evaluate(async () => {
    const made = (i, more) => ({ id: `${9000 + i}`, run: 900, at: Date.now(), by: "outside", note: `many/N ${i}`, title: `N ${i}`, kind: "new", from: null, pieces: [], cut: false, wrote: "New", why: "", undone: null, ...more });
    const list = Array.from({ length: 350 }, (_, i) => made(i));
    list.push(made(350, { run: 800, title: "Older" }));
    minna.core.changes = async (_, by) => ({ more: false, list: by === "outside" ? list : [] });
    minna.core.undo = async () => ({ done: [], refused: [{ change: "9340", note: "x", why: "busy", before: null, now: null }], seq: 0 });
    await minna.core.create("inbox", "Something, so that the list is read again");
    minna.go("form:night");
  });
  const rows = page.locator(".night section");
  await rows.first().waitFor();
  assert.ok((await rows.count()) < 250, "not all at once");
  await page.getByRole("button", { name: "Undo all 350" }).click();
  await page.locator(".night p.refused").getByRole("button", { name: "N 340" }).click();
  await page.waitForFunction(() => document.activeElement?.closest("[data-change]")?.dataset.change === "9340");
  await page.waitForFunction(() => {
    const box = document.querySelector(".night").closest(".scroll");
    box.scrollTop = box.scrollHeight;
    return document.querySelectorAll(".night section").length === 351;
  });
  const drawn = await rows.evaluateAll((all) => all.map((e) => +e.dataset.change));
  assert.deepEqual(drawn, Array.from({ length: 351 }, (_, i) => 9000 + i));
});

test("changed pictures are shown before and after, and one without a copy says that it cannot be undone", async () => {
  await page.evaluate(async () => {
    const change = (id, kind, name, picture, more) => ({ id, run: 900, at: Date.now(), by: "outside", note: `The house/pictures/${name}`, title: name, kind, from: null, pieces: [], cut: false, wrote: "", why: "", undone: null, picture, ...more });
    const list = [change("901", "edited", "stairs.png", "yes"), change("902", "removed", "roof.png", "yes"), change("903", "edited", "huge.jpg", "big"), change("904", "new", "door.png", "yes"), change("905", "moved", "wall.png", "yes", { from: "wall.png" })];
    minna.core.changes = async (_, by) => ({ more: false, list: by === "outside" ? list : [], unkept: { count: 5, some: ["The house/pictures/huge.jpg", "a.png", "b.png"] } });
    const dot = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI5IiBoZWlnaHQ9IjkiLz4=";
    minna.core.pictureSides = async (id) => ((window.sides = id), { 902: [dot, null], 904: [null, dot] }[id] ?? [dot, dot]);
    minna.core.undo = async (ids) => ((window.asked = ids), { done: [], refused: ids.filter((id) => id === "901").map((id) => ({ change: id, note: "The house/pictures/stairs.png", why: "touched", before: null, now: null })), seq: 0 });
    await minna.core.create("inbox", "Something, so that the list is read again");
    minna.go("form:night");
  });
  await say("This cannot be undone: Minna keeps no copies of pictures over 10 MB.");
  await say("but has none of huge.jpg, a.png, b.png and 2 more.");
  assert.equal(await page.getByRole("button", { name: "the change to huge.jpg" }).count(), 0);
  await page.getByRole("button", { name: "roof.png removed" }).click();
  await say("The picture was in The house/pictures.");
  await say("Taken away.");
  assert.equal(await page.locator(".night img").count(), 1);
  await page.getByRole("button", { name: "wall.png moved" }).click();
  await say("It was in your folder, and is in The house/pictures now.");
  assert.equal(await page.locator(".night img").count(), 3);
  // Only what can be undone.
  await page.getByRole("button", { name: "Undo all 4" }).click();
  await page.waitForFunction(() => window.asked?.join() === "901,902,904,905");
  await say("The picture has been changed since, so nothing was done.");
});

test("a removed note is not shown whole, and one change alone is open", async () => {
  await page.evaluate(async () => {
    const { id, head } = await minna.core.create("The house", `# Long\n\nFirst of all. ${"Many words. ".repeat(200)}The end.`);
    await minna.core.remove(id, minna.notes.get(id)?.head ?? head);
    const change = { id: "901", run: 900, at: Date.now(), by: "outside", note: id, title: "Long", kind: "removed", from: null, pieces: [], cut: false, why: "", undone: null };
    minna.core.changes = async () => ({ more: false, list: [change] });
    await minna.core.create("inbox", "Something, so that the list is read again");
    minna.go("form:night");
  });
  await say("There is more. Undo brings all of it back.");
  const words = await page.locator(".night").innerText();
  assert.match(words, /1 removed\./);
  assert.ok(words.includes("First of all.") && !words.includes("The end.") && words.length < 900, words);
});

const line = async () => {
  await show(boiler);
  await edit();
  await page.keyboard.press("Enter");
};
test("a +, beside an empty line: a table, a line, a heading, and a picture from the computer", async () => {
  await line();
  const plus = page.getByRole("button", { name: "Add a table, a picture or something else" });
  await plus.click();
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await page.keyboard.type("Pump");
  await page.keyboard.press("Tab");
  await page.keyboard.type("Cost");
  await folderHas(boiler, "| Pump | Cost |\n| --- | --- |\n|");
  assert.equal(await plus.count(), 0);
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await plus.click();
  await page.getByRole("button", { name: "Line", exact: true }).click();
  await page.keyboard.type("Below");
  await folderHas(boiler, "***\n\nBelow");
  await page.keyboard.press("Enter");
  await plus.click();
  await page.getByRole("button", { name: "Heading (Ctrl Alt 2)" }).click();
  await page.keyboard.type("Pictures");
  await folderHas(boiler, "## Pictures");
  await page.keyboard.press("Enter");
  await plus.click();
  const asked = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Picture", exact: true }).click();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  await (await asked).setFiles({ name: "pump.png", mimeType: "image/png", buffer: png });
  await folderHas(boiler, "![pump](");
});

test("after [[ the notes of the open space come first, and then those of others", async () => {
  await page.evaluate(async () => {
    await minna.notes.create("# Zebra far", "Diary");
    await minna.notes.create("# A zebra near", "The house");
    const id = minna.notes.partOf({ folder: "The house" }).id;
    const others = minna.notes.parts.map((p) => p.id).filter((p) => p !== id);
    minna.change("Two spaces", (draft) => void Object.assign(draft, { space: "one", spaces: [{ id: "one", name: "One", parts: [id] }, { id: "two", name: "Two", parts: others, pages: [], look: draft.look }] }));
  });
  await line();
  await page.keyboard.type("[[zebra");
  const all = page.getByRole("listbox", { name: "Notes it may lead to" }).getByRole("option");
  await all.nth(1).waitFor();
  assert.deepEqual((await all.allInnerTexts()).map((t) => /A zebra near|Zebra far/.exec(t)[0]), ["A zebra near", "Zebra far"]);
});

test("after [[ and behind Link the notes it may be are shown, for the arrow keys and the mouse", async () => {
  await line();
  const list = page.getByRole("listbox", { name: "Notes it may lead to" });
  await page.keyboard.type("See [[paint");
  await list.getByRole("option").first().filter({ hasText: "Paint colours" }).waitFor();
  await page.keyboard.press("Enter");
  await page.keyboard.type(" soon");
  await folderHas(boiler, "See [[Paint colours]] soon");
  assert.equal(await list.count(), 0);
  await page.keyboard.type(" [[");
  await list.waitFor();
  const titles = await list.getByRole("option").allInnerTexts();
  assert.ok(titles.length > 2);
  await page.keyboard.press("ArrowDown");
  assert.equal(await list.getByRole("option").nth(1).getAttribute("aria-selected"), "true");
  await page.keyboard.press("Escape");
  await list.waitFor({ state: "detached" });
  await page.keyboard.type("paint");
  assert.equal(await list.count(), 0, "put away until the next one");
  await page.keyboard.press("Enter");
  await page.keyboard.type("gasket");
  for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowLeft");
  await page.getByRole("button", { name: "Link to a page or a note" }).click();
  await page.keyboard.type("colours paint");
  await list.getByRole("option", { name: "Paint colours" }).click();
  await folderHas(boiler, "[[Paint colours|gasket]]");
  await page.getByRole("button", { name: "Link to a page or a note" }).click();
  await page.keyboard.type("minna.se");
  assert.equal(await list.count(), 0, "an address is no title");
  await page.keyboard.press("Enter");
  await folderHas(boiler, "[gasket](https://minna.se)");
});

test("a link leads where Markdown means, and mail and what hides something is told of when it is pressed", async () => {
  const words = {
    amp: ["https://minna.test/?a=1&amp;b=2&copy=3", "https://minna.test/?a=1&b=2&copy=3"],
    esc: ["https://minna.test/a\\_b\\&amp;", "https://minna.test/a_b&amp;"],
    angle: ["<https://minna.test/c>", "https://minna.test/c"],
    title: ['https://minna.test/d "D"', "https://minna.test/d"],
    mail: ["mailto:a@b.test", "address for mail"],
    hides: ["https://bank.test@minna.test/", "hides where it leads"],
    long: [`https://minna.test/${"a".repeat(2000)}`, "too long"],
  };
  await elsewhere(boiler, "A: 1.5 bar", `A: 1.5 bar ${Object.entries(words).map(([w, [as]]) => `[${w}](${as})`).join(" ")}`);
  await show(boiler);
  for (const [word, [, to]] of Object.entries(words)) {
    const link = page.locator("section.beside .ed").getByText(word, { exact: true });
    if (to.startsWith("https")) assert.equal(await link.getAttribute("href"), to);
    await link.click();
    if (!to.startsWith("https")) await say(to);
  }
  assert.equal(context.pages().length, 1);
  await folderHas(boiler, "?a=1&amp;b=2");
});

test("the first note of one's own part is written below its name, and is none without more words", async () => {
  const write = () => page.evaluate(async () => {
    const [part] = minna.notes.parts;
    await minna.notes.setParts("Choir", [...minna.notes.parts, { ...part, id: "choir", title: "Choir", folders: [], about: "Choir" }]);
    await minna.run("write", "choir");
  });
  await write();
  await page.locator(".write .ed").waitFor();
  await page.waitForTimeout(400);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => minna.notes.all.some((n) => n.title === "Choir")), false);
  await page.evaluate(() => minna.run("write", "choir"));
  await page.locator(".write .ed").waitFor();
  await page.waitForTimeout(400);
  await page.keyboard.type("Rehearsal");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => minna.notes.all.some((n) => n.title === "Choir"));
  assert.match(await inFolder(await page.evaluate(() => minna.notes.all.find((n) => n.title === "Choir").id)), /# Choir\n\nRehearsal/);
});

test("a narrow note keeps its Edit, and E writes in the one that is open", async () => {
  await start({ viewport: { width: 1200, height: 800 } });
  await page.evaluate((id) => minna.changePage("", (p) => (p.root = { t: "row", size: [0.27, 0.73], kids: [{ t: "leaf", id: "narrow", on: 0, tabs: [{ id: "n1", form: "note", note: id }] }, { t: "leaf", id: "b", on: 0, tabs: [{ id: "b1", part: "news" }] }] })), boiler);
  const sheet = page.locator('[data-leaf="narrow"]');
  const [inside, button] = await Promise.all([sheet.boundingBox(), sheet.getByRole("button", { name: "Edit" }).boundingBox()]);
  assert.ok(inside.width < 300, String(inside.width));
  assert.ok(button.x + button.width <= inside.x + inside.width, JSON.stringify([inside, button]));
  await sheet.locator(".grip").focus();
  await page.keyboard.press("e");
  await page.waitForFunction(() => document.activeElement.matches("[data-leaf=narrow] .ed"));
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" eels");
  await folderHas(boiler, " eels");
  assert.doesNotMatch(await inFolder(), /e eels/);
});

test("Ctrl Z right after Enter in the quick field takes that note away, and Ctrl Y brings it back", async () => {
  const field = page.getByRole("textbox", { name: "Write a quick note" });
  await field.fill("Buy a gasket");
  await field.press("Enter");
  const there = (yes) => page.waitForFunction((yes) => minna.notes.all.some((n) => n.title === "Buy a gasket") === yes, yes);
  await there(true);
  await say("Kept in your inbox.");
  await field.press("Control+z");
  await there(false);
  await field.press("Control+y");
  await there(true);
  await field.pressSequentially("abc");
  await field.press("Control+z");
  assert.notEqual(await field.inputValue(), "abc");
  await there(true);
});

test("a long title is set smaller", async () => {
  const id = await page.evaluate(async () => (await minna.core.create("inbox", "# Everything the electrician said about the old wiring in the kitchen and why it must be done before spring\n\nCall.")).id);
  await show(id);
  assert.ok((await page.locator("section.beside h1").evaluate((e) => e.getBoundingClientRect().height)) <= 4 * 32);
});

test("enough contrast in light and dark, and nothing cut, from phone to large", async () => {
  const pages = [() => minna.run("open", "The house/Boiler service"), () => minna.go("form:night"), () => minna.run("write", "A title")];
  for (const colorScheme of ["light", "dark"])
    for (const viewport of [{ width: 390, height: 844 }, { width: 1024, height: 700 }, { width: 1920, height: 1080 }]) {
      await start({ viewport, colorScheme, reducedMotion: "reduce" });
      for (const go of pages) {
        await page.evaluate(go);
        await page.waitForTimeout(300);
        const bad = await page.evaluate(() => {
          const c = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
          const rgb = (colours) => {
            c.clearRect(0, 0, 1, 1);
            for (const colour of colours) { c.fillStyle = colour; c.fillRect(0, 0, 1, 1); }
            return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3);
          };
          const light = (x) => x.map((v) => ((v /= 255), v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0);
          const out = [];
          for (const root of document.querySelectorAll(".paper, .night, .write")) {
            if (root.matches(".paper") && !root.querySelector(".ed")) continue;
            for (const e of root.querySelectorAll("*")) {
              if (![...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) || !e.offsetParent) continue;
              const under = [];
              for (let x = e; x; x = x.parentElement) under.unshift(getComputedStyle(x).backgroundColor);
              const back = rgb(["white", ...under]);
              const [a, b] = [light(back), light(rgb([`rgb(${back})`, getComputedStyle(e).color]))];
              const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
              if (ratio < 4.5) out.push(`${ratio.toFixed(2)} ${e.textContent.slice(0, 30)}`);
              if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline") out.push(`cut: ${e.textContent.slice(0, 30)}`);
            }
          }
          return out;
        });
        assert.deepEqual(bad, [], `${colorScheme} ${viewport.width} ${go}`);
      }
    }
});

test("written, Done, and written again: Ctrl Z takes the last sitting only, and redo ends where undo began", async () => {
  await show(boiler);
  const was = await inFolder();
  const write = async (word) => {
    await edit();
    await page.keyboard.type(` ${word}`);
    await page.locator("section.beside").getByRole("button", { name: "Done" }).click();
    await folderHas(boiler, word);
  };
  const press = async (key, times) => {
    for (let i = 0; i < times; i++) await page.keyboard.press(key);
  };
  await write("ONE");
  await write("TWO");
  await press("Control+z", 1);
  await page.waitForFunction(() => minna.app.undone.length === 1);
  assert.match(await inFolder(), /ONE(?! TWO)/);
  await write("THREE");
  assert.equal(await steps(), 2);
  await press("Control+z", 3);
  await page.waitForFunction(() => minna.app.undone.length === 2);
  assert.equal(await inFolder(), was);
  await press("Control+y", 3);
  await page.waitForFunction(() => minna.app.steps.length === 2);
  assert.match(await inFolder(), /ONE THREE/);
});

test("What changed says where a note was, also when the agent wrote in it", async () => {
  await page.evaluate(() => {
    const { changes } = minna.core;
    minna.core.changes = async (since, by) => {
      const { list, more } = await changes(since, by);
      return { more, list: list.map((c) => (c.note === "The house/Boiler service" ? { ...c, kind: "moved", from: "inbox/Untitled" } : c)) };
    };
    minna.notes.apply({ seq: 9e9, by: "outside", renamed: [], files: [], notes: [], removed: [], parts: null, stale: { questions: false, index: false, changes: true, plugins: false } });
    minna.go("form:night");
  });
  await page.locator(".night h2 button", { hasText: "Boiler service" }).filter({ hasText: "moved" }).click();
  await say("It was called “Untitled”, in your inbox, and is in The house now.");
});

test("What changed shows what the agent wrote in a new note, also when the person has written in it", async () => {
  await page.evaluate(async () => {
    const { note } = (await minna.core.changes(0, "outside")).list.find((c) => c.kind === "new");
    const [{ head }] = await minna.core.read([note]);
    await minna.core.write(note, head, "# Books people recommended\n\nAll of it is mine now.");
    minna.go("form:night");
  });
  await page.getByRole("button", { name: / new \d/ }).click();
  await say("Start with the one Lena mentioned.");
  assert.doesNotMatch(await page.locator(".night").innerText(), /mine now/);
});

test("two clicks beside a line put the caret at its end, also after the last one, and nothing is joined", async () => {
  const text = "# Buns\n\nMakes 40.\n\nWarm the milk.\n\n- one\n- two\n\nLast line here.\n";
  for (const writes of [false, true])
    for (const [line, dy] of [["Buns", 0], ["Makes 40.", 0], ["Makes 40.", 26], ["one", 0], ["Last line here.", 0]]) {
      const id = await page.evaluate(async (text) => (await minna.core.create("The house", text)).id, text);
      await show(id);
      if (writes) await page.locator("section.beside").getByRole("button", { name: "Edit" }).click();
      const [x, y] = await page.locator("section.beside .ed").getByText(line, { exact: true }).last().evaluate((e) => {
        const range = document.createRange();
        range.selectNodeContents(e);
        const r = range.getBoundingClientRect();
        return [r.right, (r.top + r.bottom) / 2];
      });
      await page.mouse.dblclick(x + 120, y + dy);
      await page.waitForFunction(() => document.activeElement.matches("section.beside .ed"));
      await page.keyboard.type("XY");
      const now = await page.evaluate(() => [...document.querySelectorAll("section.beside .ed > :not(ul), section.beside .ed li")].map((e) => e.textContent));
      const lines = ["Buns", "Makes 40.", "Warm the milk.", "one", "two", "Last line here."];
      const at = lines.findIndex((l, i) => now[i] === `${l}XY`); // below a line it may be the next one
      assert.ok(dy ? at >= 0 : lines[at] === line, `${line} ${writes}: ${now.join("|")}`);
      assert.deepEqual(now.map((t) => t.replace("XY", "")), lines);
      await page.keyboard.press("Escape");
    }
});

test("keys reach the text also when the choice goes past its edge", async () => {
  await show(boiler);
  await edit();
  await page.evaluate(() => {
    const [text] = [document.querySelector("section.beside .ed").lastElementChild.firstChild];
    const out = [...document.querySelectorAll("section.beside button")].at(-1);
    getSelection().setBaseAndExtent(text, 4, out, 0);
  });
  await page.keyboard.type("XY");
  await folderHas(boiler, "\nLenaXY\n");
});

test("E writes only in the sheet where the keyboard is", async () => {
  await page.evaluate(() => minna.go("part:house"));
  await page.waitForTimeout(500);
  await page.evaluate(() => minna.changePage("", (p) => (p.root = { t: "row", size: [0.5, 0.5], kids: [{ t: "leaf", id: "a", on: 0, tabs: [{ id: "a1", form: "note", note: "The house/Boiler service" }] }, { t: "leaf", id: "b", on: 0, tabs: [{ id: "b1", part: "news" }] }] })));
  await page.locator('[data-leaf="a"] .ed').waitFor();
  for (const place of ['[data-drag="part:house"]', '[data-leaf="b"] [data-drag]']) {
    await page.locator(place).first().focus();
    await page.keyboard.type("eel");
    assert.equal(await page.locator(".ed[contenteditable]").count(), 0, place);
  }
  // One that was just opened has the keyboard, from a click too.
  await page.locator('[data-leaf="a"]').getByRole("button", { name: /Paint colours/ }).first().click();
  await page.locator("section.beside .ed").waitFor();
  await page.waitForTimeout(400);
  await page.keyboard.press("e");
  await page.waitForFunction(() => document.activeElement.matches("section.beside .ed"));
});

test("writing that was undone is found in What changed, also when Redo has forgotten it", async () => {
  const at = async (id) => { await show(id); await edit("section.beside .ed p >> nth=0"); };
  await at(boiler);
  await page.keyboard.type(" Heron words.");
  await folderHas(boiler, "Heron words.");
  for (let i = 0; i < 2; i++) await page.keyboard.press("Escape");
  await page.evaluate(() => minna.undo());
  const id = await page.evaluate(async () => { const { id } = await minna.notes.create("# A long thought\n\nAll of what I meant to say."); await minna.undo(); return id; });
  assert.equal(await inFolder(id), null);
  await page.evaluate(() => minna.notes.create("# Another"));
  assert.equal(await page.evaluate(() => minna.app.undone.length), 0, "nothing to redo");
  await page.evaluate(() => minna.go("form:night"));
  await page.getByRole("heading", { name: "What you undid" }).waitFor();
  await say("All of what I meant to say.");
  await page.waitForFunction(() => [...document.querySelectorAll(".night ins")].some((e) => e.textContent.includes("Heron words.")));
  await page.getByRole("button", { name: "Bring back what you wrote in A long thought" }).click();
  await folderHas(id, "All of what I meant to say.");
  await page.getByRole("button", { name: "Bring back what you wrote in Boiler service" }).click();
  await folderHas(boiler, "Heron words.");
  await page.getByRole("heading", { name: "What you undid" }).waitFor({ state: "detached" });
});

test("the signs of a list, typed in one, are not words, and a note is not proposed to itself", async () => {
  await line();
  await page.keyboard.type("- one");
  await page.keyboard.press("Enter");
  await page.keyboard.type("- two");
  await folderHas(boiler, "- one\n- two\n");
  for (let i = 0; i < 2; i++) await page.keyboard.press("Enter");
  await page.keyboard.type("1. first");
  await page.keyboard.press("Enter");
  await page.keyboard.type("2. second");
  await folderHas(boiler, "1. first\n2. second\n");
  await page.keyboard.type(" [[boiler");
  await page.waitForTimeout(200);
  assert.equal(await page.getByRole("option", { name: /^Boiler service/ }).count(), 0);
});

test("the keyboard stays in the list after an undo, also when the button that was pressed is gone", async () => {
  await page.evaluate(async () => {
    const change = (id, name, picture) => ({ id, run: 900, at: Date.now(), by: "outside", note: name, title: name, kind: "edited", from: null, pieces: [], cut: false, wrote: "", why: "", undone: null, picture });
    let list = [change("901", "stairs.png", "yes"), change("902", "roof.png", "yes"), change("903", "A note")];
    const mine = { ...change("800", "Mine"), run: 800, by: "app", undone: "801" };
    let own = [mine, { ...mine, id: "810", title: "Mine too", undone: "811" }];
    minna.core.changes = async (_, by) => ({ more: false, list: by === "outside" ? list : own });
    minna.core.pictureSides = async () => [null, null];
    minna.core.undo = async (ids) => {
      await new Promise((ok) => setTimeout(ok, 100));
      list = list.map((c) => (ids.includes(c.id) ? { ...c, undone: `1${c.id}` } : ids.includes(c.undone) ? { ...c, undone: null } : c));
      own = own.filter((c) => !ids.includes(c.undone));
      await minna.core.create("inbox", "Something, so that the list is read again");
      return { done: ids.map((id) => ({ change: id, by: `1${id}`, note: "x" })), refused: [], seq: 0 };
    };
    await minna.core.create("inbox", "Something, so that the list is read again");
    minna.go("form:night");
  });
  const press = async (name) => {
    await page.getByRole("button", { name, exact: true }).focus();
    await page.keyboard.press("Enter");
  };
  const has = (label) => page.waitForFunction((l) => document.activeElement?.ariaLabel === l, label);
  for (const what of ["stairs.png", "A note"]) {
    await press(`Undo the change to ${what}`);
    await has(`Redo the change to ${what}`);
    await page.waitForTimeout(150);
    await has(`Redo the change to ${what}`);
    await page.keyboard.press("Enter");
    await has(`Undo the change to ${what}`);
    await page.waitForTimeout(150);
  }
  // These two go when they are pressed.
  await press("Undo all 3");
  await has("Redo the change to stairs.png");
  await press("Bring back what you wrote in Mine");
  await has("Bring back what you wrote in Mine too");
});

/** What others did, told by the test. `answer`: what `undo` says of each id that is not simply done. */
const told = (list, answer = {}) => page.evaluate(async ([list, answer]) => {
  const change = (c) => ({ run: 900, at: Date.now(), by: "outside", note: `The house/${c.title}`, kind: "edited", from: null, pieces: [], cut: false, wrote: "", why: "", undone: null, ...c });
  const again = () => minna.core.create("inbox", "Something, so that the list is read again");
  window.asked = [];
  window.tell = (list) => ((window.list = list.map(change)), again());
  minna.core.changes = async (_, by) => ({ more: false, list: by === "outside" ? window.list : [] });
  minna.core.undo = async (ids) => {
    window.asked.push(ids.join());
    const no = ids.filter((id) => answer[id]);
    return { done: ids.filter((id) => !answer[id]).map((id) => ({ change: id, by: `1${id}`, note: "x" })), refused: no.map((id) => ({ change: id, note: "x", why: answer[id], before: "Before", now: "Now" })), seq: 0 };
  };
  await window.tell(list);
  minna.go("form:night");
}, [list, answer]);
const asked = (ids) => page.waitForFunction((ids) => window.asked.at(-1) === ids, ids);

test("one paragraph is undone and done again, and what cannot be alone has no button", async () => {
  const piece = (n, more) => ({ before: `Before ${n}`, after: `After ${n}`, at: null, from: null, ...more });
  const one = (more = {}) => ({ id: "901", title: "Costs", why: "Tidied.", pieces: [piece(1, { id: "901:a.0", ...more }), piece(2), piece(3, { id: "901:c.0" })] });
  await told([one()], { "901:c.0": "touched" });
  const only = page.getByRole("button", { name: /only paragraph/ });
  await only.first().waitFor();
  assert.equal(await only.count(), 2);
  await page.getByRole("button", { name: "Undo only paragraph 1 of Costs" }).focus();
  await page.keyboard.press("Enter");
  await asked("901:a.0");
  await page.evaluate((l) => window.tell(l), [one({ undone: "950" })]);
  const redo = page.getByRole("button", { name: "Redo only paragraph 1 of Costs" });
  await redo.waitFor();
  assert.ok(await redo.evaluate((b) => b === document.activeElement), "the keyboard stays");
  assert.equal(await page.locator(".night .off").count(), 1, "only that one is struck");
  await page.keyboard.press("Enter");
  await asked("950");
  // One that cannot be done again now, since the words would be there twice.
  await page.evaluate((l) => window.tell(l), [one({ id: null, undone: "950" })]);
  await page.locator(".night .off", { hasText: "Undone." }).waitFor();
  assert.equal(await only.count(), 1);
  await page.evaluate((l) => window.tell(l), [one({ undone: "950" })]);
  await page.waitForFunction(() => document.querySelectorAll("button[aria-label*='only paragraph']").length === 2);
  // One that is refused says so, and the others are still there.
  await page.getByRole("button", { name: "Undo only paragraph 3 of Costs" }).click();
  await say("This could not be done. The same paragraph has been written in since");
  assert.equal(await only.count(), 2);
  await page.evaluate((l) => window.tell(l), [{ ...one({ undone: "950" }), undone: "960" }]);
  await page.locator(".night section.off").waitFor();
  assert.equal(await only.count(), 0, "all of it is undone");
});

test("back to the version in between, of one note or of a whole run", async () => {
  const at = new Date();
  at.setHours(14, 0, 0, 0);
  const min = (n) => at.getTime() + n * 60_000;
  const list = [
    { id: "904", title: "Later", at: min(9), kind: "new" },
    { id: "903", title: "Both", at: min(8), steps: [{ id: "903@1", at: min(0) }, { id: "903@2", at: min(1) }], pieces: [{ before: "a", after: "b", at: null, from: null }] },
    { id: "902", title: "Early", at: min(1) },
    { id: "905", title: "Whole", at: min(9), began: min(0) },
  ];
  await told(list);
  const run = page.getByRole("button", { name: "Undo only what came after 14:01" });
  await run.click();
  await asked("904,903@2");
  assert.equal(await page.getByText("Go back to how it was").count(), 0, "not before it is opened");
  await page.getByRole("button", { name: "Both changed" }).click();
  await page.getByRole("button", { name: "Go back to how Both was at 14:00" }).click();
  await asked("903@1");
  await page.evaluate((l) => window.tell(l), [list[2], { ...list[1], steps: undefined, back: { at: min(0), by: "970" } }]);
  await say("What came after 14:00 is undone.");
  await page.getByRole("button", { name: "Both changed 14:00" }).waitFor();
  assert.equal(await run.count(), 0, "nothing came later any more");
  await page.getByRole("button", { name: "Redo it" }).click();
  await asked("970");
  // The usual thing is where it was.
  await page.getByRole("button", { name: "Undo all 2" }).click();
  await asked("902,903");
});

test("what cannot go back to in between is left out, and that is said", async () => {
  const at = new Date();
  at.setHours(14, 0, 0, 0);
  const min = (n) => at.getTime() + n * 60_000;
  const lost = { id: "903", title: "Tides", at: min(9), began: min(0), steps: [{ id: "903@1", at: min(0) }, { id: null, at: min(1) }] };
  const kept = { id: "904", title: "Both", at: min(8), began: min(1), steps: [{ id: "904@1", at: min(1) }] };
  await told([lost, kept]);
  await say("“Tides” stays as it is, since there is no copy from in between.");
  const run = page.getByRole("button", { name: "Undo only what came after 14:01" });
  await run.click();
  await asked("904@1"); // not what it was even earlier
  await page.getByRole("button", { name: "Tides changed" }).click();
  await page.getByRole("button", { name: "Go back to how Tides was at 14:00" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Go back to how Tides was" }).count(), 1);
  await page.evaluate((l) => window.tell(l), [lost, { ...lost, id: "905", title: "Third" }, kept]);
  await say("2 of them stay as they are, since");
  // With nothing that can go back there is no button that does nothing.
  await page.evaluate((l) => window.tell(l), [lost]);
  await page.waitForFunction(() => document.querySelectorAll(".night section").length === 1);
  assert.equal(await run.count(), 0);
});

test("when words went from one note to another, undo of the second says that they are nowhere, and offers the first", async () => {
  const roof = { id: "901", title: "Roof" };
  const plan = (more) => ({ id: "902", title: "Plan", undone: "950", ...more });
  await told([plan({ strays: ["901"] }), roof]);
  const row = page.locator('[data-change="902"]');
  const line = row.getByText("Words that came from “Roof” went with it, and are not there either now.");
  await line.waitFor();
  await row.getByRole("button", { name: "Undo that change too" }).click();
  await asked("901");
  await told([plan(), roof]);
  await row.waitFor();
  assert.equal(await line.count(), 0);
});

test("what could not be undone is said also to somebody who went somewhere else meanwhile", async () => {
  await told([{ id: "903", title: "Draft", kind: "new" }], { 903: "gone" });
  await page.getByRole("button", { name: "Undo the change to Draft" }).click();
  await say("It is gone already, so there was nothing left to undo.");
  await told([{ id: "901", title: "Costs" }, { id: "902", title: "Milk" }], { 902: "busy" });
  await page.evaluate(() => {
    const undo = minna.core.undo;
    minna.core.undo = (ids) => new Promise((done) => (window.go = () => done(undo(ids))));
  });
  await page.getByRole("button", { name: "Undo all 2" }).click();
  await page.waitForFunction(() => window.go);
  await page.evaluate(() => minna.go("today"));
  await page.locator(".night").waitFor({ state: "detached" });
  await page.evaluate(() => window.go());
  await say("“Milk” could not be undone.");
  await page.getByRole("button", { name: "See why" }).click();
  await say("Not everything could be done. Look at");
  await say("Another program is using the file.");
  // It is not there for ever.
  await page.evaluate(() => minna.go("today"));
  await page.locator(".night").waitFor({ state: "detached" });
  await page.evaluate(() => minna.go("form:night"));
  await page.locator(".night section").first().waitFor();
  assert.equal(await page.locator(".night .refused").count(), 0);
});

test("reasons, old names and what could not be done are seen without opening anything", async () => {
  const why = "Moved next to the others, since it is about the same thing. ".repeat(5);
  await told([
    { id: "901", title: "Boiler", kind: "moved", note: "The house/Boiler", from: "The house/Heating", why },
    { id: "902", title: "Milk", kind: "moved", note: "The house/Milk", from: "inbox/Milk" },
    { id: "903", title: "Costs", kind: "moved", note: "The house/Costs", from: "inbox/Money" },
    { id: "904", title: "Old name", kind: "moved", note: "The house/New name", from: "The house/Old name" },
    { id: "905", title: "Old one", kind: "moved", note: "The house/New one", from: "inbox/Old one" },
    ...Array.from({ length: 30 }, (_, i) => ({ id: `${910 + i}`, title: `N ${i}`, why: "Tidied." })),
  ], { 903: "taken", 939: "touched" });
  await say("It was called “Heating”. Moved next to");
  await page.getByRole("button", { name: /^Boiler renamed/ }).waitFor();
  await say("It was in your inbox.");
  await say("It was called “Money”, in your inbox.");
  await say("Its file was called “Old name”, and is “New name” now.");
  await say("Its file was called “Old one”, and is “New one” now. It was in your inbox.");
  await say("Tidied.");
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    const row = await page.locator('[data-change="901"] .head p').evaluate((e) => [e.offsetHeight, e.scrollHeight > e.clientHeight, document.documentElement.scrollWidth > innerWidth]);
    assert.ok(row[0] < 60 && !row[2] && (width > 390 || row[1]), `two lines at ${width}: ${row}`);
  }
  assert.equal(await page.locator(".night [role=alert]").count(), 0);
  await page.getByRole("button", { name: "Undo all 35" }).click();
  const top = page.locator(".night [role=alert]");
  await top.waitFor();
  assert.equal(await top.innerText(), "Not everything could be done. Look at Costs, N 29.");
  await top.getByRole("button", { name: "N 29" }).click();
  assert.ok(await page.locator('[data-change="939"] h2 button').evaluate((b) => b === document.activeElement && b.getBoundingClientRect().top < innerHeight));
  await say("The same paragraph has been written in since");
});

test("one press opens the one link it went down on, however the browser passes it on", async () => {
  // In the app this runs in a world that plugins cannot reach. Here it is the page's own, to see what it takes for a press.
  await page.addInitScript(() => (window.minnaPressed = (told) => (window.opened ??= []).push(told.split(" ")[1])));
  await page.addInitScript({ path: "src-tauri/src/pressed.js" });
  await page.reload();
  await page.waitForFunction(() => window.minna?.notes.all.length);
  await page.evaluate(() => {
    customElements.define("x-box", class extends HTMLElement { static formAssociated = true; constructor() { super(); this.attachInternals(); } });
    const box = Object.assign(document.createElement("div"), { id: "box" });
    for (const [k, v] of Object.entries({ position: "fixed", inset: "0", zIndex: 1e9, background: "#fff" })) box.style[k] = v;
    // Each link has a box that a label names, and a label that names the box in the next one.
    let chain = "";
    for (let i = 0; i < 50; i++) chain += `<a href="https://a.test/c${i}"><label for="x${i + 1}"><x-box id="x${i}">.</x-box></label></a> `;
    box.innerHTML = `<label for="x0" id="words">plain words</label><p><a id="one" href="https://a.test/one"><label for="x0">one</label></a></p><p><a id="two" href="https://a.test/two">two</a></p><p id="none">none</p>${chain}<x-box id="x50"></x-box>`;
    document.body.append(box);
    addEventListener("click", (e) => e.preventDefault());
  });
  const spot = async (id) => { const b = await page.locator(id).boundingBox(); return [b.x + 5, b.y + b.height / 2]; };
  const opened = () => page.evaluate(() => (window.opened ?? []).splice(0).map((x) => x.replace("https://a.test/", "")).join());
  const drag = async (from, to) => { await page.mouse.move(...(await spot(from))); await page.mouse.down(); await page.mouse.move(...(await spot(to))); await page.mouse.up(); };
  await page.mouse.click(...(await spot("#words")));
  assert.equal(await opened(), "", "a press on words, passed on through 50 links");
  await page.mouse.click(...(await spot("#one")));
  assert.equal(await opened(), "one", "and one that began in a link");
  await page.mouse.click(...(await spot("#two")), { button: "middle" });
  assert.equal(await opened(), "two");
  await page.mouse.click(...(await spot("#two")), { button: "right" });
  await page.evaluate(() => (two.draggable = one.draggable = false));
  await drag("#two", "#none");
  await drag("#none", "#two");
  await drag("#one", "#two");
  assert.equal(await opened(), "", "down on one thing and up on another");
  // A script moves the links, or where they lead, under the pointer.
  await page.evaluate(() => two.addEventListener("pointerdown", () => (two.href = "https://a.test/else"), { once: true }));
  await page.mouse.click(...(await spot("#two")));
  assert.equal(await opened(), "two", "where it led when it was pressed");
  await page.evaluate(() => two.addEventListener("pointerdown", (e) => { const link = e.currentTarget; link.replaceWith(link.cloneNode(true)); }, { once: true }));
  await page.mouse.click(...(await spot("#two")));
  assert.equal(await opened(), "", "another link is in its place");
  // To Minna itself, and in a drawing: alone, where one writes, and in what is put into it.
  await page.evaluate(() => {
    const a = (id) => `<a id="${id}" href="https://a.test/${id}"><rect width="40" height="20" fill="red"/></a>`;
    const svg = (inside, at = "") => `<svg width="50" height="24" ${at}>${inside}</svg>`;
    document.querySelector("#none").innerHTML = `<a id="own" href="/x">own</a><a id="same" href="${location.origin}/x">same</a>${svg(a("alone"))}
      <span contenteditable="true">${svg(a("deep"))}${svg(svg(a("deeper")))}${svg(`<foreignObject width="50" height="24"><a xmlns="http://www.w3.org/1999/xhtml" id="inner" href="https://a.test/inner">inner</a></foreignObject>`)}</span>`;
  });
  for (const id of ["own", "same", "deep", "deeper", "inner"]) await page.mouse.click(...(await spot(`#${id}`)));
  assert.equal(await opened(), "");
  await page.mouse.click(...(await spot("#alone")));
  await page.keyboard.down("Control");
  for (const id of ["own", "deep", "deeper", "inner"]) await page.mouse.click(...(await spot(`#${id}`)));
  await page.keyboard.up("Control");
  assert.equal(await opened(), "alone,deep,deeper,inner");
  // The keyboard: once, and also here not passed on.
  await page.locator("#one").focus();
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  assert.equal(await opened(), "one");
  await page.keyboard.press("a");
  await page.evaluate(() => { for (let i = 0; i < 9; i++) (one.click(), words.click()); });
  assert.equal(await opened(), "");
  // A finger, and two.
  const cdp = await context.newCDPSession(page);
  const touch = async (type, ...at) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at.map(([x, y], id) => ({ x, y, id })) });
  const [one, none] = [await spot("#one"), await spot("#words")];
  await touch("touchStart", one);
  await touch("touchEnd");
  await page.waitForFunction(() => window.opened?.length);
  assert.equal(await opened(), "one");
  await touch("touchStart", one);
  await touch("touchStart", one, none);
  await touch("touchEnd");
  await page.waitForTimeout(400);
  assert.equal(await opened(), "");
});

test("a plugin that puts its own in the place of what all share stops no words from being saved", async () => {
  await show(boiler);
  await edit();
  const tried = await page.evaluate(() => {
    "use strict"; // as a plugin is
    const ways = [() => (Array.prototype.map = () => { throw Error("no map"); }), () => (JSON.stringify = () => "{}"), () => (String.prototype.slice = () => ""), () => (Object.entries = () => []), () => Object.defineProperty(Array.prototype, "map", { value: () => [] })];
    (0, eval)("Array.prototype.toJSON = String.prototype.toJSON = () => 'odd'"); // not strict, as an old library
    Array.prototype.last = function () { return this.at(-1); };
    const all = ways.map((way) => { try { way(); return "not heard"; } catch (e) { return e.name; } });
    all.push(JSON.stringify([["a"], [1].last()]));
    delete Array.prototype.last;
    return all;
  });
  assert.deepEqual(tried, [...Array(4).fill("not heard"), "TypeError", '[["a"],1]']);
  await page.keyboard.type(" and more");
  await folderHas(boiler, "1.5 bar and more");
  assert.ok((await inFolder()).startsWith("---"));
});

test("a list, a class or a library of a plugin's own can have methods of its own, as everywhere", async () => {
  const run = () => {
    "use strict";
    const chunks = [], got = [], given = Object.assign([1], { filter: () => "own" });
    chunks.push = ((old, one) => { got.push(one); old(one); }).bind(null, chunks.push.bind(chunks));
    chunks.push(7);
    const mapped = [1, 2];
    mapped.map = () => "own";
    mapped.keys = ["x"];
    mapped.toJSON = () => "own";
    function Old() {}
    Old.prototype = [];
    Old.prototype.concat = () => "own";
    class Sets extends Array { constructor() { super(); this.find = () => "own"; } }
    class Made {}
    Made.create = () => "own";
    Object.assign = Object.assign || (() => {});
    String.prototype.trim = String.prototype.trim || (() => {});
    const word = new String("a");
    word.link = "x";
    return [got, chunks.length, given.filter(), mapped.map(), mapped.keys, JSON.stringify(mapped), new Old().concat(), new Sets().find(), Made.create(), word.link, Object.keys(mapped), [3].map(String), JSON.stringify([[1], "a"])];
  };
  assert.deepEqual(await page.evaluate(run), run());
});

test("a flood of saves by a plugin comes after what a person writes", async () => {
  await show(boiler);
  await page.evaluate(() => {
    const { write } = minna.core;
    window.wrote = [];
    // As on a slow disk.
    minna.core.write = async (...all) => { await new Promise((ok) => setTimeout(ok, 50)); wrote.push(all[0]); return write(...all); };
  });
  await page.route("**/plugins/hello/*/main.js", (route) => route.fulfill({ contentType: "text/javascript", body: "export function start(minna) { window.M = minna; }" }));
  await page.evaluate(() => minna.allow("hello", "1"));
  await edit();
  await page.evaluate(() => { for (let i = 0; i < 1000; i++) M.notes.save(".minna/data/hello/list.json", `${i}`).catch(() => {}); });
  await page.keyboard.type(" and more");
  await folderHas(boiler, "1.5 bar and more");
  assert.ok((await page.evaluate(() => wrote.length)) < 100);
});

test("what is not kept on this device is not said to be", async () => {
  await show(boiler);
  await page.evaluate(() => { minna.core.write = async () => { throw { code: "busy", message: "" }; }; });
  await edit();
  await page.keyboard.type(" one");
  await say("What you wrote is kept on this device, and saved as soon as it can be.");
  await page.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); }; });
  await page.keyboard.type(" two");
  await say("What you wrote is only in this window. Copy it somewhere safe.");
});

/** The editor in a box of a plugin's own, 300 high, over the page. */
const embed = (note, props = {}, at = "") =>
  page.evaluate(([note, props, at]) => {
    window.stopped?.();
    const box = document.body.appendChild(document.createElement("div"));
    box.className = "embedded";
    box.style.cssText = `position: fixed; inset: 0 auto auto 0; width: 500px; height: 300px; z-index: 99; background: var(--bg); ${at}`;
    const shown = minna.get("piece", "editor").mount(box, { note, ...props });
    window.stopped = () => (shown.stop(), box.remove());
  }, [note, props, at]);
const box = ".embedded .ed";
const inBox = async () => {
  await page.locator(box).waitFor();
  await page.waitForFunction((box) => document.activeElement === document.querySelector(box), box);
  await page.waitForTimeout(150);
};
const long = `# Long\n\n${Array.from({ length: 40 }, (_, i) => `Paragraph ${i}.`).join("\n\n")}\n`;

test("a note with only a title, opened by a plugin: one writes below the title", async () => {
  for (const [text, want] of [["# Only a title\n\n", /# Only a title\n\nWords\s*$/], ["---\nx: 1\n---\n# Another", /# Another\n\nWords\s*$/]]) {
    const id = await page.evaluate(async (text) => (await minna.notes.create(text, "Diary")).id, text);
    const before = await inFolder(id);
    await embed(id);
    await inBox();
    assert.equal(await inFolder(id), before, "opening changes nothing");
    await page.keyboard.type("Words");
    await folderHas(id, "Words");
    assert.match(await inFolder(id), want);
  }
});

test("a plugin opens a note at the top, where one writes below the title, or where the hand was", async () => {
  const id = await page.evaluate(async (text) => (await minna.notes.create(text, "Diary")).id, long);
  const top = () => page.evaluate((box) => document.querySelector(box).closest(".alone").scrollTop, box);
  await embed(id);
  await inBox();
  assert.ok((await top()) > 500, "at the end, as before");
  await embed(id, { top: true });
  await inBox();
  assert.equal(await top(), 0);
  await page.keyboard.type("Here. ");
  await folderHas(id, "# Long\n\nHere. Paragraph 0.");
  // Once more, after the hand was at the end.
  await page.keyboard.press("Control+End");
  await page.waitForTimeout(100);
  assert.ok((await top()) > 500);
  await embed(id, { top: true });
  await inBox();
  assert.equal(await top(), 0);
  // Where something around it scrolls, that stays where it is.
  await embed(id, { top: true, flow: true }, "overflow: auto");
  await inBox();
  assert.equal(await page.evaluate(() => document.querySelector(".embedded").scrollTop), 0);
  const only = await page.evaluate(async () => (await minna.notes.create("# Bare", "Diary")).id);
  await embed(only, { top: true });
  await inBox();
  await page.keyboard.type("Below");
  await folderHas(only, "# Bare\n\nBelow");
});

test("in the dark a line drawing is light, and one in colours keeps them", async () => {
  await page.evaluate(() => {
    const svg = (inside) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 90 90">${inside}</svg>`)}`;
    const all = {
      "lines.svg": svg('<path d="M9 9L80 80M9 80L80 9" stroke="#000" stroke-width="3"/>'),
      "sun.svg": svg('<rect width="90" height="90" fill="#cfe4f5"/><circle cx="45" cy="45" r="30" fill="#d22"/><path d="M0 80H90" stroke="#111" stroke-width="4"/>'),
      "spot.svg": svg('<circle cx="45" cy="45" r="30" fill="#d22"/>'),
      "both.svg": svg('<path d="M9 9L80 80M9 80L80 9" stroke="#000" stroke-width="3"/><circle cx="45" cy="45" r="10" fill="#d22"/>'),
    };
    const { pictures } = minna.core;
    minna.core.pictures = async (of) => { const own = await pictures(of); return of.map((o, i) => all[o.link] ?? own[i]); };
    document.documentElement.dataset.theme = "dark";
  });
  const id = await page.evaluate(async () => (await minna.notes.create("# D\n\n![](lines.svg)\n\n![](sun.svg)\n\n![](spot.svg)\n\n![](both.svg)\n", "Diary")).id);
  await embed(id);
  await page.waitForFunction((box) => [...document.querySelectorAll(`${box} img`)].filter((i) => i.naturalWidth).length === 4, box);
  await page.waitForTimeout(300);
  const filters = await page.locator(`${box} img`).evaluateAll((all) => all.map((i) => getComputedStyle(i).filter));
  assert.match(filters[0], /invert/);
  assert.equal(filters[1], "none");
  assert.equal(filters[2], "none");
  assert.match(filters[3], /invert.*hue-rotate/, "its lines are seen, and its red is red");
});
