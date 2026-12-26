/**
 * One tab stop for a whole list, and the arrow keys inside it: to whatever lies nearest on that side, so it works for
 * lists, grids and rows with a button at their end alike. Home and End go to the first and the last. A menu inside is its own.
 */
export function arrows(el: HTMLElement) {
  const every = () => [...el.querySelectorAll<HTMLElement>("button:not(:disabled), a[href]")].filter((e) => e.closest("[popover]") === el.closest("[popover]"));
  const all = () => every().filter((e) => e.offsetParent);
  /** Where one has been, or what is chosen. Until then the stop is whatever comes first. */
  let reached: HTMLElement | undefined;
  const stop = (on: HTMLElement | undefined) => {
    for (const e of every()) if (e.getAttribute("tabindex") !== (e === on ? "0" : "-1")) e.tabIndex = e === on ? 0 : -1;
  };
  // Also when something new has come: that is no stop of its own, and does not take the place one had reached.
  const start = () => {
    const some = all();
    const chosen = some.find((e) => e.matches("[aria-current], [aria-pressed=true], [aria-checked=true], [aria-selected=true]"));
    reached = some.find((e) => e === document.activeElement) ?? chosen ?? some.find((e) => e === reached);
    stop(reached ?? some[0]);
  };
  function nearest(from: HTMLElement, key: string) {
    const a = from.getBoundingClientRect();
    const level = key === "ArrowLeft" || key === "ArrowRight";
    const way = key === "ArrowRight" || key === "ArrowDown" ? 1 : -1;
    const far = (e: HTMLElement) => {
      const r = e.getBoundingClientRect();
      const [x, y] = [r.x + r.width / 2 - a.x - a.width / 2, r.y + r.height / 2 - a.y - a.height / 2];
      const [along, across] = level ? [x * way, Math.abs(y)] : [y * way, Math.abs(r.x - a.x)];
      return along < 3 || (level && across > a.height / 2) ? Infinity : along * 4 + across;
    };
    const [best] = all().map((e) => [far(e), e] as const).filter(([d]) => d < Infinity).sort((p, q) => p[0] - q[0]);
    return best?.[1];
  }
  function onkeydown(e: KeyboardEvent) {
    const at = e.target as HTMLElement;
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || at.matches("input, textarea")) return;
    const some = all();
    const to = e.key === "Home" ? some[0] : e.key === "End" ? some.at(-1) : e.key.startsWith("Arrow") ? nearest(at, e.key) : undefined;
    if (!to) return;
    e.preventDefault();
    to.focus();
  }
  const onfocusin = (e: FocusEvent) => all().includes(e.target as HTMLElement) && stop((reached = e.target as HTMLElement));
  queueMicrotask(start); // it measures, which costs least when everything around it has been put in place
  const observer = new MutationObserver(start);
  observer.observe(el, { childList: true, subtree: true, attributeFilter: ["hidden", "disabled"] });
  el.addEventListener("keydown", onkeydown);
  el.addEventListener("focusin", onfocusin);
  return () => {
    observer.disconnect();
    el.removeEventListener("keydown", onkeydown);
    el.removeEventListener("focusin", onfocusin);
  };
}
