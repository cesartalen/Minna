// The real release window, driven over WebView2's own debugging port. No driver to download, no test code in the app.
// Every start has a port of its own, and every test its own folder for data and notes, so nothing of the user's is touched.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium } from "playwright-core";

export const exe = resolve(process.env.APP ?? "src-tauri/target/release/minna.exe");
export const place = resolve("src-tauri/target/window-test");
export const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const freePort = () =>
  new Promise((ok) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => ok(port));
    });
  });
export const put = (path, text) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
export const fresh = (name) => join(place, `${name}-${Date.now()}`);

/** The system's dialog cannot be driven, and the page may only open a folder that the person has chosen, now or an earlier time. */
export const choose = (data, folder) => put(join(data, "app.json"), JSON.stringify({ folder }));

/** Runs the program aside, see there. */
export async function run(args, env) {
  const how = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-InputFormat", "None", "-File", resolve("tests/aside.ps1"), exe, args.join(" ")];
  const aside = spawn("powershell", how, { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface(aside.stdout)[Symbol.asyncIterator]();
  const pid = Number((await lines.next()).value);
  if (!pid) throw new Error(`${exe} did not start`);
  return { pid, began: Date.now(), ended: lines.next().then((l) => Number(l.value)), close: () => aside.stdin.write("close\n"), kill: () => { try { process.kill(pid); } catch {} } };
}

export async function launch(data, args = []) {
  mkdirSync(data, { recursive: true });
  const port = await freePort();
  const app = await run(args, { MINNA_DATA: data, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` });
  const { began, ended } = app;
  let browser, page;
  for (let i = 0; !page && i < 300; i++) {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null);
    page = browser?.contexts()[0].pages().find((p) => p.url().startsWith("http://tauri.localhost"));
    // Connected to the empty page that is there first, playwright does not follow to the next.
    if (!page) await Promise.all([browser?.close(), sleep(50)]);
  }
  /** As when the power goes: nothing is asked and nothing gets time to finish. */
  const kill = async () => {
    await browser?.close().catch(() => {});
    app.kill();
    await ended;
  };
  /** As when somebody presses the cross in the corner. */
  const close = async () => {
    app.close();
    const code = await Promise.race([ended, sleep(20_000).then(() => "still running")]);
    await kill();
    if (code === "still running") throw new Error("the window did not close");
  };
  if (!page) {
    await kill();
    throw new Error("the window does not answer");
  }
  return { page, port, began, pid: app.pid, ended, kill, close };
}
