import { view } from "../registry.svelte.ts";
import type { Entry } from "../types.ts";
import Tidy from "./Tidy.svelte";

export default [["layout", view("tidy", "Tidy", Tidy)]] satisfies Entry[];
