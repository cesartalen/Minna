import { view } from "../registry.svelte.ts";
import type { Entry } from "../types.ts";
import Wall from "./Wall.svelte";

export default [["layout", view("free", "Free", Wall)]] satisfies Entry[];
