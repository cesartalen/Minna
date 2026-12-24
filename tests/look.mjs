import { readFileSync } from "node:fs";
import { POLICY } from "./browser.mjs";
/** How the app draws a text, since the look decides where a caret can stand. */
const LOOK = `:root{--read:serif;--face:sans-serif;--wide:100%;--blue:#14c;--sub:#666;--line:#ccc;--col:#eee;--bg:#fff;--ink:#000;--pen:#fd0}body{margin:0;height:100vh;overflow:auto}*{box-sizing:border-box}h1,h2,h3,p,ul,ol,blockquote,pre{margin:0;padding:0}ul,ol{list-style:none}.ed{max-width:34em;margin:auto;padding:1em;outline:0;min-height:80vh}${/:global \{([^]*?)\n {2}\}\n/.exec(readFileSync("src/write/Editor.svelte", "utf8").replace(/\r\n/g, "\n"))[1]}`;
/** Shows every picture, as a small one. */
const SHOW = `window.show = (written, img) => { img.src = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><rect width="60" height="40" fill="teal"/></svg>'); img.hidden = false; }`;
/** Boxes for the made-up pages. */
const BOXES = ".flex{display:flex}.column{display:flex;flex-direction:column}.grid{display:grid}.tr{display:table-row}.td{display:table-cell}";

/** Opens a page with nothing but the editor, under the policy of the app, and the `code` as `window[name]`. */
export async function serve(page, name, code) {
  const files = {
    "/": ["text/html", '<!doctype html><link rel="stylesheet" href="look.css"><main id="app"></main><script src="show.js"></script>'],
    "/look.css": ["text/css", LOOK + BOXES],
    "/show.js": ["text/javascript", SHOW],
    "/code.js": ["text/javascript", code],
  };
  await page.route("http://localhost/**", (route) => {
    const [contentType, body] = files[new URL(route.request().url()).pathname] ?? ["text/plain", ""];
    return route.fulfill({ contentType, body, headers: { "content-security-policy": POLICY } });
  });
  await page.goto("http://localhost/");
  await page.evaluate(async (name) => (window[name] = await import("/code.js")), name);
}
