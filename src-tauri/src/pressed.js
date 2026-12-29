// Put in the page by the core, but in a world of its own: plugins see the same page, but nothing in here, and what is changed out there
// (functions, properties, events) is as it was in here. `isTrusted` is the browser's own word that a person did it. Only this world has
// `minnaPressed`, which tells the core.
if (window === top) {
  /** The link that a finger, a pen, the mouse or Enter went down on, with where it led then. One press opens one link: the browser passes a
   *  press on from a label to what it names, as a click that looks as real, and so on from one to the next. */
  let down;
  /** In an SVG it is an object, with the address as it was written. */
  const leads = (link) => link.href?.baseVal ?? link.href;
  /** Not to Minna itself, where an address without a host leads. */
  const out = (to) => /^https?:/.test(to) && URL.canParse(to) && new URL(to).host !== location.host;
  const linkOf = (e) => e.composedPath().find((n) => n.localName === "a" && out(leads(n)));
  /** What is in an SVG does not say if one writes there, but what is around the outermost does. */
  const written = (n) => {
    const svg = n.parentElement?.closest("svg");
    return svg ? written(svg) : (n.localName === "svg" ? n.parentElement : n)?.isContentEditable;
  };
  const on = (e, link, key) => link && { link, key, href: leads(link), when: performance.timeOrigin + e.timeStamp };
  addEventListener("pointerdown", (e) => {
    // A second finger is no press on a link, and ends the first.
    if (e.isTrusted) down = e.isPrimary && e.button < 2 ? on(e, linkOf(e), false) : undefined;
  }, true);
  addEventListener("pointercancel", (e) => e.isTrusted && (down = undefined), true);
  addEventListener("keydown", (e) => {
    if (!e.isTrusted) return;
    if (e.key === "Enter") down = !e.repeat && e.target === linkOf(e) ? on(e, e.target, true) : undefined;
    else if (down?.key) down = undefined;
  }, true);
  const press = (e) => {
    if (!e.isTrusted) return;
    const was = down;
    down = undefined;
    if (!was || linkOf(e) !== was.link || e.button > 1 || was.key !== (e.detail === 0)) return;
    // Where one writes, a press only moves the caret.
    if (written(was.link) && !e.ctrlKey && !e.metaKey) return;
    minnaPressed(`${was.when} ${was.href}`);
  };
  addEventListener("click", press, true);
  addEventListener("auxclick", press, true);
}
