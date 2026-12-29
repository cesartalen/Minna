/** The plugin that makes a call, if one does. `listed`: what it changes is told in "What changed", by its name. */
export interface Who { id: string; listed: boolean; signal?: AbortSignal }
let calls: Who | undefined;
/** Only what is called at once is its doing, and not what comes after an `await`. */
export function as<T>(who: Who | undefined, run: () => T): T {
  const was = calls;
  calls = who;
  try {
    return run();
  } finally {
    calls = was;
  }
}
export const who = () => calls;
