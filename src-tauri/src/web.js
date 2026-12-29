{
  // The site may say the same as this does, so it means no more than what it says: somebody turned the wheel here.
  const page = window.chrome?.webview;
  const send = page?.postMessage.bind(page);
  if (send) addEventListener("wheel", (e) => {
    if (!e.ctrlKey || !e.isTrusted) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    send(`${e.deltaY} ${e.clientX / innerWidth} ${e.clientY / innerHeight}`);
  }, { capture: true, passive: false });
  // Where a pressed link opens: "beside", "here", or as the browser and the site have it. It is pressed once more in the way that does so,
  // since a site leaves a press with Ctrl alone, also one that would else have opened the link in a way of its own.
  let way = "";
  page?.addEventListener("message", (e) => (way = e.data));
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
}
