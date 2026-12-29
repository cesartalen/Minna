// A PDF, page by page, with notes in its margin. What stands there is an ordinary note: see margin.js.
// The PDF itself is drawn by pdf.js (Apache 2.0), which lies in this folder and is read first when a file is opened: see LICENSES.txt.
import { begin, chosen, decode, encode, fold, folded, moved, place, put, read, seek, tidy, write as written } from "./margin.js";

const make = (tag, name, text = "", more = {}) => Object.assign(document.createElement(tag), { className: name, textContent: text }, more);
const STEPS = [0.25, 0.33, 0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 3, 4, 6];
const DOT = 96 / 72; // a PDF counts in 72 to the inch
const MOST = 16e6; // dots in one picture of a page

/** A worker of its own is not allowed here, so pdf.js finds the one that lies here, and works between the frames. */
async function pdfjs() {
  globalThis.pdfjsWorker = await import("./pdf.worker.js");
  return import("./pdf.js");
}

/** The files that are being read or drawn just now, by their marks. One that is still here at the next start is one that Minna never came
 *  to the end of. Kept by the browser itself, since `minna.remember` would wait for the very thing that hangs. */
const BUSY = "pdf/busy";
const halted = new Set(Object.values(JSON.parse(localStorage[BUSY] ?? "{}")));
const busy = {};
function occupy(who, mark) {
  if (mark) busy[who] = mark;
  else delete busy[who];
  // Those that were never opened again are still asked about.
  const all = { ...[...halted].slice(-50), ...busy };
  if (Object.keys(all).length) localStorage[BUSY] = JSON.stringify(all);
  else localStorage.removeItem(BUSY);
}
let sheets = 0;

/** Draws when nobody presses anything in `box`: what is drawn anew under a press is not pressed. `stop` ends it. */
function calmly(box, draw) {
  let press, asked = false;
  const down = () => (press = {});
  // After the click. On a busy computer the next press may have begun by then, and it is that one which draws.
  const up = () => { const mine = press; if (mine) setTimeout(() => { if (press !== mine) return; press = undefined; if (asked) run(); }); };
  const run = () => { asked = !!press; if (!press) draw(); };
  box.addEventListener("pointerdown", down, true);
  for (const what of ["pointerup", "pointercancel"]) addEventListener(what, up);
  return Object.assign(run, { pressed: () => !!press, stop() { press = {}; for (const what of ["pointerup", "pointercancel"]) removeEventListener(what, up); } });
}

/** Marked words on the pages, of all sheets together, since a name for them belongs to the whole window. */
const marks = {};
for (const [i, name] of ["quote", "found", "now"].entries()) CSS.highlights?.set(`pdf-${name}`, (marks[name] = Object.assign(new Highlight(), { priority: i })));

function mount(el, props, minna, open) {
  const { file } = props;
  const title = file.split("/").pop().replace(/\.pdf$/i, "");
  // With a folder in it a link means that file and no other of the same name.
  const isIt = (link) => link === file || (!link.includes("/") && minna.files.get(link)?.id === file);
  const me = `sheet ${++sheets}`;
  let over = false; // the window closes, and what is drawn then is not waited for
  let since = 0;
  const holds = (key) => {
    // What has gone on for seconds when the window closes is what the person closes it for.
    if (over && since && Date.now() - since > 3000) return;
    since = key ? Date.now() : 0;
    occupy(me, over ? undefined : key);
  };

  const box = el.appendChild(make("div", "pdf"));
  const bar = box.appendChild(make("div", "pdf-bar", "", { role: "toolbar", ariaLabel: title }));
  const tool = (text, label, run) => make("button", "tool", text, { ariaLabel: label, title: label, onclick: run });
  const number = make("input", "pdf-number", "", { inputMode: "numeric", ariaLabel: "Page", value: "1" });
  const of = make("span", "pdf-of");
  const percent = tool("", "As wide as the sheet (0)", () => zoomTo("fit"));
  const word = make("input", "pdf-word", "", { type: "search", placeholder: "Search", ariaLabel: "Search in the PDF" });
  const count = make("span", "pdf-count", "", { role: "status" });
  const [before, after] = [tool("‹", "The one before (Shift Enter)", () => step(-1)), tool("›", "The next one (Enter)", () => step(1))];
  bar.append(number, of, tool("−", "Smaller (-)", () => nearer(-1)), percent, tool("+", "Larger (+)", () => nearer(1)), tool("Note", "A note in the margin (M)", () => jot()), word, count, before, after);
  before.hidden = after.hidden = true;
  const view = box.appendChild(make("div", "pdf-pages", "", { tabIndex: 0, role: "document", ariaLabel: title }));
  const bad = box.appendChild(make("form", "pdf-bad", "", { role: "alert", hidden: true }));
  const lost = box.insertBefore(make("div", "pdf-lost", "", { hidden: true, role: "status" }), view);
  const pill = box.appendChild(make("div", "pdf-pill", "", { hidden: true, role: "group", ariaLabel: "The chosen words" }));

  const kept = minna.state.remembered["pdf/at"]?.[file];
  let gone = false, late = false, doc, lib, task, mark, pages = [], scale = 1, zoom = kept?.zoom ?? "fit";
  let notes = [], writing; // the note that somebody writes: { page, was, field, done }
  const near = new Set(); // pages in sight, or almost

  // ------------------------------------------------------------------ the file

  const trouble = (text) => ((bad.hidden = false), bad.replaceChildren(make("p", "", text)));
  /** While somebody writes in the margin the pages stay. */
  const stays = () => !!writing && ((late = true), (mark = undefined), true);
  async function load() {
    if (stays()) return;
    const now = await minna.files.read(file);
    if (gone || now.mark === mark) return;
    const key = `${file} ${now.mark}`;
    if (halted.has(key)) {
      if (pages.length) return;
      mark = now.mark;
      trouble("Minna came to a halt over this PDF the last time, so it may be too heavy for her.");
      bad.append(make("button", "btn", "Open it all the same"));
      bad.onsubmit = (e) => (e.preventDefault(), halted.delete(key), (bad.hidden = true), (mark = undefined), void load().catch(failed));
      return;
    }
    mark = now.mark;
    lib ??= await pdfjs();
    if (gone) return;
    holds(key);
    const mine = lib.getDocument({
      data: now.bytes, verbosity: 0, useWasm: false, wasmUrl: minna.url(""), disableWorkerRendering: true, isOffscreenCanvasSupported: false,
    });
    mine.onPassword = (answer, why) => {
      if (gone) return;
      holds();
      const wrong = why === lib.PasswordResponses.INCORRECT_PASSWORD, had = box.contains(document.activeElement);
      const field = make("input", "", "", { type: "password", ariaLabel: "Password", autocomplete: "off", value: (!wrong && bad.querySelector("input")?.value) || "" });
      trouble(wrong ? "That was not the password. Try again." : "This PDF has a password.");
      bad.append(field, make("button", "btn", "Open"));
      bad.onsubmit = (e) => (e.preventDefault(), (bad.hidden = true), holds(key), answer(field.value));
      if (had || props.opened) field.focus();
    };
    const next = await mine.promise.catch((e) => (void mine.destroy(), Promise.reject(e))).finally(() => holds());
    const first = await next.getPage(1);
    if (gone || now.mark !== mark || stays()) return void mine.destroy();
    const focus = view.contains(document.activeElement);
    const at = pages.length ? where() : kept;
    void end();
    [doc, task] = [next, mine];
    bad.hidden = true;
    const { width: w, height: h } = first.getViewport({ scale: DOT });
    pages = Array.from({ length: doc.numPages }, (_, i) => {
      const row = make("section", "pdf-page", "", { ariaLabel: `Page ${i + 1}` });
      const paper = row.appendChild(make("div", "pdf-paper")), margin = row.appendChild(make("div", "pdf-margin"));
      row.dataset.page = i + 1;
      return { n: i + 1, row, paper, margin, w, h, ranges: [] };
    });
    view.replaceChildren(...pages.map((p) => p.row));
    if (focus) view.focus({ preventScroll: true });
    of.textContent = `of ${pages.length}`;
    for (const p of pages) sight.observe(p.row);
    size();
    const to = props.at && place(props.at.place);
    if (to?.page) goTo(to);
    else if (at) goTo({ page: at.page, at: [0, at.y] }, 0);
    if (word.value) look();
  }
  function failed(e) {
    if (gone || e?.name === "RenderingCancelledException") return;
    console.error(e);
    if (!pages.length) trouble(e?.name === "InvalidPDFException" ? "This file is not a PDF that can be read. It is as it was." : `This PDF could not be shown: ${e?.message ?? e}`);
  }
  function end() {
    for (const p of pages) clear(p);
    sight.disconnect();
    near.clear();
    return task?.destroy();
  }

  // ------------------------------------------------------------------ the pages

  /** Whether the margin is beside the page, and not below it. In a sheet that is not so wide only when something stands there. */
  const wide = () => view.clientWidth >= (notes.length || writing ? 520 : 900);
  const fresh = () => view.classList.contains("wide") !== wide() && size();
  /** The page at the top, and how far down in it, in hundredths. */
  function where() {
    const top = view.scrollTop;
    let [low, high] = [0, pages.length - 1];
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (pages[mid].row.offsetTop <= top + 1) low = mid;
      else high = mid - 1;
    }
    const p = pages[low];
    return p && { page: p.n, y: Math.max(0, ((top - p.row.offsetTop) / (p.h * scale)) * 100) };
  }
  /** `room`: how much is seen above it. */
  function goTo({ page, at }, room = 40) {
    if (!view.clientWidth || !page) return void (page && (aim = [{ page, at }, room])); // when it is seen
    const p = pages[Math.max(1, Math.min(page, pages.length)) - 1];
    if (p) view.scrollTop = p.row.offsetTop + (at ? (at[1] / 100) * p.h * scale - room : 0);
  }
  let settle, aim;
  function size() {
    if (!pages.length || !view.clientWidth) return;
    const at = where();
    const beside = Math.min(220, Math.round(view.clientWidth * 0.3)), room = view.clientWidth - 24 - (wide() ? beside + 36 : 0);
    view.style.setProperty("--margin", `${beside}px`);
    scale = zoom === "fit" ? Math.max(0.1, room / pages[0].w) : zoom;
    view.classList.toggle("wide", wide());
    percent.textContent = `${Math.round(scale * 100)} %`;
    for (const p of pages) shape(p);
    const to = aim ?? [{ page: at.page, at: [0, at.y] }, 0];
    aim = undefined;
    goTo(...to);
    for (const p of near) stand(p);
    // What is drawn is stretched until it stays at one size.
    clearTimeout(settle);
    settle = setTimeout(work, 120);
  }
  function shape(p) {
    p.paper.style.width = `${Math.floor(p.w * scale)}px`;
    p.paper.style.height = `${Math.floor(p.h * scale)}px`;
    p.paper.style.setProperty("--total-scale-factor", scale * DOT);
  }
  const zoomTo = (to) => ((zoom = to), size(), keep());
  const nearer = (by) => zoomTo((by > 0 ? STEPS.find((s) => s > scale * 1.01) : STEPS.findLast((s) => s < scale * 0.99)) ?? scale);

  const sight = new IntersectionObserver((all) => {
    for (const { target, isIntersecting } of all) {
      const p = pages[target.dataset.page - 1];
      if (p?.row !== target) continue;
      if (isIntersecting) near.add(p), margin(p);
      else if (near.delete(p)) clear(p);
    }
    void work();
  }, { root: view, rootMargin: "60% 0px" });

  function clear(p) {
    p.task?.cancel();
    unmark(p);
    p.drawn = p.task = p.layer = p.parts = undefined;
    // The browser gives the memory back at once, and not when it has time.
    for (const canvas of p.paper.querySelectorAll("canvas")) canvas.width = canvas.height = 0;
    p.paper.replaceChildren();
    if (writing?.page !== p.n) p.margin.replaceChildren();
    p.page?.cleanup();
  }
  let drawing = false;
  /** One page at a time, the one in the middle first. */
  async function work() {
    if (drawing) return;
    drawing = true;
    try {
      for (;;) {
        const dots = devicePixelRatio * (box.currentCSSZoom ?? 1), middle = view.scrollTop + view.clientHeight / 2;
        const far = (p) => Math.abs(p.row.offsetTop + p.row.offsetHeight / 2 - middle);
        const next = [...near].filter((p) => p.drawn !== `${scale} ${dots}` && !p.broken).sort((a, b) => far(a) - far(b))[0];
        if (!next || gone) return;
        holds(`${file} ${mark}`);
        await draw(next, `${scale} ${dots}`, dots).finally(() => holds()).catch((e) => {
          if (e?.name !== "RenderingCancelledException" && near.has(next)) (next.broken = true), next.paper.replaceChildren(make("p", "pdf-broken", "This page could not be drawn.")), failed(e);
        });
        await new Promise((go) => setTimeout(go));
      }
    } finally {
      drawing = false;
    }
  }
  async function draw(p, key, dots) {
    const from = doc;
    p.page = await doc.getPage(p.n);
    const fits = () => !gone && doc === from && near.has(p);
    if (!fits()) return;
    const own = p.page.getViewport({ scale: DOT });
    if (own.width !== p.w || own.height !== p.h) {
      const at = where();
      [p.w, p.h] = [own.width, own.height];
      shape(p);
      if (at.page > p.n) goTo({ page: at.page, at: [0, at.y] }, 0);
    }
    const now = scale, sharp = Math.min(dots, Math.sqrt(MOST / (p.w * p.h * now * now)));
    const canvas = make("canvas", "", "", { width: Math.max(1, Math.floor(p.w * now * sharp)), height: Math.max(1, Math.floor(p.h * now * sharp)), ariaHidden: "true" });
    p.task = p.page.render({ canvas, viewport: p.page.getViewport({ scale: DOT * now * sharp }) });
    await p.task.promise;
    if (!fits()) return void (canvas.width = 0);
    const old = p.paper.querySelector("canvas");
    if (old) old.replaceWith(canvas), (old.width = 0);
    else p.paper.prepend(canvas);
    p.drawn = key;
    if (p.layer) return;
    // The words, over the picture, to be chosen, found and read aloud. They grow with the page by themselves.
    const layer = make("div", "pdf-text"), words = await p.page.getTextContent();
    if (!fits()) return;
    const text = new lib.TextLayer({ textContentSource: words, container: layer, viewport: own });
    await text.render();
    if (!fits()) return;
    p.paper.append((p.layer = layer));
    const items = words.items.filter((it) => it.str !== undefined);
    p.parts = text.textDivs.map((div, i) => ({ str: div.textContent, hasEOL: items[i].hasEOL, node: div.firstChild }));
    p.folded = fold(p.parts);
    paint(p);
  }

  // ------------------------------------------------------------------ marked words

  const unmark = (p) => { for (const [name, range] of p.ranges) marks[name].delete(range); p.ranges = []; };
  function rangeOf(p, i, length) {
    const [a, b] = [p.folded.where[i], p.folded.where[i + length - 1]], range = new Range();
    range.setStart(p.parts[a[0]].node, a[1]);
    range.setEnd(p.parts[b[0]].node, Math.min(b[1] + 1, p.parts[b[0]].str.length));
    return range;
  }
  function paint(p) {
    if (!p.parts) return;
    unmark(p);
    const add = (name, range) => (p.ranges.push([name, range]), marks[name].add(range), range);
    for (const note of notes) {
      if (note.page !== p.n || !note.quote) continue;
      const words = folded(note.quote), all = seek(p.folded.text, words);
      if (!all.length) continue;
      // Of several the one that is nearest to where it was.
      const away = (range) => { const [x, y] = spot(p, range); return Math.hypot(x - note.at[0], y - note.at[1]); };
      const some = all.slice(0, 200).map((i) => rangeOf(p, i, words.length));
      note.range = add("quote", note.at && some.length > 1 ? some.map((r) => [away(r), r]).sort((a, b) => a[0] - b[0])[0][1] : some[0]);
    }
    if (found.words) seek(p.folded.text, found.words).forEach((i, k) => {
      const now = found.at?.page === p.n && found.at.k === k, range = add(now ? "now" : "found", rangeOf(p, i, found.words.length));
      if (!now || !found.go) return;
      found.go = false;
      const r = range.getBoundingClientRect(), v = view.getBoundingClientRect();
      if (r.top < v.top + 20 || r.bottom > v.bottom - 20) view.scrollTop += r.top - v.top - v.height / 3;
      if (r.left < v.left || r.right > v.right) view.scrollLeft += r.left - v.left - 40;
    });
    stand(p);
  }
  /** Where a range begins on its page, in hundredths. */
  function spot(p, range) {
    const r = range.getClientRects()[0] ?? range.getBoundingClientRect(), paper = p.paper.getBoundingClientRect();
    const part = (n) => Math.max(0, Math.min(100, n * 100));
    return [part((r.left - paper.left) / paper.width), part((r.top - paper.top) / paper.height)];
  }

  // ------------------------------------------------------------------ search

  let found = { words: "", all: [], seen: new Map() }, waits;
  async function look() {
    const words = folded(word.value), mine = (found = { words, all: [], seen: found.seen });
    const tell = (read) => {
      const { all, at } = mine, i = all.indexOf(at);
      count.textContent = !words ? "" : read < pages.length ? `${all.length} so far, ${Math.floor((read / pages.length) * 100)} %` : all.length ? `${i + 1} of ${all.length}` : "Not found";
      before.hidden = after.hidden = !all.length;
    };
    mine.tell = () => tell(mine.read);
    mine.read = 0;
    for (const p of near) paint(p);
    tell(0);
    if (!words) return;
    const from = where()?.page ?? 1;
    for (const { n } of pages) {
      if (!found.seen.has(n)) {
        occupy(`${me} search`, over ? undefined : `${file} ${mark}`);
        const page = await doc.getPage(n), { items } = await page.getTextContent().finally(() => occupy(`${me} search`));
        if (gone || found !== mine) return;
        mine.seen.set(n, fold(items.filter((it) => it.str !== undefined)).text);
        await new Promise((go) => setTimeout(go));
      }
      if (gone || found !== mine) return;
      seek(mine.seen.get(n), words).forEach((_, k) => mine.all.push({ page: n, k }));
      mine.read = n;
      if (!mine.at && mine.all.at(-1)?.page >= from) show(mine.all.find((it) => it.page >= from));
      if (n % 10 === 0) tell(n);
    }
    if (!mine.at && mine.all.length) show(mine.all[0]);
    tell(pages.length);
  }
  function show(it) {
    const old = found.at;
    Object.assign(found, { at: it, go: true });
    if (!near.has(pages[it.page - 1]) || !pages[it.page - 1].parts) goTo({ page: it.page });
    for (const n of new Set([old?.page, it.page])) if (n) paint(pages[n - 1]);
    found.tell();
  }
  function step(by) {
    const { all, at } = found;
    if (all.length) show(all[(all.indexOf(at) + by + all.length) % all.length]);
  }
  let typed;
  word.oninput = () => (clearTimeout(typed), (typed = setTimeout(look, 200)));
  word.onkeydown = (e) => {
    if (e.key === "Escape" && word.value) return void (e.preventDefault(), e.stopPropagation(), (word.value = ""), look(), view.focus({ preventScroll: true }));
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (folded(word.value) !== found.words) return void (clearTimeout(typed), look());
    step(e.shiftKey ? -1 : 1);
  };

  // ------------------------------------------------------------------ the margin

  const note = () => minna.notes.all.find((n) => { const m = linkOf(n); return m && isIt(m); });
  const linkOf = (n) => { const m = /^(?:\[\[)?([^\]|#]+)/.exec([n.meta.pdf ?? ""].flat()[0]); return m && decode(m[1].trim()); };
  /** Another name outside Minna, or another folder: what was written about it may be waiting for a file that is not there. */
  function orphan() {
    if (!minna.files.get(file) || note()) return;
    const last = (path) => path.split("/").pop().toLowerCase(), folder = (path) => path.slice(0, path.lastIndexOf("/") + 1);
    const not = minna.state.remembered["pdf/not"] ?? [];
    return minna.notes.all.find((n) => {
      const link = linkOf(n);
      return link && !minna.files.all.some((f) => f.id === link || (!link.includes("/") && last(f.id) === last(link))) && (last(link) === last(file) || folder(link.includes("/") ? link : n.id) === folder(file)) && !not.includes(`${n.id} ${file}`);
    });
  }
  function ask() {
    const it = orphan();
    if (lost.dataset.note === (it?.id ?? "")) return;
    lost.dataset.note = it?.id ?? "";
    lost.hidden = !it;
    if (!it) return;
    const old = linkOf(it);
    lost.replaceChildren(make("span", "", `“${it.title}” is about ${old.split("/").pop()}, which is not there any more. Is it this file?`),
      make("button", "link", "Yes, show the notes here", { onclick: () => void minna.notes.change(it.id, (text) => moved(text, old, file), "Notes on a PDF with another name").catch((e) => minna.say(e.message)) }),
      make("button", "link", "No", { onclick: () => (minna.remember("pdf/not", [...(minna.state.remembered["pdf/not"] ?? []), `${it.id} ${file}`].slice(-200)), view.focus({ preventScroll: true })) }));
  }
  /** Writes one of them: `was` as `next`. A note is made for the first. Two at once make one. */
  function save(was, next, say) {
    const mine = (saving.get(file) ?? Promise.resolve()).then(async () => {
      const id = made.get(file) && minna.notes.get(made.get(file)) ? made.get(file) : note()?.id;
      if (id) {
        let theirs = false;
        await minna.notes.change(id, (text) => {
          const all = read(text, isIt);
          theirs = !!was && !all.some((n) => n.raw === was.raw) && all.some((n) => n.page === was.page && n.quote === was.quote && `${n.at}` === `${was.at}`);
          return put(text, was, next, file, isIt);
        }, say);
        if (theirs) hear(true), minna.say(next ? "Somebody else changed that note too, so both are kept." : "Somebody else has changed that note, so it stays.");
        return;
      }
      if (!next) return;
      const folder = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
      const saved = await minna.notes.create(put(begin(file, title), null, next, file, isIt), folder);
      made.set(file, saved.id);
      minna.say(`The margin is kept in a note of its own, “Notes on ${title}”.`, { title: "Open it", run: () => minna.run("open", saved.id) });
    });
    saving.set(file, mine.catch(() => {}));
    return mine;
  }
  const { saving, made } = open;

  function margin(p) {
    if (writing?.page === p.n) return;
    const all = notes.filter((n) => n.page === p.n);
    p.margin.replaceChildren(...all.map((n) => {
      const card = make("button", "pdf-note", n.text || n.quote, { title: "Change", onclick: () => write(p, n, card) });
      if (!n.text) card.classList.add("only");
      return Object.assign(card, { note: n });
    }));
    stand(p);
  }
  /** Each beside its place, and below the one before. */
  function stand(p) {
    const cards = [...p.margin.children];
    const y = (n) => (n.range?.startContainer.isConnected ? spot(p, n.range)[1] : (n.at?.[1] ?? 0));
    let below = 0;
    if (wide()) for (const [at, card] of cards.map((c) => [(y(c.note) / 100) * p.h * scale, c]).sort((a, b) => a[0] - b[0])) {
      card.style.top = `${Math.max(at, below)}px`;
      below = Math.max(at, below) + card.offsetHeight + 6;
    }
    p.row.style.minHeight = below ? `${below}px` : "";
  }
  /** A field in the press itself, so that a phone opens its keys. `card` makes way for it. */
  function write(p, n, card) {
    done();
    const field = make("textarea", "", "", { value: n.text, ariaLabel: `Note on page ${p.n}`, placeholder: "Your note", rows: 3 });
    const form = Object.assign(make("div", "pdf-note open"), { note: n });
    const button = (text, run) => {
      const it = make("button", "link", text, { onclick: run });
      it.onpointerdown = (e) => e.preventDefault(); // the field keeps the focus, and does not end before the press
      return it;
    };
    form.append(field, button("Done", () => done(true)), n.raw ? button("Remove", () => end(null)) : "");
    const end = (next, stay) => {
      if (writing?.field !== field) return;
      writing = undefined;
      const same = next && next.text === n.text && n.raw;
      if (next) next.raw = same ? n.raw : written(next, file, n.raw); // or a second change of it would be taken for a new one
      if (!same && (next ? next.text || next.quote : n.raw)) {
        const at = notes.indexOf(n);
        notes = next ? (at < 0 ? [...notes, next] : notes.with(at, next)) : notes.toSpliced(at, 1); // seen at once
        void save(n.raw ? n : null, next, !next ? "Removing a note in the margin" : n.raw ? "Changing a note in the margin" : "A note in the margin").catch((e) => {
          hear(true);
          if (!next?.text) throw e;
          minna.say(`Your note could not be saved: ${e.message}`, { title: "Try again", run: () => void save(n.raw ? n : null, next, "A note in the margin") });
        });
      }
      if (gone) return;
      if (late) (late = false), void load().catch(failed);
      form.remove();
      fresh();
      margin(p);
      paint(p);
      if (stay) view.focus({ preventScroll: true });
    };
    writing = { page: p.n, field, done: (stay) => end({ page: n.page, at: n.at?.map(Math.round), quote: n.quote, text: tidy(field.value) }, stay) };
    field.onblur = () => calm.after(() => !form.contains(document.activeElement) && document.hasFocus() && writing?.field === field && done());
    field.oninput = () => stand(p);
    field.onkeydown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        // The words are kept, as everywhere, and can be undone. Without any there is no new note.
        if (!n.raw && !field.value.trim()) n.quote = "";
        done(true);
      } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) e.preventDefault(), done(true);
    };
    fresh();
    if (card?.isConnected) card.replaceWith(form);
    else if (wide()) p.margin.append(form);
    else {
      // Below its words, which would be out of sight at the foot of the page.
      form.classList.add("over");
      form.style.top = `${p.paper.offsetTop + (n.at[1] / 100) * p.h * scale + 26}px`;
      p.row.append(form);
    }
    stand(p);
    field.focus({ preventScroll: true });
    form.scrollIntoView({ block: "nearest" });
  }
  const done = (stay) => writing?.done(stay);
  function hear(anyway) {
    const it = note(), text = it && minna.notes.text(it.id);
    if (it && text === undefined && !anyway) return; // it is being fetched
    const next = read(text ?? "", isIt);
    if (!anyway && JSON.stringify(next.map((n) => n.raw)) === JSON.stringify(notes.map((n) => n.raw))) return;
    notes = next;
    fresh();
    for (const p of near) margin(p), paint(p);
  }

  // ------------------------------------------------------------------ chosen words

  let words; // { page, at, quote }
  function choice() {
    const s = getSelection(), range = s.rangeCount && !s.isCollapsed && s.getRangeAt(0);
    const start = range && (range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement).closest(".pdf-text");
    const p = start && view.contains(start) && pages[start.closest(".pdf-page").dataset.page - 1];
    const quote = p && chosen(`${s}`);
    words = quote ? { page: p.n, at: spot(p, range), quote: quote.slice(0, 2000), text: "" } : undefined;
    pill.hidden = !words;
    if (!words) return;
    const hand = minna.writing, id = hand?.note, into = id && id !== note()?.id && minna.notes.get(id);
    const link = (n) => `[[${encode(file)}#page=${n.page}&at=${n.at.map(Math.round)}|${title.replace(/[[\]|]/g, " ")}, page ${n.page}]]`;
    const quoted = (n) => `> ${n.quote}\n\n${link(n)}`;
    const act = (text, run) => {
      const it = make("button", "tool", text, { onclick: () => { const now = words; if (now) run(now); getSelection().removeAllRanges(); } });
      it.onpointerdown = (e) => e.preventDefault(); // the words stay chosen
      return it;
    };
    pill.replaceChildren(
      act("Note in the margin", (n) => write(pages[n.page - 1], n)),
      act("To a new note", async (n) => {
        const first = n.quote.length > 60 ? `${n.quote.slice(0, 60).replace(/\s\S*$/, "")}…` : n.quote;
        const { id } = await minna.notes.create(`# ${first}\n\n${quoted(n)}\n`, file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "");
        minna.run("open", id);
      }),
      ...(into ? [act(`Into “${into.title.slice(0, 30)}”`, (n) => (hand.put(quoted(n)), minna.say(`Put into “${into.title}”.`)))] : []),
    );
    const all = [...range.getClientRects()], last = all.at(-1), b = box.getBoundingClientRect(), by = box.currentCSSZoom ?? 1;
    if (!last) return void (pill.hidden = true);
    const [w, h] = [pill.offsetWidth, pill.offsetHeight];
    pill.style.left = `${Math.max(4, Math.min((last.right - b.left) / by - w / 2, box.clientWidth - w - 4))}px`;
    pill.style.top = `${Math.max(4, Math.min((last.bottom - b.top) / by + 6, box.clientHeight - h - 4))}px`;
  }
  const choosing = () => { if (!held) choice(); };
  let held = false;
  const hold = () => ((held = true), (pill.hidden = true)), letGo = () => held && ((held = false), setTimeout(() => !gone && choice()));
  view.addEventListener("pointerdown", hold);
  addEventListener("pointerup", letGo);
  addEventListener("pointercancel", letGo);
  document.addEventListener("selectionchange", choosing);

  /** A note on no words, beside the middle of what is seen. */
  function jot() {
    if (words) return write(pages[words.page - 1], words), getSelection().removeAllRanges();
    const y = view.scrollTop + view.clientHeight / 3, p = pages.findLast((it) => it.row.offsetTop <= y) ?? pages[0];
    if (p) write(p, { page: p.n, at: [100, Math.max(0, Math.min(100, ((y - p.row.offsetTop) / (p.h * scale)) * 100))], quote: "", text: "" });
  }

  // ------------------------------------------------------------------ where one is

  let later, frame, here;
  const keep = () => {
    clearTimeout(later);
    later = setTimeout(kept_, 400);
  };
  function kept_() {
    clearTimeout(later);
    const at = here; // and not measured now, since it may be on its way out
    if (!at) return;
    const { [file]: _, ...others } = minna.state.remembered["pdf/at"] ?? {};
    minna.remember("pdf/at", { ...Object.fromEntries(Object.entries(others).slice(-99)), [file]: { page: at.page, y: Math.round(at.y), zoom } });
  }
  view.onscroll = () => {
    pill.hidden = true;
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      const y = view.scrollTop + view.clientHeight / 3, at = pages.length && (pages.findLast((p) => p.row.offsetTop <= y) ?? pages[0]).n;
      if (at && document.activeElement !== number) number.value = at;
      if (at && view.clientWidth) here = where();
      keep();
    });
  };
  number.onchange = () => goTo({ page: Math.trunc(+number.value) || 1 });
  number.onfocus = () => number.select();
  number.onblur = () => view.onscroll();
  box.onkeydown = (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.target.matches("input, textarea")) return;
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    const run = by ? () => goTo({ page: where().page + by }) : { "+": () => nearer(1), "=": () => nearer(1), "-": () => nearer(-1), 0: () => zoomTo("fit"), m: jot, s: () => word.focus() }[e.key];
    if (!run || !pages.length || bar.contains(e.target) && by) return;
    e.preventDefault();
    run();
  };
  view.addEventListener("wheel", (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    zoomTo(Math.max(0.1, Math.min(6, scale * Math.exp(-e.deltaY / 400))));
  }, { passive: false });

  // ------------------------------------------------------------------ together

  const calm = Object.assign(calmly(box, () => hear()), {
    /** After what is being pressed, since a field that goes away moves what is below it. */
    after: (run) => setTimeout(() => (!gone && calm.pressed() ? calm.after(run) : run()), 30),
  });
  const small = () => box.classList.toggle("small", box.clientWidth < 300 || box.clientHeight < 240);
  const sized = new ResizeObserver(() => (small(), size()));
  sized.observe(view);
  const stops = [
    calm.stop,
    minna.watch(() => minna.files.get(file)?.mark, (now) => now && now !== mark && load().catch(failed)),
    minna.watch(() => [minna.files.all, minna.notes.all, minna.state.remembered["pdf/not"]], ask),
    minna.watch(() => { const it = note(); return [it?.id, it && minna.notes.text(it.id)]; }, calm),
    minna.leaving(() => (done(), (over = true), holds(), saving.get(file))),
  ];
  if (props.opened) view.focus({ preventScroll: true });
  return {
    update(next) {
      const at = next.at !== props.at && next.at;
      props = next;
      if (at && pages.length) goTo(place(at.place));
    },
    stop() {
      done();
      if (!over) holds();
      gone = over = true;
      if (pages.length) kept_();
      stops.forEach((stop) => stop());
      for (const it of [later, settle, typed]) clearTimeout(it);
      cancelAnimationFrame(frame);
      sized.disconnect();
      removeEventListener("pointerup", letGo);
      removeEventListener("pointercancel", letGo);
      document.removeEventListener("selectionchange", choosing);
      void end();
      box.remove();
    },
  };
}

export function start(minna) {
  const open = { saving: new Map(), made: new Map() }; // by file, for all sheets with it
  minna.add("file", { id: ".pdf", title: "PDF", mount: (el, props) => mount(el, props, minna, open) });
  return () => {
    for (const name of Object.keys(marks)) CSS.highlights?.delete(`pdf-${name}`);
    delete globalThis.pdfjsWorker;
    delete globalThis.pdfjsLib;
  };
}
