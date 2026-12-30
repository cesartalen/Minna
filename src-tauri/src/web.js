// In a world of its own in each page, where the site's scripts do not reach: only there is `minnaWeb`, and so it is a hand that turned
// the wheel. Nothing is sent to the page in a way that would count as a press by the person.
(() => {
  const tell = globalThis.minnaWeb;
  const top = self === window.top;
  addEventListener("wheel", (e) => {
    if (!e.ctrlKey || !e.isTrusted) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    // A frame knows only its own place.
    tell(top ? `${e.deltaY} ${e.clientX / innerWidth} ${e.clientY / innerHeight}` : `${e.deltaY} 0.5 0.5`);
  }, { capture: true, passive: false });
  if (!top) return;
  // Where a pressed link opens: "beside", "here", or as the browser and the site have it. It is pressed once more in the way that does so,
  // since a site leaves a press with Ctrl alone, also one that would else have opened the link in a way of its own.
  let way = "";
  globalThis.minnaWay = (to) => (way = to);
  tell("ready");
  addEventListener("pageshow", (e) => e.persisted && tell("ready")); // back to a page that was kept as it was
  addEventListener("click", (e) => {
    const a = e.composedPath().find((x) => x.matches?.("a[href], area[href]"));
    if (!way || !e.isTrusted || e.button || e.shiftKey || e.altKey || !a || a.hasAttribute("download") || !/^https?:/.test(a.href)) return;
    const beside = (way === "beside") !== e.ctrlKey;
    if (beside ? e.ctrlKey || a.href.split("#")[0] === location.href.split("#")[0] : !e.ctrlKey && !/^_blank$/i.test(a.target)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const target = a.getAttribute("target");
    a.target = beside ? "_blank" : "_self";
    a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, view: window, ctrlKey: beside, clientX: e.clientX, clientY: e.clientY }));
    if (target === null) a.removeAttribute("target");
    else a.target = target;
  }, true);
})();
