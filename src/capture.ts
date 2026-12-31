import "./app.css";
import "./capture.css";
import "./refuse.ts";

/** The small window of the plugin `quick-capture`. Everything is done by the plugin, in Minna's own window. */
const plugin = new BroadcastChannel("capture");
const field = document.querySelector("input")!;
const said = document.querySelector("p")!;
const HOW = "Enter keeps it in your inbox. Esc closes.";
/** What is on its way to the inbox, as it stood in the field. */
let sent = "";
let waiting: ReturnType<typeof setTimeout> | undefined;

function tell(text = HOW) {
  clearTimeout(waiting);
  waiting = undefined;
  said.textContent = text;
}
/** What is written stays until it is known to be kept. */
plugin.onmessage = ({ data }: MessageEvent<{ theme?: string; style?: string; kept?: true; failed?: string }>) => {
  if (data.style !== undefined) {
    document.documentElement.dataset.theme = data.theme;
    document.documentElement.style.cssText = data.style;
  } else {
    tell(data.failed && `This was not kept: ${data.failed}`);
    if (!data.kept) return;
    // Only that goes: somebody may have typed on.
    if (field.value.startsWith(sent)) field.setRangeText("", 0, sent.length);
    if (!field.value.trim()) plugin.postMessage("away");
  }
};
addEventListener("keydown", (e) => {
  if (e.isComposing || waiting) return;
  const text = field.value.trim();
  if (e.key === "Escape") plugin.postMessage("away");
  if (e.key !== "Enter" || e.repeat || !text) return;
  waiting = setTimeout(tell, 5000, "Minna does not answer. What you wrote is still here.");
  sent = field.value;
  plugin.postMessage({ text });
});
addEventListener("contextmenu", (e) => e.preventDefault());
function begin() {
  plugin.postMessage("look");
  if (!waiting) tell();
  field.focus();
}
addEventListener("focus", begin);
begin();
