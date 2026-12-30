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

  // A form whose field is called "matches", and a page with a picture called "title", have those in the place of what every element has. So
  // it is asked of what all of them are made from.
  const of = (kind, what) => {
    const { get, value } = Object.getOwnPropertyDescriptor(kind.prototype, what);
    return Function.prototype.call.bind(get ?? value);
  };
  const [type, kids, parent, data] = [of(Node, "nodeType"), of(Node, "childNodes"), of(Node, "parentElement"), of(CharacterData, "data")];
  const [matches, name, get, seen, box] = ["matches", "localName", "getAttribute", "checkVisibility", "getBoundingClientRect"].map((what) => of(Element, what));
  const [words, title, find] = [of(HTMLElement, "innerText"), of(Document, "title"), of(Document, "querySelectorAll")];
  /** One on the web, without the name and password that can stand before an @, or "". */
  function address(href) {
    if (!/^https?:/.test(href)) return "";
    const url = new URL(href);
    url.username = url.password = "";
    return url.href.length <= 2000 ? url.href : "";
  }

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
    const a = e.composedPath().find((x) => x instanceof Element && matches(x, "a[href], area[href]"));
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
  const colour = (text) => {
    const [r, g, b, a = 1] = (text.match(/[\d.]+/g) ?? []).map(Number);
    return /^rgb/.test(text) ? { r, g, b, a } : undefined;
  };
  /** What the page hides in the usual ways, with all that is in it: not shown, cut away. One that wants to can find others. */
  function hides(el, look) {
    if (!seen(el, { opacityProperty: true }) || look.opacity < 0.05) return true;
    if (look.clip !== "auto" && /absolute|fixed/.test(look.position)) return true;
    if (/^(inset\((50|[6-9]\d|100)(\.\d+)?%|circle\(0|polygon\(0)/.test(look.clipPath)) return true;
    if (/hidden|clip/.test(look.overflow) && look.display !== "inline") {
      const { width, height } = box(el);
      if (width <= 1 || height <= 1) return true;
    }
    return false;
  }
  /** And its own words: no size, or the colour of what is behind them. What is in it may have another look. */
  function faint(look, back) {
    if (look.visibility !== "visible" || parseFloat(look.fontSize) < 3) return true;
    if (look.textShadow !== "none" || parseFloat(look.webkitTextStrokeWidth) > 0) return false; // an outline is seen without a colour
    let own = colour(look.webkitTextFillColor);
    if (own?.a < 0.05 && back?.ink) own = back.ink;
    return !!own && (own.a < 0.05 || (!!back && Math.abs(own.r - back.r) + Math.abs(own.g - back.g) + Math.abs(own.b - back.b) < 24));
  }
  /** The colour behind the words, or nothing when it cannot be told, as over a picture. */
  function behind(look, back) {
    const own = colour(look.backgroundColor);
    // It fills the letters, and what is behind them is as before.
    if (/text/.test(look.backgroundClip)) return { ...back, ink: look.backgroundImage === "none" ? own : { a: 1 } };
    if (look.backgroundImage !== "none") return;
    return !own || (own.a > 0.05 && own.a < 1) ? undefined : own.a ? own : back;
  }
  /** The browser's own colour, behind a page that has none. */
  function paper() {
    const own = getComputedStyle(find(document, ":root")[0]).colorScheme;
    const meta = find(document, "meta[name=color-scheme i]")[0];
    const said = own === "normal" && meta ? get(meta, "content") : own;
    const dark = /dark/i.test(said) && (!/light/i.test(said) || matchMedia("(prefers-color-scheme: dark)").matches);
    return dark ? { r: 18, g: 18, b: 18 } : { r: 255, g: 255, b: 255 };
  }
  const around = new Range();
  function beside(text) {
    around.selectNodeContents(text);
    const all = [...around.getClientRects()];
    return all.length > 0 && all.every((r) => r.width < 1 || r.height < 1 || r.right + scrollX <= 0 || r.bottom + scrollY <= 0);
  }
  /** What can be seen of it, within `range`, as HTML with nothing in it but words and where the links lead. */
  function copy(root, range) {
    const to = new DOMParser().parseFromString("", "text/html");
    let [left, letters] = [20_000, 200_000];
    const add = (n, into, back, hidden) => {
      if (left-- <= 0 || letters <= 0 || (range && !range.intersectsNode(n))) return;
      if (type(n) === 3) {
        const text = data(n).slice(n === range?.startContainer ? range.startOffset : 0, n === range?.endContainer ? range.endOffset : undefined).slice(0, letters);
        if (text.trim() && (hidden || beside(n))) return;
        letters -= text.length;
        return into.append(text);
      }
      if (type(n) !== 1 || matches(n, SKIPPED)) return;
      const look = getComputedStyle(n);
      if (hides(n, look)) return;
      back = behind(look, back);
      hidden = faint(look, back);
      const el = into.appendChild(to.createElement(name(n)));
      const href = name(n) === "a" ? address(String(n.href)) : "";
      if (href) el.setAttribute("href", href);
      for (const what of ["colspan", "rowspan"]) if (get(n, what)) el.setAttribute(what, Math.min(50, get(n, what) | 0));
      for (const kid of kids(n)) add(kid, el, back, hidden);
    };
    // The words may be in the middle of a list or a link.
    if (range && type(root) === 3) root = parent(root);
    let back = paper();
    const above = [];
    for (let e = parent(root); e && above.length < 1000; e = parent(e)) above.unshift(e);
    for (const e of above) back = behind(getComputedStyle(e), back);
    add(root, to.body, back, false);
    return { html: to.body.innerHTML, whole: left > 0 && letters > 0 };
  }
  const long = (e) => (e instanceof HTMLElement ? words(e).length : 0);
  /** What the page is about: its article, or else where most of its paragraphs are. */
  function about() {
    const named = [...find(document, "article, main, [role=main]")].slice(0, 50).map((e) => [e, long(e)]).sort((a, b) => b[1] - a[1])[0];
    if (named?.[1] > 200) return named[0];
    const count = new Map();
    for (const p of [...find(document, "p")].slice(0, 3000)) if (parent(p)) count.set(parent(p), (count.get(parent(p)) ?? 0) + long(p));
    const [best, letters] = [...count].sort((a, b) => b[1] - a[1])[0] ?? [];
    return letters > 200 ? best : undefined;
  }
  /** The words, with the address and the title that the page has at this moment: it may be another in the next. */
  globalThis.minnaRead = (what) => {
    const it = { url: address(location.href), title: title(document).slice(0, 1000), html: "", plain: "", whole: true };
    if (what === "chosen") {
      const some = getSelection();
      if (some.isCollapsed || !some.rangeCount) return it;
      const range = some.getRangeAt(0);
      return { ...it, ...copy(range.commonAncestorContainer, range), plain: some.toString().slice(0, 200_000) };
    }
    try {
      const root = about();
      return root ? { ...it, ...copy(root), plain: words(root).slice(0, 200_000) } : it;
    } catch {
      return it; // so deep that nobody could follow it
    }
  };
})();
