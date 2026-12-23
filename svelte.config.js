import { relative } from "node:path";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";

export default {
  preprocess: vitePreprocess(),
  // Short, since every element and every rule carries one.
  compilerOptions: { cssHash: ({ hash, filename }) => `s${hash(relative(".", filename)).slice(0, 4)}` },
};
