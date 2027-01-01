// Two versions of a long note: only what differs is a change, however long it is.
import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const { hunks, merge } = await load("write/versions.ts");
const { mover } = await load("write/places.ts");
const list = (n, at = {}) => Array.from({ length: n }, (_, i) => at[i] ?? `- item ${i}`).join("\n") + "\n";

for (const n of [1500, 2100, 6000])
  test(`${n} lines: somebody writes in the middle while an agent changes the top and the end`, () => {
    const base = list(n);
    const mine = list(n, { [n / 2]: "- mine" });
    for (const top of ["- top", "- top\n- one more"]) {
      const { text, clashes } = merge(base, mine, list(n, { 1: top, [n - 2]: "- end" }));
      assert.equal(text, list(n, { 1: top, [n / 2]: "- mine", [n - 2]: "- end" }));
      assert.deepEqual(clashes, []);
    }
  });

test("a long text with lines that are alike, moved, added and taken away: the changes make the one into the other", () => {
  let seed = 7;
  const any = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (const kinds of [3, 900, 1e6]) {
    const a = Array.from({ length: 2600 }, () => `line ${any(kinds)}`);
    const b = [...a];
    for (let i = 0; i < 60; i++) {
      const what = any(3);
      if (what === 0) b.splice(any(b.length), any(4));
      else if (what === 1) b.splice(any(b.length), 0, `new ${i}`);
      else b.splice(any(b.length), 0, ...b.splice(any(b.length), 3));
    }
    b[0] = "first";
    b.push("last");
    const all = hunks(a, b);
    const made = [...a];
    for (const h of all.toReversed()) made.splice(h.from, h.to - h.from, ...h.put);
    assert.deepEqual(made, b);
    assert.ok(all.every((h, i) => !i || h.from > all[i - 1].to), "in order, with something the same between them");
    assert.ok(all.every((h) => b.slice(h.at, h.at + h.put.length).join() === h.put.join()));
    if (kinds > 3) assert.ok(all.length > 20, `${all.length} changes`);
  }
});

test("the caret is found again in a long note that is written anew, without a wait", () => {
  let seed = 5;
  const word = () => `word${(seed = (seed * 48271) % 2147483647) % 3000}`;
  const old = Array.from({ length: 250 }, () => Array.from({ length: 60 }, word).join(" "));
  const now = ["One more first.", ...old.map((line, i) => line.replace(/ \S+$/, ` other${i}`))];
  const from = performance.now();
  assert.deepEqual(mover(old, now, null)(125, 20), { n: 126, o: 20, gone: false });
  const ms = performance.now() - from;
  assert.ok(ms < 60_000, `${Math.round(old.join().length / 1024)} KB took ${Math.round(ms)} ms`); // it takes a tenth of this. Before, the memory ran out
});
