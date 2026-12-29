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
}
