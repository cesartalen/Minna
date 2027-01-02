import type { Hand } from "../types.ts";

/** The text somebody writes in, or did last. The editor sets it, for plugins to ask. */
export const hand: {
  now?: (by?: string) => Hand | null;
  /** A plugin is asked something, or shows something. If it wrote then, it would be asked again, without end. */
  asked?: boolean;
  /** The plugins that are in the middle of a hook, once for each. */
  hooks?: { id: string }[];
  /** The last key wrote something. Nothing is offered to whoever only moves about, nor after what a plugin has written. */
  typed?: boolean;
} = {};
/** The plugins that are in the middle of `together`. What each writes in a text until it is over is one step to undo. */
const groups = new Map<string, { n: number }>();
export const groupOf = (by?: string): object | undefined => groups.get(by ?? "");
export async function grouped(by: string, run: () => unknown) {
  const group = groups.get(by) ?? { n: 0 };
  groups.set(by, group);
  group.n++;
  try {
    await run();
  } finally {
    if (!--group.n) groups.delete(by);
  }
}
/** Runs what must not write in the text. */
export function asking<T>(run: () => T): T {
  const was = hand.asked;
  hand.asked = true;
  try {
    return run();
  } finally {
    hand.asked = was;
  }
}
