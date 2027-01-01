// A file that never opens, in the real release window: it must neither keep the program alive nor cost what was typed last.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { choose, fresh, launch, put } from "./window.mjs";

async function hold(path) {
  const how = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", resolve("tests/stuck.ps1"), path];
  const held = spawn("powershell", how, { stdio: ["pipe", "pipe", "inherit"] });
  const ended = new Promise((ok) => held.once("exit", ok));
  assert.equal((await createInterface(held.stdout)[Symbol.asyncIterator]().next()).value, "held");
  let free = false;
  return () => (free || held.stdin.end("\n"), (free = true), ended);
}
const call = (page, command, args) =>
  page.evaluate(([c, a]) => window.__TAURI_INTERNALS__.invoke(c, a).catch((e) => ({ error: e })), [command, args]);
/** What `start` says, asked again without disturbing the page. */
const start = (page) =>
  page.evaluate(() => {
    const { invoke, transformCallback } = window.__TAURI_INTERNALS__;
    return invoke("start", { events: `__CHANNEL__:${transformCallback(() => {})}` });
  });
async function ready(page) {
  for (let i = 0; i < 600; i++) {
    const now = await start(page);
    if (now.status.phase === "ready") return now;
    await new Promise((ok) => setTimeout(ok, 50));
  }
  throw new Error("never ready");
}

test("closing while a file never opens ends the program, and the next start has the text", { timeout: 300_000 }, async (t) => {
  const [data, notes] = [fresh("stuck-data"), fresh("stuck-notes")];
  const file = join(notes, "Tea.md");
  put(file, "# Tea\n\nGreen.\n");
  put(join(notes, "Milk.md"), "# Milk\n");
  choose(data, notes);
  let app = await launch(data);
  const tea = (await ready(app.page)).notes.find((n) => n.id === "Tea");
  const release = await hold(file);
  try {
    // Two are on their way when the cross is pressed: one that hangs, and one that waits for its turn.
    await app.page.evaluate(
      ([base]) => {
        const { invoke } = window.__TAURI_INTERNALS__;
        invoke("write", { id: "Tea", base, text: "# Tea\n\nBlack.\n" }).catch(() => {});
        setTimeout(() => invoke("create", { folder: "", text: "# Typed last\n" }).catch(() => {}), 100);
      },
      [tea.head],
    );
    await new Promise((ok) => setTimeout(ok, 400));
    const at = Date.now();
    await app.close();
    t.diagnostic(`ended ${Date.now() - at} ms after the cross`);
    assert.ok(Date.now() - at < 10_000, "the next start waits for ten seconds");
    assert.equal(readFileSync(file.replace("Tea", "Milk"), "utf8"), "# Milk\n");

    // The next start, with the file still held.
    app = await launch(data);
    const now = await ready(app.page);
    assert.deepEqual(now.notes.filter((n) => n.id !== "Typed last").map((n) => n.id).sort(), ["Milk", "Tea"]);
    const texts = [...now.unsaved.map((u) => u.text), ...(await call(app.page, "read", { ids: ["Typed last"] })).map((x) => x?.text)];
    assert.ok(texts.some((x) => x?.includes("Black.")), JSON.stringify(texts));
    assert.ok(texts.some((x) => x?.includes("# Typed last")), JSON.stringify(texts));
    const milk = now.notes.find((n) => n.id === "Milk");
    assert.ok((await call(app.page, "write", { id: "Milk", base: milk.head, text: "# Milk\n\nTwo.\n" })).ok);
    await app.close();
  } finally {
    await release();
    await app.kill();
  }
});

test("writing in a file that never opens: the page goes on, says so, and saves it when it can", { timeout: 300_000 }, async (t) => {
  const [data, notes] = [fresh("held-data"), fresh("held-notes")];
  const tea = join(notes, "Tea.md");
  put(tea, "# Tea\n\nGreen.\n");
  put(join(notes, "Milk.md"), "# Milk\n\nWhite.\n");
  choose(data, notes);
  // The notes are read in a start of its own: `ready` takes over the events, and the page would not hear of them.
  const first = await launch(data);
  await ready(first.page);
  await first.close();
  const app = await launch(data);
  const { page } = app;
  page.setDefaultTimeout(30_000);
  await page.locator("#app > *").first().waitFor();
  /** Between the two moves of a save there is no file for a moment. */
  const reads = (name) => (existsSync(join(notes, name)) ? readFileSync(join(notes, name), "utf8") : "");
  async function write(name, words) {
    await page.keyboard.press("/");
    await page.keyboard.type(name);
    await page.locator("#found .row").first().click();
    // The note before it may still be on its way out.
    const beside = page.locator("section.beside").filter({ has: page.locator(".ed", { hasText: name }) });
    await beside.getByRole("button", { name: "Edit" }).click();
    await beside.locator(".ed p").first().click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(words);
  }
  const release = await hold(tea);
  try {
    await write("Tea", " Black.");
    const at = Date.now();
    const says = page.getByText("Another program is using the file.").first();
    const said = says.waitFor().then(() => t.diagnostic(`said after ${Date.now() - at} ms`));
    // Typing goes on while the first save hangs.
    await page.keyboard.type(" Hot.");
    t.diagnostic(`typed on after ${Date.now() - at} ms`);
    await said;
    await page.getByText("What you wrote is kept on this device, and saved as soon as it can be.").first().waitFor();
    for (let i = 0; i < 3; i++) await page.keyboard.press("Escape");
    const other = Date.now();
    await write("Milk", " Warm.");
    while (!reads("Milk.md").includes("White. Warm.") && Date.now() - other < 30_000) await new Promise((ok) => setTimeout(ok, 50));
    t.diagnostic(`another note was found, written and saved in ${Date.now() - other} ms`);
    assert.equal(reads("Milk.md"), "# Milk\n\nWhite. Warm.\n");
    await release();
    const free = Date.now();
    while (!reads("Tea.md").includes("Hot.") && Date.now() - free < 60_000) await new Promise((ok) => setTimeout(ok, 100));
    t.diagnostic(`saved ${Date.now() - free} ms after the file was free`);
    assert.equal(reads("Tea.md"), "# Tea\n\nGreen. Black. Hot.\n");
    await app.close();
  } finally {
    await release();
    await app.kill();
  }
});

for (const how of ["the cross", "Windows shutting down"]) test(`a plugin that hangs the window long after its start, then ${how}: the next start is without plugins`, { timeout: 300_000 }, async () => {
  const [data, notes] = [fresh("hung-data"), fresh("hung-notes")];
  put(join(notes, "Tea.md"), "# Tea\n");
  put(join(notes, ".minna/plugins/lamp/plugin.json"), '{"id":"lamp","name":"Lamp","api":1}');
  put(join(notes, ".minna/plugins/lamp/main.js"), "export const start = () => void setTimeout(() => { for (;;); }, 6000);");
  choose(data, notes);
  const starting = () => JSON.parse(readFileSync(join(data, "app.json"), "utf8")).starting;
  let app = await launch(data);
  try {
    await ready(app.page);
    const { offer } = (await call(app.page, "plugins")).find((p) => p.id === "lamp");
    let on;
    const asked = call(app.page, "plugin_allow", { id: "lamp", offer }).then((p) => (on = p));
    while (!on) await Promise.race([asked, app.yes()]); // the question may take its time on a busy computer
    assert.equal(on.state, "on");
    await app.close();
    app = await launch(data); // `ready` took over the events of the first
    for (let i = 0; i < 300 && !starting(); i++) await new Promise((ok) => setTimeout(ok, 20));
    for (let i = 0; i < 300 && starting(); i++) await new Promise((ok) => setTimeout(ok, 50));
    assert.equal(starting(), false, "the start counts as good");
    const hung = () => Promise.race([app.page.evaluate(() => false), new Promise((ok) => setTimeout(ok, 1500, true))]);
    for (let i = 0; i < 20 && !(await hung()); i++) await new Promise((ok) => setTimeout(ok, 500));
    if (how === "the cross") await app.close();
    else {
      app.end();
      await new Promise((ok) => setTimeout(ok, 5000));
      await app.kill();
    }
    app = await launch(data);
    assert.equal((await start(app.page)).safe, "failed");
    await app.close();
  } finally {
    await app.kill();
  }
});
