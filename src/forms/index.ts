import { view } from "../registry.svelte.ts";
import type { Entry } from "../types.ts";
import List from "./List.svelte";

export default [["form", view("list", "List", List)]] satisfies Entry[];
