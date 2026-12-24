// A file that never opens, in the real release window: it must neither keep the program alive nor cost what was typed last.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { choose, fresh, launch, put } from "./window.mjs";

async function hold(path) {
  const how = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", resolve("tests/stuck.ps1"), path];
  const held = spawn("powershell", how, { stdio: ["pipe", "pipe", "inherit"] });
  const ended = new Promise((ok) => held.once("exit", ok));
  assert.equal((await createInterface(held.stdout)[Symbol.asyncIterator]().next()).value, "held");
  return () => (held.stdin.end("\n"), ended);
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
