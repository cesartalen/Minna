import { relative } from "node:path";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";

export default {
  preprocess: vitePreprocess(),
  // Short, since every element and every rule carries one. Only when built: elsewhere the plugin has its own.
  compilerOptions: process.env.NODE_ENV === "production" ? { cssHash: ({ hash, filename }) => `s${hash(relative(".", filename)).slice(0, 4)}` } : {},
};
