import type { Node } from "../types.ts";
import type { Rect } from "./tree.ts";

/**
 * Anything with `data-drag` can be pulled onto a page, also inside a plugin's form:
 *   part:italian   note:<id>   find:<words>   page:<id>   form:night   and a sheet of any kind as JSON: {"form":"scrap","note":"…"}
 * What has `data-note` and no `data-drag` is that note. A click still works: the drag begins after 6 pixels, on a touch screen
 * after a moment's rest (at once where CSS says `touch-action: none`). To take a pull for yourself, call `preventDefault` on
 * its `pointerdown`, as the wall does for headings.
 *
 * While something is held only a light card and a preview move. What can be dropped on says so with `target`:
 *   <div {@attach target(over)}>   `over` gives what letting go here would do, or null
 */
export interface Held {
  what: string;
  name: string;
  /** What it would put on a page, with ids of its own if it is not there yet. null for an empty page. */
  root: Node | null;
  /** The leaf on the open page it comes from, or where the same thing already is. */
  from: string | null;
  /** Set when only this sheet, one of several in `from`, is held. */
  sheet: string | null;
}
export interface Drop {
  /** Words after the name on the card: "to the left of The house". */
  says: string;
  /** Where the preview lies, in the window. */
  at?: Rect;
  /** The page as it would be, for the small map, and what is new in it. */
  root?: Node | null;
  fresh?: string[];
  /** The preview lies on a strong panel. */
  light?: boolean;
  /** Runs once, on release. */
  drop?(): void;
}
export type Over = (x: number, y: number, held: Held) => Drop | null;

class Drag {
  /** What is held now. */
  held = $state.raw<Held | null>(null);
}
export const drag = new Drag();

export const target = (over: Over) => (el: HTMLElement) => void [over, el];

/** Follows a pull that has begun, at most once a frame. Escape and a lost pointer end it with `ok` false. */
export function pull(start: PointerEvent, move: (e: PointerEvent) => void, end: (ok: boolean) => void) {
  void [start, move, end];
}
