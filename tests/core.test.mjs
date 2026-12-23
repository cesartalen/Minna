// The core in the real release window: every kind of call from the page, and the budgets with 5,000 notes.
// The page's own code is not used, only the calls, so a change in the interface does not matter here.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";

const exe = resolve(process.env.APP ?? "src-tauri/target/release/minna.exe");
const place = resolve("src-tauri/target/window-test");
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const freePort = () =>
  new Promise((ok) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => ok(port));
    });
  });
const put = (path, text) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const fresh = (name) => join(place, `${name}-${Date.now()}`);

/** The page may only open a folder that the person has chosen, now or an earlier time. */
const choose = (data, folder) => put(join(data, "app.json"), JSON.stringify({ folder }));

async function open(data, args = []) {
  mkdirSync(data, { recursive: true });
  const port = await freePort();
  const began = Date.now();
  const app = spawn(exe, args, {
    env: { ...process.env, MINNA_DATA: data, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` },
  });
  const ended = new Promise((ok) => app.once("exit", ok));
  let browser;
  for (let i = 0; !browser && i < 300; i++) browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => sleep(50));
  const page = browser?.contexts()[0].pages()[0];
  // Asked again and again: waiting inside the page ends with the empty one that is there first.
  let there = false;
  for (let i = 0; page && !there && i < 300; i++) there = await page.evaluate(() => !!window.__TAURI_INTERNALS__).catch(() => false) || (await sleep(25), false);
  if (!there) app.kill();
  assert.ok(there, "the window answers");
  await page.evaluate(() => {
    const { invoke, transformCallback } = window.__TAURI_INTERNALS__;
    const t = (window.test = {
      heard: [],
      // Messages can come out of order from Tauri, with their place in `index`.
      begin(command, args = {}) {
        const heard = (t.heard = []);
        const id = transformCallback((m) => "message" in m && (heard[m.index] = m.message));
        return invoke(command, { ...args, events: `__CHANNEL__:${id}` });
      },
      call: (command, args) => invoke(command, args).catch((e) => ({ error: e })),
      async until(like) {
        const same = new Function("e", `return ${like}`);
        for (let i = 0; i < 1200; i++) {
          const found = t.heard.find((e) => e && same(e));
          if (found) return found;
          await new Promise((ok) => setTimeout(ok, 50));
        }
        throw new Error(`never heard: ${like}`);
      },
    });
  });
  const call = (command, args) => page.evaluate(([c, a]) => window.test.call(c, a), [command, args]);
  const begin = (command, args) => page.evaluate(([c, a]) => window.test.begin(c, a), [command, args]);
  const until = (like) => page.evaluate((l) => window.test.until(l), like);
  /** The folder may have been read before anybody listened. */
  const ready = (start) => start.status.phase === "ready" || until("e.event === 'status' && e.value.phase === 'ready'");
  const close = async () => {
    await browser.close().catch(() => {});
    app.kill();
    await ended;
  };
  return { page, call, begin, until, ready, close, began, ended };
}

test("notes, others, undo, pictures, plugins and a second start", { timeout: 120_000 }, async (t) => {
  const data = fresh("data");
  const notes = join(data, "my notes");
  put(join(notes, "The house/Boiler.md"), "# Boiler\nLow pressure, code E4.\n\nQ: What is E4?\nA: Low pressure.\n![tides](drawings/t.svg)\n");
  put(join(notes, "The house/drawings/t.svg"), "<svg/>");
  put(join(notes, ".minna/plugins/lamp/plugin.json"), '{"id":"lamp","name":"Lamp","api":1}');
  put(join(notes, ".minna/plugins/lamp/main.js"), "export const start = () => 'lit';");
  choose(data, notes);
  const app = await open(data);
  const { call, begin, until, page } = app;
  try {
    // A plugin can ask as well as the page.
    const elsewhere = join(data, "not chosen");
    put(join(elsewhere, "secret.md"), "x");
    for (const command of ["inspect_folder", "open_folder"]) assert.equal((await call(command, { path: elsewhere, events: "__CHANNEL__:1" })).error.code, "folder");
    const look = await call("inspect_folder", { path: notes });
    assert.deepEqual([look.notes, look.refused], [1, ""]);
    const start = await begin("open_folder", { path: notes });
    assert.ok(start.folder.endsWith("my notes") && !start.folder.includes("?"));
    await app.ready(start);
    const [boiler] = await call("read", { ids: ["the house/boiler"] });
    assert.match(boiler.text, /^# Boiler/);
    assert.equal((await call("questions"))[0].front, "What is E4?");
    assert.match((await call("pictures", { of: [{ note: boiler.id, link: "drawings/t.svg" }] }))[0], /^data:image\/svg/);

    // A picture goes as it is, not as a list of numbers.
    const paste = (first) =>
      page.evaluate(async ([note, first]) => {
        const bytes = new Uint8Array(9_000_000);
        bytes.set(first);
        const at = performance.now();
        const link = await window.__TAURI_INTERNALS__.invoke("save_picture", bytes, { headers: { note: encodeURIComponent(note) } }).catch((e) => e.code);
        return [link, performance.now() - at];
      }, [boiler.id, first]);
    const [link, took] = await paste([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.match(link, /^pictures\/\d{4}-\d\d-\d\d\.png$/);
    t.diagnostic(`a picture of 9 MB: ${Math.round(took)} ms`);
    assert.equal(readFileSync(join(notes, "The house", link)).length, 9_000_000);
    assert.equal((await paste([1, 2, 3]))[0], "name");

    const made = await call("create", { folder: "inbox", text: "# Tea\nSee [[Boiler]].\n" });
    assert.ok(made.ok && made.seq);
    await until(`e.event === 'changed' && e.value.seq === ${made.seq}`);
    assert.equal((await call("search", { query: "presure" })).hits[0].note, "The house/Boiler");
    const renamed = await call("rename", { id: "The house/Boiler", to: "The house/Heating" });
    assert.deepEqual(renamed.updated, ["inbox/Tea"]);
    assert.match(readFileSync(join(notes, "inbox/Tea.md"), "utf8"), /\[\[Heating\]\]/);

    const [tea] = await call("read", { ids: ["inbox/Tea"] });
    writeFileSync(join(notes, "inbox/Tea.md"), "theirs");
    const refused = await call("write", { id: tea.id, base: tea.head, text: "mine" });
    assert.deepEqual([refused.ok, refused.text], [false, "theirs"]);
    const { list } = await call("changes", { since: 0, by: "outside" });
    assert.equal(list[0].note, "inbox/Tea");
    const undone = await call("undo", { changes: [list[0].id] });
    assert.equal(undone.done.length, 1, JSON.stringify(undone));
    assert.equal(readFileSync(join(notes, "inbox/Tea.md"), "utf8"), tea.text);
    const now = (await call("read", { ids: ["inbox/Tea"] }))[0];
    const removed = await call("remove", { id: now.id, base: now.head });
    assert.ok(removed.ok && !existsSync(join(notes, "inbox/Tea.md")));
    assert.equal((await call("undo", { changes: [removed.change] })).done.length, 1);

    assert.equal((await call("read", { ids: ["../x"] }))[0], null);
    assert.equal((await call("write", { id: "a:b", base: 0, text: "" })).error.code, "missing");
    assert.equal((await call("rename", { id: "inbox/Tea", to: "../x" })).error.code, "name");
    await call("set_setting", { owner: "app", key: "look", value: { a: 1 } });
    assert.deepEqual(await call("settings", { owner: "app" }), { look: { a: 1 } });
    const entry = await call("log_append", { owner: "flashcards", data: [{ grade: 3 }] });
    assert.deepEqual(await call("log_read", { owner: "flashcards" }), entry);

    const lamp = (await call("plugins")).find((p) => p.id === "lamp");
    assert.deepEqual([lamp.state, lamp.url], ["new", null]);
    const on = await call("plugin_allow", { id: "lamp", offer: lamp.offer });
    assert.equal(await page.evaluate((url) => import(url + "main.js").then((m) => m.start()), on.url), "lit");
    const status = (path) => page.evaluate((p) => import(p).then(() => "came", () => "refused"), path);
    assert.equal(await status("/plugins/lamp/99/main.js"), "refused");
    assert.equal(await status("/plugins/lamp/1/../../../app.json"), "refused");

    assert.match(String((await call("plugin:window|set_title", { label: "main", value: "x" })).error), /not allowed|not found/);
    assert.equal(await call("colours", { paper: "#102030", ink: "#ffffff" }), null);

    // A second start shows the first one and ends.
    const second = spawn(exe, { env: { ...process.env, MINNA_DATA: data } });
    const code = await Promise.race([new Promise((ok) => second.once("exit", ok)), sleep(10_000).then(() => "still running")]);
    if (code === "still running") second.kill();
    assert.equal(code, 0);
  } finally {
    await app.close();
  }
  // Again, in safe mode: the same folder, from what is known.
  const again = await open(data, ["--safe"]);
  try {
    const start = await again.begin("start");
    assert.equal(start.safe, "asked");
    assert.deepEqual(start.notes.map((n) => n.id).sort(), ["The house/Heating", "inbox/Tea"]);
  } finally {
    await again.close();
  }
});

const words = "water light house bread morning river paper stone garden winter letter window kitchen summer voice table".split(" ");
/** Made once and kept, as a person's notes are: files that nobody has read before are slow for another reason. */
function many() {
  const root = join(place, "5000-notes");
  if (existsSync(join(root, "done.txt"))) return root;
  let seed = 7;
  const below = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 5000; i++) {
    const text = Array.from({ length: 40 + below(700) }, (_, w) => words[below(16)] + (w % 9 ? "" : i % 97) + (w % 14 ? "" : ".\n\n")).join(" ");
    put(join(root, `folder ${i % 12}/note ${i}.md`), `---\ngist: about ${words[i % 16]} ${i}\n---\n# Note ${i} ${words[below(16)]}\n\n${text}\n\nQ: what is ${i}?\nA: a number\n`);
  }
  writeFileSync(join(root, "done.txt"), "");
  return root;
}

test("5,000 notes within the budgets", { timeout: 600_000 }, async (t) => {
  const root = many();
  const data = fresh("many");
  choose(data, root);
  const first = await open(data);
  const from = first.began;
  let start;
  do start = await first.begin("start");
  while (start.notes.length < 5000 && (await sleep(50), true));
  const names = Date.now() - from;
  await first.ready(start);
  t.diagnostic(`first reading: names after ${names} ms, all after ${Date.now() - from} ms`);
  assert.ok(Date.now() - from < 60_000);

  const time = (command, args) =>
    first.page.evaluate(
      async ([command, args]) => {
        const all = [];
        for (const a of args) {
          const at = performance.now();
          await window.__TAURI_INTERNALS__.invoke(command, a);
          all.push(performance.now() - at);
        }
        all.sort((a, b) => a - b);
        return [0.5, 0.95, 1].map((p) => Math.round(all[Math.ceil(p * all.length) - 1] * 10) / 10);
      },
      [command, args],
    );
  const queries = words.flatMap((w, i) => [w, w.slice(0, 3), w.slice(0, 2) + w.slice(3), `${w} ${words[(i * 5) % 16]}`, `note ${i * 300}`]);
  const search = await time("search", queries.map((query) => ({ query })));
  t.diagnostic(`search, p50 p95 max: ${search} ms`);
  const [note] = await first.call("read", { ids: ["folder 1/note 1"] });
  let base = note.head;
  const saves = [];
  for (let i = 0; i < 40; i++) {
    const at = Date.now();
    const saved = await first.call("write", { id: note.id, base, text: `${note.text}${i}` });
    saves.push(Date.now() - at);
    base = saved.head;
  }
  await first.call("write", { id: note.id, base, text: note.text });
  saves.sort((a, b) => a - b);
  t.diagnostic(`save, p50 p95: ${saves[20]} ${saves[38]} ms`);
  t.diagnostic(`questions ${(await time("questions", [{}, {}, {}])).at(0)} ms, read 200 ${(await time("read", [1, 2, 3].map((k) => ({ ids: Array.from({ length: 200 }, (_, i) => `folder ${(i * k) % 12}/note ${i * k}`) })))).at(0)} ms`);
  await first.close();

  // Warm starts. The window is shown when `painted` is answered.
  const shown = [];
  const starts = [];
  for (let i = 0; i < 7; i++) {
    await sleep(1500);
    const app = await open(data);
    const seen = () =>
      app.page.evaluate(() => {
        const at = performance.getEntriesByType("resource").find((r) => r.name.endsWith("/painted"));
        return at && performance.timeOrigin + at.responseEnd;
      });
    let at;
    for (let n = 0; !at && n < 200; n++) at = (await seen()) || (await sleep(25));
    shown.push(Math.round(at - app.began));
    starts.push(
      await app.page.evaluate(async () => {
        const at = performance.now();
        const { notes } = await window.test.begin("start");
        if (notes.length !== 5000) throw new Error(`${notes.length} notes`);
        return Math.round(performance.now() - at);
      }),
    );
    await app.close();
  }
  const middle = (all) => all.toSorted((a, b) => a - b)[all.length >> 1];
  t.diagnostic(`window visible: ${shown} ms, median ${middle(shown)}; start with all notes: median ${middle(starts)} ms`);
  assert.ok(search[1] < 50, `search ${search}`);
  assert.ok(middle(shown) < 1000, `window ${shown}`);
});
