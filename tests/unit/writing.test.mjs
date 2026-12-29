// What somebody writes, with a core that misbehaves on purpose.
import assert from "node:assert/strict";
import test from "node:test";

const box = new Map();
globalThis.localStorage = new Proxy(
  { getItem: (k) => box.get(k) ?? null, setItem: (k, v) => void box.set(k, String(v)), removeItem: (k) => void box.delete(k) },
  { ownKeys: () => [...box.keys()], getOwnPropertyDescriptor: (_, k) => (box.has(k) ? { enumerable: true, configurable: true, value: box.get(k) } : undefined) },
);
const { load } = await import("./load.mjs");
const { core } = await load("core.ts");
const { app } = await load("state.svelte.ts");
const folder = await load("notes.svelte.ts");
const { notes } = folder;
const { writing, drafts, recover } = await load("write/writing.svelte.ts");
await folder.open(() => {});

const wait = (ms = 20) => new Promise((ok) => setTimeout(ok, ms));
const until = async (test, why) => {
  for (let i = 0; i < 1000; i++) if (await test()) return;
    else await wait(10);
  assert.fail(why);
};
const boiler = "The house/Boiler service";
const inFolder = async (id = boiler) => (await core.read([id]))[0]?.text;
const kept = () => [...box.keys()].filter((k) => k.startsWith("minna writing"));
/** A field without a page: it shows what it is told, and types when asked. */
const field = (w, editing = true) => {
  let text = w.text;
  const f = { text: () => text, composing: () => false, arriving: () => undefined, editing: () => editing, outside: (t) => void (text = t), type: (t) => ((text = t), w.typed(f)) };
  w.enter(f);
  return f;
};
const opened = async (id, editing) => {
  const w = writing(id);
  await until(() => w.text !== undefined, "not read");
  return [w, field(w, editing)];
};
/** Something else for one call of the core, as many times as asked. */
const instead = (name, run, times = 1) => {
  const real = core[name];
  core[name] = (...args) => (times-- > 0 ? run(real, ...args) : real(...args));
  return () => (core[name] = real);
};
const real = core.write;
const elsewhere = async (id, edit) => {
  const [{ head, text }] = await core.read([id]);
  await core.write(id, head, edit(text), "outside");
};
const fails = (code) => async () => {
  throw { code, message: code };
};

test("typing is saved after a pause, as one undo step, and undo is seen in the field", async () => {
  const [w, f] = await opened(boiler);
  const was = f.text();
  const steps = app.steps.length;
  f.type(`${was}one`);
  assert.equal(await inFolder(), was, "not at once");
  assert.equal(kept().length, 1, "but kept");
  await until(async () => (await inFolder()) === `${was}one`, "not saved");
  f.type(`${was}one two`);
  await w.save();
  assert.equal(app.steps.length, steps + 1);
  assert.equal(kept().length, 0);
  const { undo } = await load("state.svelte.ts");
  await undo();
  await until(() => f.text() === was, "undo is not shown");
  await w.leave(f);
});

test("somebody who never pauses is saved all the same", async () => {
  const [w, f] = await opened("Diary/2026-12-20");
  const was = f.text();
  const from = Date.now();
  while (Date.now() - from < 5600) {
    f.type(`${f.text()}x`);
    await wait(100);
  }
  assert.ok((await inFolder("Diary/2026-12-20")).length > was.length + 20);
  await w.leave(f);
});

test("a busy file, a full disk and a folder that is away: kept, told, and saved when it can be", async () => {
  for (const code of ["busy", "full", "folder", "readonly", "inside"]) {
    const [w, f] = await opened(boiler);
    const back = instead("write", fails(code), 2);
    const text = `${f.text()}${code} `;
    f.type(text);
    await w.save();
    assert.equal(w.trouble, code);
    assert.equal(JSON.parse(box.get(kept()[0])).text, text);
    f.type(`${text}and more`);
    if (code === "busy") await until(() => !w.trouble, "never tried again");
    else {
      await w.save();
      assert.equal(w.trouble, code);
      w.again();
      await until(() => !w.trouble, "not tried when the folder came back");
    }
    assert.equal(await inFolder(), `${text}and more`);
    await until(() => !kept().length, "still kept");
    back();
    await w.leave(f);
  }
});

test("changed somewhere else meanwhile: both are kept, and nothing is asked", async () => {
  const [w, f] = await opened(boiler);
  f.type(`${f.text()}\nMine at the end.\n`);
  await elsewhere(boiler, (t) => t.replace("# Boiler service\n", "# Boiler service\n\nTheirs at the top.\n"));
  await w.save();
  await until(async () => /Theirs at the top\.[^]*Mine at the end\./.test(await inFolder()), "lost");
  assert.equal(f.text(), await inFolder());
  assert.equal(w.clashes.length, 0);
  await w.leave(f);
});

test("the same paragraph changed on both sides: shown until somebody chooses, also after more typing and a reload", async () => {
  const [w, f] = await opened("The house/Paint colours");
  const id = "The house/Paint colours";
  const start = f.text();
  const line = start.trimEnd().split("\n").at(-1);
  f.type(start.replace(line, `Mine. ${line}`));
  await elsewhere(id, (t) => t.replace(line, `Theirs. ${line}`));
  await w.save();
  assert.deepEqual(w.clashes, [{ mine: `Mine. ${line}`, theirs: `Theirs. ${line}`, at: 2 }]);
  assert.match(await inFolder(id), /Mine\. /);
  f.type(f.text().replace("Mine.", "Mine still."));
  assert.equal(w.clashes[0].mine, `Mine still. ${line}`, "it follows");
  await w.save();
  await w.leave(f);
  const [again, g] = await opened(id);
  assert.notEqual(again, w);
  assert.equal(again.clashes.length, 1);
  again.settle(again.clashes[0], "both");
  await again.save();
  assert.ok((await inFolder(id)).includes(`Mine still. ${line}\n\nTheirs. ${line}`));
  assert.equal(app.remembered[`clash ${id}`], undefined);
  g.type(start);
  await again.leave(g);
  assert.equal(await inFolder(id), start);
});

test("the core answers late, and somebody types on meanwhile", async () => {
  const [w, f] = await opened(boiler);
  const was = f.text();
  const back = instead("write", async (real, ...args) => (await wait(80), real(...args)), 3);
  f.type(`${was}a`);
  const saving = w.save();
  await wait(20);
  f.type(`${was}ab`);
  await saving;
  assert.equal(f.text(), `${was}ab`, "the late answer took back a letter");
  await w.save();
  assert.equal(await inFolder(), `${was}ab`);
  back();
  await w.leave(f);
});

test("two sheets with the same note are one text", async () => {
  const [w, a] = await opened(boiler);
  const b = field(w);
  a.type(`${a.text()}from a `);
  assert.equal(b.text(), a.text());
  b.type(`${b.text()}from b `);
  assert.equal(a.text(), b.text());
  await w.save();
  assert.match(await inFolder(), /from a from b $/);
  await Promise.all([w.leave(a), w.leave(b)]);
});

test("removed or renamed somewhere else in the middle of a sentence", async () => {
  const id = "The kitchen/When to salt";
  const [w, f] = await opened(id);
  const text = `${f.text()}Half a sent`;
  f.type(text);
  const { head } = notes.get(id);
  await core.remove(id, head);
  await until(() => w.id && w.id !== null && !w.dirty, "not written again");
  assert.equal(notes.get(w.id).folder, "The kitchen");
  assert.ok((await inFolder(w.id)).endsWith("Half a sent"));
  assert.match(app.message.text, /kept as a new note/);
  await core.rename(w.id, "The kitchen/Salt");
  f.type(`${f.text()}ence.`);
  await w.save();
  assert.match(await inFolder("The kitchen/Salt"), /Half a sentence\.$/);
  await w.leave(f);
});

test("renamed while a save is on its way: one note, with everything in it", async () => {
  const id = "The house/Paint colours";
  const [w, f] = await opened(id);
  const count = notes.all.length;
  const back = instead("write", async (real, ...args) => {
    await core.rename(id, "The house/Paint");
    return real(...args);
  });
  f.type(`${f.text()}Renamed `);
  await w.save();
  back();
  assert.equal(w.id, "The house/Paint");
  assert.match(await inFolder("The house/Paint"), /Renamed $/);
  assert.equal(notes.all.length, count);
  await w.leave(f);
  await core.rename("The house/Paint", id);
});

test("a paragraph that waits for an answer: remembered after a rename, and the right one of two that are alike", async () => {
  const id = "The house/Paint colours";
  const was = await inFolder(id);
  await elsewhere(id, () => "- milk\n- bread\n- eggs\n");
  const [w, f] = await opened(id);
  f.type("- milk\n- milk\n- eggs\n");
  await elsewhere(id, () => "- milk\n- butter\n- eggs\n");
  await w.save();
  await core.rename(id, "The house/Paint");
  await w.leave(f);
  const [again, g] = await opened("The house/Paint");
  assert.equal(again.clashes.length, 1);
  again.settle(again.clashes[0], "theirs");
  await again.save();
  assert.equal(await inFolder("The house/Paint"), "- milk\n- butter\n- eggs\n");
  assert.equal(app.remembered[`clash ${id}`], undefined);
  await again.leave(g);
  await core.rename("The house/Paint", id);
  await elsewhere(id, () => was);
});

test("a clean note that is removed is just gone", async () => {
  const [w] = await opened("The kitchen/Sunday ragù", false);
  await notes.remove("The kitchen/Sunday ragù");
  assert.equal(w.gone, true);
  assert.equal(notes.get("The kitchen/Sunday ragù"), undefined);
});

test("a new note: kept from the first letter, made once its name is known, one undo step, and none if it is emptied", async () => {
  const count = notes.all.length;
  const steps = app.steps.length;
  const w = drafts.current();
  const f = field(w);
  f.type("# L");
  assert.equal(JSON.parse(box.get(kept()[0])).text, "# L");
  await wait(1200);
  assert.equal(notes.all.length, count, "not a file called L");
  f.type("# Lena and the tank\n\nShe");
  await until(() => w.id, "never made");
  assert.equal(w.id, "inbox/Lena and the tank");
  await until(() => /^---\ndate: /.test(f.text()), "the date is not seen");
  f.type(`${f.text()} said so.`);
  await w.save();
  assert.match(await inFolder(w.id), /^---\ndate: .+\n---\n# Lena and the tank\n\nShe said so\.$/);
  assert.equal(app.steps.length, steps + 1);
  assert.equal(app.remembered.draft, w.id);
  f.type("");
  await drafts.done();
  await until(() => notes.all.length === count, "an empty note was left");
});

test("closed in the middle of a sentence: a note and a new note come back, once", async () => {
  const where = "minna writing Documents/Minna ";
  const base = await inFolder();
  box.set(`${where}a`, JSON.stringify({ id: boiler, base, text: `${base}Cut off in mid sen`, folder: "inbox" }));
  box.set(`${where}b`, JSON.stringify({ id: null, base: "", text: "# Half a thou", folder: "inbox" }));
  await elsewhere(boiler, (t) => t.replace("# Boiler service\n", "# Boiler service\n\nThe agent was here.\n"));
  const count = notes.all.length;
  notes.unsaved = [{ key: "1", id: boiler, text: `${base}Cut off in mid sen`, at: 0 }, { key: "2", id: boiler, text: "Something else", at: 0 }];
  await recover();
  assert.deepEqual(notes.unsaved.map((u) => u.key), ["2"], "not asked about once more");
  await until(() => !kept().length, "still kept");
  assert.match(await inFolder(), /The agent was here\.[^]*Cut off in mid sen$/);
  assert.equal(notes.all.length, count + 1);
  assert.equal(drafts.current().id, "inbox/Half a thou");
  // The note had been made, but the window closed before that was known.
  box.set(`${where}c`, JSON.stringify({ id: null, base: "", text: "# Half a thou", folder: "inbox" }));
  await recover();
  const { undo, redo } = await load("state.svelte.ts");
  await undo(); // which first saves what waits
  await redo();
  assert.equal(notes.all.length, count + 1);
  assert.equal(kept().length, 0);
});

test("a text from before the last save never comes back, also not its odd letters, but what is newer does", async () => {
  const where = "minna writing Documents/Minna ";
  const count = notes.all.length;
  const [w, f] = await opened(boiler);
  const base = f.text();
  const keep = (key, more) => box.set(where + key, JSON.stringify({ id: boiler, base, folder: "inbox", ...more }));
  const old = Date.now() - 9000;
  f.type(`${base}\nOne two three`);
  await w.done();
  f.type(`${base}\nOne two three four, and more words`);
  await w.done();
  w.fields.clear();
  w.close();
  const now = await inFolder();
  // Typed between two saves, with letters that were taken away again.
  keep("d", { text: `${base}\nOne two thrx`, at: old });
  await recover();
  await wait(50);
  assert.equal(await inFolder(), now);
  assert.equal(kept().length, 0);
  // Words that were taken away since do not come back either.
  keep("e", { text: `${now} that were taken away`, at: old });
  await recover();
  await wait(50);
  assert.equal(await inFolder(), now);
  // Typed while the save was on its way: the browser never heard that it was done.
  keep("f", { text: `${now} and the last`, at: Date.now() });
  await recover();
  await until(async () => (await inFolder()) === `${now} and the last`, "it was lost");
  // The core has newer letters than the browser had written down.
  keep("g", { base: `${now} and the last`, text: `${now} and the last w`, at: Date.now() });
  notes.drafts = { [`${where}g`]: JSON.stringify({ id: boiler, base: `${now} and the last`, text: `${now} and the last words`, folder: "inbox", at: Date.now() }) };
  await recover();
  await until(async () => (await inFolder()) === `${now} and the last words`, "it was lost");
  // And the browser has newer ones, if the page was loaded again since.
  const done = `${now} and the last words`;
  notes.drafts = { [`${where}g`]: JSON.stringify({ id: boiler, base: done, text: `${done} o`, folder: "inbox", at: Date.now() }) };
  keep("g", { base: done, text: `${done} of all`, at: Date.now() + 5 });
  await recover();
  await until(async () => (await inFolder()) === `${done} of all`, "it was lost");
  notes.drafts = {};
  assert.deepEqual(writing(boiler).clashes, []);
  // A new note that was made and written on since is not made twice.
  const { id } = await notes.create("# A thought about bread\n\nIt needs time.", "inbox");
  box.set(`${where}h`, JSON.stringify({ id: null, base: "", text: "# A thought ab", folder: "inbox", at: Date.now() - 1000 }));
  await recover();
  await wait(50);
  assert.equal(notes.all.length, count + 1);
  assert.match(await inFolder(id), /It needs time/);
  await notes.remove(id);
});

test("the core is told of what is typed, a few times a second, and that it is saved", async () => {
  const id = "The house/Warranties and receipts";
  const told = [];
  let mine; // others may still tell of what the tests above have written
  const hear = (key, now) => {
    if (now?.id === id) mine = key;
    if (key === mine) told.push(now && now.text);
  };
  const back = instead("draft", async (_, key, text) => hear(key, JSON.parse(text)), Infinity);
  const [w, f] = await opened(id);
  const was = f.text();
  for (const c of "quick") f.type(f.text() + c);
  assert.deepEqual(told, [`${was}q`], "at once");
  await until(() => told.length > 1, "not told");
  assert.deepEqual(told.splice(0), [`${was}q`, `${was}quick`]);
  await w.done();
  await until(() => told.length, "not told that it is saved");
  assert.equal(told[0], null);
  back();
  w.fields.clear();
  w.close();
});

test("a storm: a core that is late, busy, or was changed first, and no word is lost", async () => {
  let seed = 5;
  const random = (k) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >>> 8) % k;
  const id = "How things work/Compound interest";
  const [w, f] = await opened(id);
  const back = instead(
    "write",
    async (real, note, head, text) => {
      await wait(random(15));
      if (!random(4)) throw { code: ["busy", "full", "folder"][random(3)], message: "" };
      const saved = await real(note, head, text);
      await wait(random(15));
      return saved;
    },
    Infinity,
  );
  const all = [];
  for (let i = 0; i < 60; i++) {
    all.push(`mine${i}.`);
    f.type(`${f.text()}\nmine${i}.\n`);
    if (!random(3)) {
      all.push(`theirs${i}.`);
      const [{ head, text }] = await core.read([id]);
      await real(id, head, text.replace(/\n# (.*)\n/, `\n# $1\n\ntheirs${i}.\n`), "outside");
    }
    void w.save();
    await wait(random(12));
  }
  back();
  w.again();
  await until(() => !w.dirty && !w.trouble, "never at rest");
  const now = await inFolder(id);
  for (const word of all) assert.ok(now.includes(word), `${word} is gone`);
  assert.equal(w.clashes.length, 0);
  assert.equal(f.text(), now);
});

/** Writes a sentence of its own in the second paragraph and a new one below it, each saved, and gives the text before and between. */
const written = async (title, editing) => {
  const { id } = await core.create("inbox", `# ${title}\n\nFirst.\n\nSecond.\n\nThird.\n`);
  const [w, f] = await opened(id, editing);
  const texts = [f.text()];
  for (const [from, to] of [["Second.", "Second. My own sentence here."], ["\n\nThird.", "\n\nA whole new paragraph.\n\nThird."]]) {
    f.type(f.text().replace(from, to));
    await w.save();
    texts.push(f.text());
  }
  return { id, w, f, texts };
};

test("an older copy is written back: what was written here since stays, and so does what they did", async () => {
  for (const which of [0, 1, 2]) {
    const { id, w, f, texts } = await written(`Older ${which}`);
    const mine = texts[2];
    f.type(mine.replace("whole new", "whole, new and unsaved")); // on its way
    await elsewhere(id, () => texts[which].replace("Third.", "Third, improved."));
    const both = mine.replace("whole new", "whole, new and unsaved").replace("Third.", "Third, improved.");
    await until(async () => (await inFolder(id)) === both && f.text() === both, `copy ${which}: ${f.text()}`);
    assert.deepEqual(w.clashes, []);
    await elsewhere(id, () => texts[which]); // and once more, from the same reading
    await until(async () => (await inFolder(id)) === mine.replace("whole new", "whole, new and unsaved"), `again: ${f.text()}`);
    await w.leave(f);
  }
});

test("words that are gone when nobody is writing are asked about, once, and undo in Minna is not", async () => {
  const { id, w, f, texts } = await written("Asked", false);
  for (let i = 0; i < 2; i++) {
    await elsewhere(id, () => texts[0].replace("Third.", `Third, ${i}.`));
    await until(() => w.clashes.length, "not asked");
    await w.save();
    assert.deepEqual(w.clashes.map((c) => [c.mine, c.theirs]), [["Second. My own sentence here.", "Second."], ["A whole new paragraph.", ""]]);
  }
  assert.ok((await inFolder(id)).includes("My own sentence"));
  for (const c of w.clashes) w.settle(c, "theirs");
  await w.save();
  assert.doesNotMatch(await inFolder(id), /My own|whole new/);
  // An agent that has seen it all changes a word in it, and is not asked about.
  f.type(texts[2]);
  await w.save();
  await elsewhere(id, (t) => t.replace("whole new", "completely new"));
  await until(() => f.text().includes("completely new"), "not shown");
  assert.deepEqual(w.clashes, []);
  await w.leave(f);

  const second = await written("Undone");
  await second.w.done();
  const { undo } = await load("state.svelte.ts");
  await undo();
  await until(async () => (await inFolder(second.id)) === null || second.f.text() === second.texts[0], second.f.text());
  assert.deepEqual(second.w.clashes, []);
  await second.w.leave(second.f);
});

test("closing and undo wait for what became a note of its own and is not made yet", async () => {
  const { settled } = await load("state.svelte.ts");
  const [w, f] = await opened(boiler);
  f.type(`${f.text()}Kept apart`);
  let made = false;
  const stop = instead("create", async (real, ...args) => {
    await wait(300);
    made = true;
    return real(...args);
  });
  void w.asNew();
  await settled();
  assert.ok(made && w.id && w.id !== boiler);
  stop();
  await w.leave(f);
});
