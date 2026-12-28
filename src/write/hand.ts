import type { Hand } from "../types.ts";

/** The text somebody writes in, or did last. The editor sets it, for plugins to ask. */
export const hand: { now?: () => Hand | null } = {};
