import { flushSync } from "svelte";

/**
 * While borders and sheets move, frames follow at once and what is in them within a few milliseconds each frame,
 * so that no frame is lost to setting text. Asked for again before its turn, the same function runs once.
 * What took long the last time waits until the hand has rested a moment, and is told that it is `late`.
 */
const BUDGET = 2;
/** For what has not been done before: a page that is opened should be whole soon, and nothing moves meanwhile. */
const FIRST = 12;
const LONG = 5;
const REST = 90;
type Work = (late: boolean) => void;
const due = new Map<Work, boolean>();
const waiting = new Set<Work>();
const took = new WeakMap<Work, number>();
let rest: ReturnType<typeof setTimeout> | undefined;
let frame = 0;
function rested() {
  for (const work of waiting) {
    took.delete(work);
    soon(work, true);
  }
  waiting.clear();
}
function run() {
  const start = performance.now();
  for (const [work, late] of due) {
    const from = performance.now();
    const budget = late || took.has(work) ? BUDGET : FIRST;
    due.delete(work);
    flushSync(() => work(late));
    void document.body.offsetHeight; // what the browser has to do for it counts too
    took.set(work, performance.now() - from);
    if (performance.now() - start > budget) break;
  }
  if (due.size) requestAnimationFrame(run);
}
export function soon(work: Work, late = false) {
  if (took.get(work)! > LONG) {
    waiting.add(work);
    clearTimeout(rest);
    cancelAnimationFrame(frame);
    // A long frame is no rest: what the hand did meanwhile is told before the next one.
    rest = setTimeout(() => (frame = requestAnimationFrame(rested)), REST);
    return;
  }
  if (!due.size) requestAnimationFrame(run);
  due.set(work, late);
}
