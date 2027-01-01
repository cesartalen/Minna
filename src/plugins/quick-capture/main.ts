import type { Minna } from "../../types.ts";

/** A small field over any program, for one line to the inbox. What is in its window is `src/capture.ts`, which only talks to this and
 *  may ask the core for nothing. */
export function start({ desktop, notes }: Minna) {
  const field = new BroadcastChannel("capture");
  // Made now, so that it is there at once when it is wanted.
  const small = desktop.window("capture.html", { width: 620, height: 96, title: "Quick capture" });
  field.onmessage = async ({ data }: MessageEvent<"look" | "away" | { text: string }>) => {
    if (data === "look") {
      const { dataset, style } = document.documentElement;
      return field.postMessage({ theme: dataset.theme, style: style.cssText });
    }
    try {
      if (data === "away") return await (await small).hide();
      await notes.create(data.text);
      field.postMessage({ kept: true }); // it answers "away" when nothing more is written there
    } catch (e) {
      field.postMessage({ failed: (e as Error).message });
    }
  };
  // The key closes it again too.
  void small.then(({ toggle }) => desktop.key("Alt Shift N", () => void toggle().catch(() => {}))); // not while the system asks something
  return () => field.close();
}
