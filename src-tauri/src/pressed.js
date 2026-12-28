// Put in the page by the core, but in a world of its own: plugins see the same page, but nothing in here, and what is changed out there
// (functions, properties, events) is as it was in here. `isTrusted` is the browser's own word that a person did it. Only this world has
// `minnaPressed`, which tells the core.
if (window === top) {
  /** The link that Enter went down on, before any plugin could move the keyboard to another. */
  let entered;
  const linkOf = (e) => e.composedPath().find((n) => n.localName === "a" && /^https?:/.test(n.href));
  const press = (e) => {
    const link = linkOf(e);
    const mouse = e.detail > 0;
    const enter = !mouse && link && link === entered;
    entered = null;
    if (!e.isTrusted || !link || e.button > 1 || !(mouse || enter)) return;
    // Where one writes, a press only moves the caret.
    if (link.isContentEditable && !e.ctrlKey && !e.metaKey) return;
    minnaPressed(link.href);
  };
  addEventListener("keydown", (e) => (entered = e.isTrusted && e.key === "Enter" && !e.repeat && e.target === linkOf(e) ? e.target : null), true);
  addEventListener("click", press, true);
  addEventListener("auxclick", press, true);
}
