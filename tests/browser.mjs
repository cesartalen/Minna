// The app with the example notes, built as for release and served under the real content policy, in a browser that already runs.
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { chromium } from "playwright-core";
import { build, preview } from "vite";

/** What a page of the app may load and run. */
export const POLICY = Object.entries(JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")).app.security.csp).map((rule) => rule.join(" ")).join("; ");

/** Playwright's own takes a promise for a yes, so that a check in the core checked nothing. This one waits for the answer. */
function patient(page) {
  let most = 30_000;
  const { setDefaultTimeout } = page;
  page.setDefaultTimeout = (ms) => ((most = ms), setDefaultTimeout.call(page, ms));
  page.waitForFunction = async (what, arg, { timeout = most } = {}) => {
    const end = Date.now() + timeout;
    let late;
    const over = new Promise((_, no) => (late = setTimeout(() => no(new Error(`waited ${timeout} ms for ${what}`)), timeout)));
    over.catch(() => {});
    try {
      while (Date.now() < end + 1000) {
        // Another page may come while it is asked.
        if (await Promise.race([over, page.evaluateHandle(what, arg).then((is) => is.evaluate((it) => !!it)).catch((e) => { if (!/context was destroyed|navigat/i.test(e.message)) throw e; })])) return;
        await Promise.race([over, new Promise((go) => setTimeout(go, 20))]);
      }
    } finally {
      clearTimeout(late);
    }
  };
  return page;
}

export async function open() {
  // `BROWSER` is the address of a playwright server: a shared one is never started or stopped from here.
  const address = process.env.BROWSER;
  if (!address) throw new Error("Set BROWSER to the address of a running playwright server (chromium.launchServer).");
  // `DEMO` is a page already built, for a run of many test files. Otherwise one for each, so that two can run at once.
  const outDir = process.env.DEMO || `dist-demo/${basename(process.argv[1], ".test.mjs")}`;
  if (!process.env.DEMO) await build({ mode: "demo", logLevel: "warn", build: { outDir, emptyOutDir: true } });
  const server = await preview({ logLevel: "warn", build: { outDir }, preview: { port: 0, host: "127.0.0.1", headers: { "content-security-policy": POLICY } } });
  const browser = await chromium.connect(address, { timeout: 15_000 });
  return {
    url: `http://127.0.0.1:${server.httpServer.address().port}/`,
    async context(options) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
      const { newPage } = context;
      context.newPage = async () => patient(await newPage.call(context));
      return context;
    },
    async close() {
      await browser.close(); // only our connection to it
      await server.close();
    },
  };
}
