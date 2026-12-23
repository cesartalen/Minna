import { flushSync } from "svelte";

/**
 * While borders and sheets move, frames follow at once and what is in them within a few milliseconds each frame,
 * so that no frame is lost to setting text. Asked for again before its turn, the same function runs once.
 * What took long the last time waits until the hand has rested a moment.
 */
const BUDGET = 2;
const LONG = 5;
const REST = 90;
const due = new Set<() => void>();
const waiting = new Set<() => void>();
const took = new WeakMap<() => void, number>();
let rest: ReturnType<typeof setTimeout> | undefined;
function run() {
  const end = performance.now() + BUDGET;
  for (const work of due) {
    const from = performance.now();
    due.delete(work);
    flushSync(work);
    void document.body.offsetHeight; // what the browser has to do for it counts too
    took.set(work, performance.now() - from);
    if (performance.now() > end) break;
  }
  if (due.size) requestAnimationFrame(run);
}
export function soon(work: () => void) {
  if (took.get(work)! > LONG) {
    waiting.add(work);
    clearTimeout(rest);
    rest = setTimeout(() => {
      for (const work of waiting) {
        took.delete(work);
        soon(work);
      }
      waiting.clear();
    }, REST);
    return;
  }
  if (!due.size) requestAnimationFrame(run);
  due.add(work);
}
