import { look as usual } from "../state.svelte.ts";
import type { Entries, Look } from "../types.ts";

export const looks: Entries["look"][] = [
  { id: "clear", title: "Clear" },
  { id: "press", title: "Press", values: { hue: 27, face: "book", dense: 2, mode: "light" } },
  { id: "garden", title: "Garden", values: { hue: 158, paint: true, mode: "light" } },
  { id: "evening", title: "Evening", values: { hue: 42, mode: "dark" } },
  { id: "ink", title: "Ink", values: { ink: true, face: "narrow", read: "plain", dense: 0, mode: "light" } },
  { id: "night", title: "Night", values: { hue: 310, face: "book", mode: "dark" } },
];

export const whole = (l: Entries["look"]): Look => ({ ...usual, ...l.values, id: l.id });
export const isDark = ({ mode }: Look) => mode === "dark" || (mode === "auto" && !!globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches);
const alike = (a: Look, b: Look) => isDark(a) === isDark(b) && a.ink === b.ink && (a.ink || Math.abs(((a.hue - b.hue + 540) % 360) - 180) < 50);
/** The first look that nobody could take for one of those there are. When all are taken they come again in other colours.
 *  A light one follows the computer into the night. */
export function unlike(had: Look[], all = looks): Look {
  const some = [0, 60, 120, 180, 240, 300].flatMap((turn) => all.map(whole).map((l): Look => ({ ...l, mode: l.mode === "dark" ? "dark" : "auto", hue: (l.hue + turn) % 360 })));
  return some.find((l) => !had.some((h) => alike(l, h))) ?? some[had.length % some.length]!;
}
