import { readFileSync } from "node:fs";
/** How the app draws a text, since the look decides where a caret can stand. */
export const LOOK = `:root{--read:serif;--face:sans-serif;--wide:100%;--blue:#14c;--sub:#666;--line:#ccc;--col:#eee;--bg:#fff;--ink:#000;--pen:#fd0}body{margin:0;height:100vh;overflow:auto}*{box-sizing:border-box}h1,h2,h3,p,ul,ol,blockquote,pre{margin:0;padding:0}ul,ol{list-style:none}.ed{max-width:34em;margin:auto;padding:1em;outline:0;min-height:80vh}${/:global \{([^]*?)\n {2}\}\n/.exec(readFileSync("src/write/Editor.svelte", "utf8").replace(/\r\n/g, "\n"))[1]}`;
/** Shows every picture, as a small one. */
export const SHOW = `(written, img) => { img.src = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><rect width="60" height="40" fill="teal"/></svg>'); img.hidden = false; }`;
