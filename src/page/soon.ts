import { flushSync } from "svelte";

/**
 * While borders and sheets move, frames follow at once and what is in them within a few milliseconds each frame,
 * so that no frame is lost to setting text. Asked for again before its turn, the same function runs once.
 */
const BUDGET = 4;
const due = new Set<() => void>();
function run() {
  const end = performance.now() + BUDGET;
  for (const work of due) {
    due.delete(work);
    flushSync(work);
    if (performance.now() > end) break;
  }
  if (due.size) requestAnimationFrame(run);
}
export function soon(work: () => void) {
  if (!due.size) requestAnimationFrame(run);
  due.add(work);
}
