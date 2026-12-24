// The app with the example notes, built as for release and served under the real content policy, in a browser that already runs.
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { chromium } from "playwright-core";
import { build, preview } from "vite";

export async function open() {
  // `BROWSER` is the address of a playwright server: a shared one is never started or stopped from here.
  const address = process.env.BROWSER;
  if (!address) throw new Error("Set BROWSER to the address of a running playwright server (chromium.launchServer).");
  const policy = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")).app.security.csp;
  // One for each test file, so that two can run at once.
  const outDir = `dist-demo/${basename(process.argv[1], ".test.mjs")}`;
  await build({ mode: "demo", logLevel: "warn", build: { outDir, emptyOutDir: true } });
  const headers = { "content-security-policy": Object.entries(policy).map((rule) => rule.join(" ")).join("; ") };
  const server = await preview({ logLevel: "warn", build: { outDir }, preview: { port: 0, host: "127.0.0.1", headers } });
  const browser = await chromium.connect(address, { timeout: 15_000 });
  return {
    url: `http://127.0.0.1:${server.httpServer.address().port}/`,
    context: (options) => browser.newContext({ viewport: { width: 1280, height: 800 }, ...options }),
    async close() {
      await browser.close(); // only our connection to it
      await server.close();
    },
  };
}
