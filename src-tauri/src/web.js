// In a world of its own in each page, where the site's scripts do not reach. Minna asks `minnaNext` there what has happened, and gets the
// answer when something has, so it is a hand that turned the wheel. Nothing here counts as a press by the person.
(() => {
  /** A frame of the same site tells through the page, and knows only its own place. */
  const turned = (e) => (self === window.top ? minnaTurned(e.deltaY, e.clientX / innerWidth, e.clientY / innerHeight) : window.top.minnaTurned(e.deltaY, 0.5, 0.5));
  addEventListener("wheel", (e) => {
    if (!e.ctrlKey || !e.isTrusted) return;
    try {
      turned(e);
    } catch {
      return; // a frame from somewhere else
    }
    e.preventDefault();
    e.stopImmediatePropagation();
  }, { capture: true, passive: false });
  if (self !== window.top) return;

  /** Where a pressed link opens: "beside", "here", or as the browser and the site have it. */
  let way = "";
  let answers, wheel, chosen = false, told = false;
  function tell() {
    if (!answers) return;
    let news;
    if (chosen !== told) news = `chosen ${+(told = chosen)}`;
    else if (wheel) [news, wheel] = [wheel.join(" "), undefined];
    else return;
    answers(news);
    answers = undefined;
  }
  /** Whoever asked before is answered with nothing. */
  globalThis.minnaNext = (to) => {
    way = to;
    answers?.("");
    return new Promise((ok) => (answers = ok, tell()));
  };
  globalThis.minnaTurned = (by, x, y) => (wheel = [(wheel?.[0] ?? 0) + by, x, y], tell());

  // It is pressed once more in the way that opens it there, since a site leaves a press with Ctrl alone, also one that would else have opened
  // the link in a way of its own.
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

  let soon;
  document.addEventListener("selectionchange", () => {
    soon ??= setTimeout(() => {
      soon = undefined;
      chosen = !getSelection().isCollapsed;
      tell();
    }, 150);
  });

  // ---------------------------------------------------------------- the words of the page, when the person asks for them

  const SKIPPED = "script, style, template, noscript, iframe, object, embed, svg, math, canvas, video, audio, button, input, select, textarea, nav, aside, footer, dialog, [aria-hidden=true], [role=navigation]";
  /** What can be seen of it, within `range`, as HTML with nothing in it but words and where the links lead. */
  function copy(root, range) {
    const to = document.implementation.createHTMLDocument();
    let [left, letters] = [20_000, 200_000];
    const add = (n, into) => {
      if (left-- <= 0 || letters <= 0 || (range && !range.intersectsNode(n))) return;
      if (n.nodeType === 3) {
        const text = n.data.slice(n === range?.startContainer ? range.startOffset : 0, n === range?.endContainer ? range.endOffset : undefined).slice(0, letters);
        letters -= text.length;
        return into.append(text);
      }
      if (n.nodeType !== 1 || n.matches(SKIPPED) || !n.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return;
      const el = into.appendChild(to.createElement(n.localName));
      if (n.localName === "a" && /^https?:/.test(n.href)) {
        const url = new URL(n.href);
        url.username = url.password = "";
        if (url.href.length <= 2000) el.setAttribute("href", url.href);
      }
      for (const name of ["colspan", "rowspan"]) if (n.hasAttribute(name)) el.setAttribute(name, Math.min(50, n.getAttribute(name) | 0));
      for (const kid of n.childNodes) add(kid, el);
    };
    // The words may be in the middle of a list or a link.
    if (range && root.nodeType === 3) root = root.parentNode;
    add(root, to.body);
    return to.body.innerHTML;
  }
  /** What the page is about: its article, or else where most of its paragraphs are. */
  function about() {
    const long = (e) => e.innerText?.length ?? 0;
    const named = [...document.querySelectorAll("article, main, [role=main]")].slice(0, 50).map((e) => [e, long(e)]).sort((a, b) => b[1] - a[1])[0];
    if (named?.[1] > 200) return named[0];
    const count = new Map();
    for (const p of [...document.querySelectorAll("p")].slice(0, 3000)) if (p.parentElement) count.set(p.parentElement, (count.get(p.parentElement) ?? 0) + long(p));
    const [best, letters] = [...count].sort((a, b) => b[1] - a[1])[0] ?? [];
    return letters > 200 ? best : undefined;
  }
  globalThis.minnaRead = (what) => {
    if (what === "chosen") {
      const some = getSelection();
      if (some.isCollapsed || !some.rangeCount) return;
      const range = some.getRangeAt(0);
      return { html: copy(range.commonAncestorContainer, range), plain: some.toString().slice(0, 200_000) };
    }
    const root = about();
    return root && { html: copy(root), plain: root.innerText.slice(0, 200_000) };
  };
})();
