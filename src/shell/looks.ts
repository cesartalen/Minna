import type { Entries } from "../types.ts";

export const looks: Entries["look"][] = [
  { id: "clear", title: "Clear" },
  { id: "press", title: "Press", values: { hue: 27, face: "book", dense: 2, mode: "light" } },
  { id: "garden", title: "Garden", values: { hue: 158, paint: true, mode: "light" } },
  { id: "evening", title: "Evening", values: { hue: 78, mode: "dark" } },
  { id: "ink", title: "Ink", values: { ink: true, face: "narrow", read: "plain", dense: 0, mode: "light" } },
  { id: "night", title: "Night", values: { hue: 310, face: "book", mode: "dark" } },
];
