import type { Writing } from "../write/writing.svelte.ts";

/** What is being written straight on the wall, by its sheet's id. It is still there after a look at another page. */
export const here = new Map<string, Writing>();
