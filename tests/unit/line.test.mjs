import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const { inLine } = await load("line.ts");
const { as } = await load("who.ts");

test("a flood of one plugin's waits, in its order, and holds up nobody else", async () => {
  const off = new AbortController();
  const by = (id) => ({ id, listed: false, signal: off.signal });
  let [under, most] = [0, 0];
  const done = [];
  const ends = [];
  const call = (n) => async () => {
    most = Math.max(most, ++under);
    await new Promise((ok) => ends.push(ok));
    under--;
    done.push(n);
    if (n === 3) throw new Error("odd");
    return n;
  };
  const end = async (many) => { for (let i = 0; i < many; i++) { ends.shift()(); await new Promise((ok) => setImmediate(ok)); } };
  const flood = Array.from({ length: 10 }, (_, n) => as(by("a"), () => inLine(4, call(n))).catch((e) => e.message));
  assert.equal(under, 4, "begun at once, as if there were no line");
  // Minna itself, another plugin, and what goes on for long.
  const others = [inLine(4, call("minna")), as(by("b"), () => inLine(4, call("b"))), as(by("a"), () => inLine(9, call("long")))];
  assert.equal(under, 7);
  await end(9);
  assert.deepEqual(done, [0, 1, 2, 3, "minna", "b", "long", 4, 5]);
  assert.deepEqual(await Promise.all(others), ["minna", "b", "long"]);
  assert.equal(under, 4, "one that failed lets the next in too");
  // Turned off: what has begun ends, and what waits never begins.
  const late = as(by("a"), () => inLine(4, call("late"))).catch((e) => e.name);
  off.abort();
  await end(4);
  assert.equal(await late, "AbortError");
  assert.deepEqual(await Promise.all(flood), [0, 1, 2, "odd", 4, 5, 6, 7, 8, 9]);
  assert.equal(under, 0);
  // What it asks for after that is let in: it can still read.
  const read = as(by("a"), () => inLine(4, call("read")));
  await end(1);
  assert.equal(await read, "read");
  const again = as({ id: "a", listed: false }, () => inLine(4, call("again")));
  await end(1);
  assert.equal(await again, "again", "the line is empty again");
});
