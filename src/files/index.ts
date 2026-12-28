import { view } from "../registry.svelte.ts";
import type { Entry } from "../types.ts";
import File from "./File.svelte";

export { start } from "./files.svelte.ts";
export default [["form", { ...view("file", "File", File), least: [270, 200] }]] satisfies Entry[];
