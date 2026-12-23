// Drives the real release window over WebView2's own debugging port. No driver to download, no test code in the app.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";

const exe = resolve(process.env.APP ?? "src-tauri/target/release/minna.exe");
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const freePort = () =>
  new Promise((ok) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => ok(port));
    });
  });

test("opens a painted window that keeps to its content policy", { timeout: 60_000 }, async () => {
  const data = resolve("src-tauri/target/window-test", String(Date.now()));
  mkdirSync(data, { recursive: true });
  const port = await freePort();
  const app = spawn(exe, {
    env: { ...process.env, MINNA_DATA: data, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` },
  });
  let browser;
  try {
    for (let i = 0; !browser && i < 150; i++)
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => sleep(100));
    assert.ok(browser, "the window answers");
    const page = browser.contexts()[0].pages()[0];
    await page.getByRole("heading", { name: "Minna" }).waitFor();
    assert.equal(await page.evaluate(() => fetch("https://example.invalid/").then(() => "open", () => "blocked")), "blocked");
    const refused = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke("plugin:window|set_title", { label: "main", value: "x" }).then(() => "allowed", String),
    );
    assert.match(refused, /not allowed|not found/);
  } finally {
    await browser?.close().catch(() => {});
    app.kill();
  }
});
