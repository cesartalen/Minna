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
  let answers, wheel, chosen = false, told = false, here = location.href !== "about:blank", moved = false, writes = 0, found = 0;
  function tell() {
    if (!answers) return;
    let news;
    // Somebody has gone back or forward to this page, or loaded it again, and has a place in it. Else it is begun from its beginning.
    if (here) here = !(news = `here ${+/^(back|reload)/.test(performance.getEntriesByType("navigation")[0]?.type)}`);
    else if (moved) moved = !(news = `place ${place().join(" ")}`);
    else if (found === 1) found = 0, news = "there";
    else if (writes === 1) writes = 2, news = "written";
    else if (chosen !== told) news = `chosen ${+(told = chosen)}`;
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

  addEventListener("input", (e) => e.isTrusted && !writes && (writes = 1, tell()), true);

  let soon;
  document.addEventListener("selectionchange", () => {
    soon ??= setTimeout(() => {
      soon = undefined;
      chosen = !getSelection().isCollapsed;
      tell();
    }, 150);
  });

  // ---------------------------------------------------------------- the place one reads at

  // A letter in a text, and how far down in the window its line is seen, since a page is longer or shorter when its width is another. What is
  // told of it is numbers and no words.
  const [caret, under, walker, root, on, high, tall, roll] = [of(Document, "caretPositionFromPoint"), of(Document, "elementFromPoint"), of(Document, "createTreeWalker"), of(Document, "scrollingElement"), of(Node, "isConnected"), of(Element, "scrollHeight"), of(Element, "clientHeight"), of(Element, "scrollBy")];
  const ROWS = [6, 18, 32, 48, 66, 86, 110, 140, 180, 230, 290, 370, 470], COLUMNS = [0.5, 0.3, 0.7, 0.12, 0.88];
  const line = new Range();
  function lies(node, letter) {
    letter = Math.min(letter, data(node).length - 1);
    line.setStart(node, Math.max(0, letter));
    line.setEnd(node, letter + 1);
    return line.getBoundingClientRect();
  }
  /** What the text rolls in, or nothing if it stays in its place, as a menu along the top does. */
  function rolls(node) {
    for (let e = parent(node); e; e = parent(e)) {
      if (e === root(document)) break;
      const look = getComputedStyle(e);
      if (/auto|scroll/.test(look.overflowY) && high(e) > tall(e) + 1 && !(matches(e, "body") && high(root(document)) > innerHeight + 1)) return e;
      if (/fixed|sticky/.test(look.position)) return;
    }
    return root(document);
  }
  function atTop() {
    for (const y of ROWS)
      for (const x of COLUMNS) {
        const { offsetNode: node, offset: letter } = (y < innerHeight && caret(document, innerWidth * x, y)) || {};
        if (!node || type(node) !== 3 || !data(node).trim()) continue;
        const { top, bottom, height } = lies(node, letter);
        if (height && top <= y + 12 && bottom > 0 && bottom >= y - 12 && rolls(node)) return { node, letter, top, y: scrollY };
      }
    // Pictures and films: then the first text after them, also if it is further down than one sees.
    const all = walker(document, document, NodeFilter.SHOW_TEXT);
    all.currentNode = under(document, innerWidth / 2, Math.min(60, innerHeight / 2)) ?? document;
    for (let i = 0, node; i < 300 && (node = all.nextNode()); i++) {
      if (!data(node).trim()) continue;
      const { top, height } = lies(node, 0);
      if (height && rolls(node)) return { node, letter: 0, top, y: scrollY };
    }
    return { y: scrollY };
  }
  const length = (text) => Math.min(text.length, 4095);
  function sign(text) {
    let n = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) n = Math.imul(n ^ text.charCodeAt(i), 0x01000193);
    return (n >>> 0) * 4096 + length(text);
  }
  /** The text with that sign, of those that are alike the one with that number. */
  function text(code, number) {
    const all = walker(document, document, NodeFilter.SHOW_TEXT);
    for (let node; (node = all.nextNode()); ) if (code % 4096 === length(data(node)) && sign(data(node)) === code && !number--) return node;
  }
  function place() {
    const { node, letter, top, y } = at ?? {};
    const own = node && on(node) && rolls(node);
    if (!own || (own === root(document) && scrollY < 2)) return [0, 0, 0, 0, scrollY];
    let number = 0;
    const all = walker(document, document, NodeFilter.SHOW_TEXT), words = data(node);
    for (let one; (one = all.nextNode()) && one !== node; ) number += data(one) === words;
    return [sign(words), number, letter, top, y];
  }

  /** `goal`: a place to be at, until the page has rested there or somebody does something in it. */
  let at, goal, until = 0, begun = 0, keeps, tells;
  function go() {
    if (!goal.node || !on(goal.node)) goal.node = goal.code && text(goal.code, goal.number);
    const { height, top } = goal.node ? lies(goal.node, goal.letter) : {};
    if (height) {
      if (Math.abs(top - goal.top) > 1) roll(rolls(goal.node) ?? root(document), { top: top - goal.top, behavior: "instant" });
      arrived();
    } else if (document.readyState === "complete" && !goal.near) {
      goal.near = true; // the text is not there
      scrollTo({ top: goal.y, behavior: "instant" });
      arrived();
    }
  }
  /** Told once: until then the page is better shown as it was last seen. */
  function arrived() {
    if (goal.told) return;
    goal.told = true;
    found = 1;
    tell();
  }
  function rests() {
    clearInterval(keeps);
    keeps = goal = undefined;
  }
  /** Pictures and the site's own scripts move things for a while after it has come. */
  function hold(to, ms) {
    if (!goal) begun = performance.now(), to.near = false;
    at = goal = to;
    until = performance.now() + ms;
    go();
    keeps ??= setInterval(() => {
      const now = performance.now();
      if (document.readyState !== "complete") until = now + 1500;
      go();
      if (now > until || now - begun > 20_000) rests();
    }, 200);
  }
  addEventListener("resize", () => (goal ?? at) && hold(Object.assign(goal ?? at, { told: true }), 1000));
  document.addEventListener("scroll", () => {
    if (goal) return;
    at = atTop();
    clearTimeout(tells);
    tells = setTimeout(() => (moved = true, tell()), 250);
  }, { capture: true, passive: true });
  for (const what of ["wheel", "touchmove", "keydown", "pointerdown"]) addEventListener(what, (e) => goal && e.isTrusted && !(what === "wheel" && e.ctrlKey) && rests(), { capture: true, passive: true });
  globalThis.minnaPlace = ([code, number, letter, top, y]) => hold({ code, number, letter, top, y }, 1500);

  // ---------------------------------------------------------------- the words of the page, when the person asks for them

  const SKIPPED = "script, style, template, noscript, iframe, object, embed, svg, math, canvas, video, audio, button, input, select, textarea, nav, aside, footer, dialog, .mw-editsection, .listing-metadata, [aria-hidden=true], [role=navigation]";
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
      // A hand that begins or ends in the middle of a word meant all of it.
      const range = some.getRangeAt(0).cloneRange(), letter = /[\p{L}\p{N}]/u;
      let { startContainer: first, startOffset: from, endContainer: last, endOffset: to } = range;
      const [was, had] = [from, to];
      if (type(first) === 3 && letter.test(data(first)[from] ?? "")) while (from && letter.test(data(first)[from - 1])) from--;
      if (type(last) === 3 && to && letter.test(data(last)[to - 1])) while (letter.test(data(last)[to] ?? "")) to++;
      range.setStart(first, from);
      range.setEnd(last, to);
      const plain = (from < was ? data(first).slice(from, was) : "") + some.toString() + (to > had ? data(last).slice(had, to) : "");
      return { ...it, ...copy(range.commonAncestorContainer, range), plain: plain.slice(0, 200_000) };
    }
    try {
      const root = about();
      return root ? { ...it, ...copy(root), plain: words(root).slice(0, 200_000) } : it;
    } catch {
      return it; // so deep that nobody could follow it
    }
  };
})();
