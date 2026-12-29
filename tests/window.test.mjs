// The first start in the real release window, with nothing in it.
import assert from "node:assert/strict";
import test from "node:test";
import { fresh, launch } from "./window.mjs";

test("opens a painted window that keeps to its content policy", { timeout: 60_000 }, async () => {
  const { page, kill } = await launch(fresh("empty"));
  try {
    await page.getByRole("heading", { name: "Where should your notes live?" }).waitFor();
    assert.equal(await page.evaluate(() => fetch("https://example.invalid/").then(() => "open", () => "blocked")), "blocked");
    const refused = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke("plugin:window|set_title", { label: "main", value: "x" }).then(() => "allowed", String),
    );
    assert.match(refused, /not allowed|not found/);

    // Nobody is asked about what Settings says nothing of. That no file is fetched cannot be seen here: playwright takes over the downloads.
    const asked = await page.evaluate(() => {
      const soon = new Promise((ok) => setTimeout(() => ok("somebody is asked"), 3000));
      const ways = [navigator.mediaDevices.getUserMedia({ video: true }), navigator.mediaDevices.getUserMedia({ audio: true }), new Promise((ok, no) => navigator.geolocation.getCurrentPosition(ok, no)), Notification.requestPermission().then((x) => { throw { message: x }; })];
      return Promise.all(ways.map((way) => Promise.race([way.then(() => "allowed"), soon]).catch((e) => e.message)));
    });
    for (const said of asked) assert.match(said, /denied|not found/i);
  } finally {
    await kill();
  }
});
