import type { Change, Range } from "../core.ts";
import { today } from "../ui.ts";
import { runs } from "./md.ts";
import { hunks } from "./versions.ts";

/** A paragraph without its marks. A box is still seen as one. */
export const said = (paragraph: string) => runs(paragraph.replace(/^[ \t]*(?:#+|>|[-*+](?: \[([ xX])\])?)[ \t]+/gm, (_, box?: string) => (box ? (box === " " ? "☐ " : "☑ ") : "")), "p").map((r) => r.t).join("");

const words = (text: string) => text.match(/\s*\S+/g) ?? [];
/** Where the words are that only one of two texts has. */
export function differing(before: string, after: string): [Range[], Range[]] {
  const [a, b] = [words(before), words(after)];
  const range = (all: string[], from: number, to: number): Range => {
    const start = all.slice(0, from).join("").length;
    const some = all.slice(from, to).join("");
    return [start + (some.length - some.trimStart().length), start + some.length];
  };
  const some = hunks(a, b);
  return [some.map((h) => range(a, h.from, h.to)), some.map((h) => range(b, h.at, h.at + h.put.length))];
}

const DAY = 86_400_000;
/** "last night", "today", "on 22 December". */
export function when(at: number, now = Date.now()) {
  const time = new Date(at);
  const days = Math.round((Date.parse(today(new Date(now))) - Date.parse(today(time))) / DAY);
  const night = time.getHours() < 6 ? 0 : time.getHours() > 20 ? 1 : -1;
  if (days === night) return "last night";
  if (days < 2) return days < 1 ? "today" : "yesterday";
  return `on ${time.toLocaleDateString("en-GB", { day: "numeric", month: "long" })}`;
}

/** What was done in the last day that something was done outside Minna. */
export const latest = (all: Change[]) => all.filter((c) => c.at > all[0]!.at - DAY);
