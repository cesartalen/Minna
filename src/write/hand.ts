import type { Hand } from "../types.ts";

/** The text somebody writes in, or did last. The editor sets it, for plugins to ask. */
export const hand: {
  now?: () => Hand | null;
  /** A plugin is asked something, or shows something. If it wrote then, it would be asked again, without end. */
  asked?: boolean;
  /** The plugins that are in the middle of a hook, once for each. */
  hooks?: { id: string }[];
  /** The last key wrote something. Nothing is offered to whoever only moves about, nor after what a plugin has written. */
  typed?: boolean;
} = {};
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
