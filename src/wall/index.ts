import { view } from "../registry.svelte.ts";
import type { Entry } from "../types.ts";
import Here from "./Here.svelte";
import Picture from "./Picture.svelte";
export { start } from "./here.ts";
import Wall from "./Wall.svelte";
import Web from "./Web.svelte";

export default [
  ["layout", view("free", "Free", Wall)],
  ["form", { ...view("here", "A new note", Here), least: [280, 220] }],
  ["form", { ...view("web", "A page on the web", Web), least: [180, 120] }],
  ["form", { ...view("picture", "Picture", Picture), least: [180, 120] }],
] satisfies Entry[];
