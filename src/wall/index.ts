import { view } from "../registry.svelte.ts";
import type { Entry } from "../types.ts";
import Here from "./Here.svelte";
export { start } from "./here.ts";
import Wall from "./Wall.svelte";

export default [
  ["layout", view("free", "Free", Wall)],
  ["form", { ...view("here", "A new note", Here), least: [280, 220] }],
] satisfies Entry[];
