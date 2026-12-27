import type { Minna } from "../../types.ts";

/** A small field over any program, for one line to the inbox. The core has the key and the window. What is
 *  in the window is `src/capture.ts`, which only talks to this and may ask the core for nothing. */
export function start(minna: Minna) {
  const field = new BroadcastChannel("capture");
  const { capture } = minna.core;
  field.onmessage = async ({ data }: MessageEvent<"look" | "away" | { text: string }>) => {
    if (data === "look") {
      const { dataset, style } = document.documentElement;
      return field.postMessage({ theme: dataset.theme, style: style.cssText });
    }
    try {
      if (data !== "away") {
        await minna.notes.create(data.text);
        field.postMessage({ kept: true });
      }
      await capture("hide");
    } catch (e) {
      field.postMessage({ failed: (e as Error).message });
    }
  };
  void capture("on");
  return () => {
    field.close();
    void capture("off");
  };
}
