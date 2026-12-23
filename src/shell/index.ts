import { view } from "../registry.svelte.ts";
import { app } from "../state.svelte.ts";
import type { Entry } from "../types.ts";
import Bar from "./Bar.svelte";
import Column from "./Column.svelte";
import Settings from "./Settings.svelte";
import Shell from "./Shell.svelte";

export default [
  ["piece", view("shell", "Minna", Shell)],
  ["piece", view("column", "Left column", Column)],
  ["piece", view("bar", "Top bar", Bar)],
  ["piece", view("settings", "Settings", Settings)],
  ["command", { id: "settings", title: "Settings", key: "Ctrl ,", run: () => (app.dialog = "settings") }],
  ["look", { id: "clear", title: "Clear" }],
  ["look", { id: "evening", title: "Evening", values: { hue: 78, mode: "dark" } }],
] satisfies Entry[];
