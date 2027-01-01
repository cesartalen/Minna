// Whatever floats over the sheets says so with `data-over`, or a web page of a plugin would lie over it and get what is typed there.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const FINE = {
  "Menu.svelte .menu": "a popover that closes by itself: no view is seen while one is open",
  "page/Card.svelte .card": "`.cover` lies over all while something is held",
  "page/Card.svelte .slot": "`.cover` too",
  "page/Borders.svelte .border": "between sheets, and not over them",
  "page/Thread.svelte svg": "a line in the paper of a sheet",
  "wall/Stage.svelte .lasso": "nobody writes or presses there: a hand draws it",
  "wall/Stage.svelte .guide": "a line that is shown while a sheet is moved",
};

test("everything that floats has the mark, so that no web page covers it", () => {
  const without = [];
  let marked = 0;
  for (const name of readdirSync("src", { recursive: true }).map((n) => String(n).replaceAll("\\", "/")).filter((n) => n.endsWith(".svelte"))) {
    const [markup, css = ""] = readFileSync(`src/${name}`, "utf8").split("<style>");
    const tags = markup.match(/<[a-z][^]*?(?=\n\s*<|<\/|$)/g) ?? [];
    for (const [, select, rules] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const z = Number(/z-index: ?(\d+)/.exec(rules)?.[1] ?? 0);
      if (!/position: ?fixed/.test(rules) && z < 3) continue;
      const last = select.trim().split(",").at(-1).trim().split(/[ >]+/).at(-1);
      const [, dot, word] = /^(\.?)([a-z]+)/.exec(last) ?? [];
      const its = tags.filter((tag) => (dot ? new RegExp(`class=[^>]*?\\b${word}\\b`).test(tag) : tag.startsWith(`<${word}`)));
      if (its.length && its.every((tag) => tag.includes("data-over"))) marked++;
      else if (!FINE[`${name} ${dot}${word}`]) without.push(`${name} ${select.trim()} { ${/position: ?\w+/.exec(rules)?.[0]} z ${z} } ${its.length}`);
    }
    for (const tag of tags) if (/popover="manual"/.test(tag) && !tag.includes("data-over")) without.push(`${name} ${tag.slice(0, 60)}`);
  }
  assert.deepEqual(without, []);
  assert.ok(marked > 9, `${marked}`);
});
