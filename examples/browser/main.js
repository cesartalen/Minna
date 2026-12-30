// The web as sheets. An address on a page becomes the page itself, beside notes and pictures, and what is opened there gets a card of its own.
import { addressOf, brief, clean, link, short, SITES, words } from "./address.js";
import { LEAST, start as begin } from "./pages.js";

const KEYS = ["Ctrl l", "Ctrl f", "Ctrl r", "F5", "Alt ArrowLeft", "Alt ArrowRight", "Ctrl s", "Ctrl Shift s"];
const make = (tag, name, more = {}, ...kids) => {
  const el = Object.assign(document.createElement(tag), { className: name, ...more });
  el.append(...kids);
  return el;
};
const PATHS = {
  back: "M14.5 5.5 8 12l6.5 6.5", forward: "M9.5 5.5 16 12l-6.5 6.5", reload: "M19 12a7 7 0 1 1-2.2-5.1M19 4v4h-4", stop: "M7 7l10 10M17 7 7 17",
  note: "M6 4h12v16l-6-4-6 4z", chosen: "M4 7h9M4 11h6M4 15h5M13 12h7v7h-7zM16.5 14v3M15 15.5h3",
  beside: "M4 6h7v12H4zM15 9h5v6h-5zM11 12h4", here: "M5 6h14v12H5zM9 12h6M12.5 9.5 15 12l-2.5 2.5", out: "M13 5h6v6M19 5l-8 8M10 6H5v13h13v-5", globe: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16M4 12h16M12 4c5 5 5 11 0 16M12 4c-5 5-5 11 0 16",
};
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.append(document.createElementNS("http://www.w3.org/2000/svg", "path"));
  svg.firstChild.setAttribute("d", PATHS[name]);
  return svg;
}

export function start(minna) {
  minna.add("settings", { id: "browser", more: "Press Add and choose Browser, or paste an address on a free wall.", fields: [
    { id: "search", title: "Search with", more: "For what you write in the address field that is no address.", type: "choice", value: "duckduckgo", options: Object.entries(SITES).map(([id, [title]]) => [id, title]) },
    { id: "links", title: "Links on a free wall open", more: "Each page has a button to change it, and Ctrl does the other.", type: "choice", value: "beside", options: [["beside", "Beside, as a card of their own"], ["here", "In the same card"]] },
    { id: "alive", title: "Pages alive at once", more: "The others are pictures until you press them. More pages need more memory.", type: "number", value: 5, min: 1, max: 15 },
  ] });

  // ---------------------------------------------------------------- what is kept of a page: in its sheet, or aside if it is on none

  const sheets = (arrangement) => {
    const some = (n) => (!n ? [] : n.t === "leaf" ? n.tabs : n.kids.flatMap(some));
    return [arrangement.pages, ...(arrangement.spaces ?? []).map((s) => s.pages ?? [])].flat().flatMap((page) => some(page.root));
  };
  const sheet = (id, arrangement = minna.state.arrangement) => sheets(arrangement).find((s) => s.id === id);
  const aside = (id) => `browser/${id}`;
  const there = (id) => !!sheet(id) || !!minna.state.remembered[aside(id)];
  function read(s) {
    const data = sheet(s.id) ? s.data : minna.state.remembered[aside(s.id)] ?? s.data;
    return { ...data, address: clean(data?.address) };
  }
  /** Those that have something to save, and since when. */
  const unsaved = new Map();
  /** Soon, also when a page changes its title or address without end. */
  function save(p) {
    if (!unsaved.has(p)) unsaved.set(p, Date.now());
    clearTimeout(p.saves);
    p.saves = setTimeout(() => write(p), Math.min(700, unsaved.get(p) + 3000 - Date.now()));
  }
  function write(p) {
    clearTimeout(p.saves);
    unsaved.delete(p);
    const { address, title, links } = p.at, data = { address, ...(title && { title: title.slice(0, 200) }), ...(links && { links }), ...(p.places.has(address) && { place: p.places.get(address) }) };
    if (address.length > 2000) return; // as for links in notes: the one before is kept
    p.had.add(address);
    if (!sheet(p.id)) return p.card && minna.remember(aside(p.id), data);
    // Not a step to undo: nobody has moved anything.
    minna.change("", (draft) => { for (const s of sheets(draft)) if (s.id === p.id) s.data = data; });
  }
  minna.leaving(() => [...unsaved.keys()].forEach(write));

  // ---------------------------------------------------------------- pages that open others

  const wall = () => minna.state.arrangement.pages.find((p) => p.id === minna.state.page)?.layout === "free";
  /** Views that wait for the card that was just made for them. */
  const born = new Map();
  let count = 0;
  function opens(p, { url, view }) {
    const leaf = p.card?.place.closest("[data-leaf]")?.dataset.leaf;
    if (!leaf) return view.close();
    const mark = `${Date.now()}-${++count}`;
    born.set(mark, view);
    const what = JSON.stringify({ form: "web", from: p.id, data: { address: url, mark, ...(p.at.links && { links: p.at.links }) } });
    minna.run("put", { what, beside: leaf });
    setTimeout(() => born.get(mark)?.close(), 5000); // no card came
  }
  // ---------------------------------------------------------------- to notes

  /** The page as a note: its name, where it is, how it looks and what it says. One press, and one step to undo. */
  async function keepPage(p) {
    if (!/^http/.test(p.at.address)) return minna.say("There is no page to save yet.");
    if (p.saving) return;
    p.saving = true;
    const slow = setTimeout(() => minna.say("The page is being saved…"), 700);
    try {
      const front = p.view && p.place === "front";
      const read = (front && await p.view.read().catch(() => null)) || { text: "", whole: false };
      // Where it was when its words were read. It may have gone on by now, and then a picture would be of another page.
      const address = clean(read.url ?? "") || p.at.address, title = read.url ? read.title : p.at.title;
      let picture = (front && await p.view.picture().catch(() => "")) || p.picture;
      if (picture && clean(p.at.address) !== address) picture = "";
      // It lies at the top of the folder, since the note is moved from the inbox one day. The words are kept also when it cannot be written.
      const file = picture && await minna.core.savePicture("", Uint8Array.from(atob(picture.split(",")[1]), (c) => c.charCodeAt(0))).catch(() => "");
      const name = title || short(address);
      // The page begins with its name, as a rule, which stands above already.
      const [, first, rest] = /^#+ (.*)\n*([^]*)$/.exec(read.text) ?? [];
      const text = first && name.includes(first.replace(/\\(?=[^\w\s])/g, "")) ? rest : read.text;
      const { id } = await minna.notes.create([`# ${words(name)}`, link(short(address), address), file && `![Picture of the page](../${file})`, text].filter(Boolean).join("\n\n") + "\n");
      const lacks = [!text ? "its words" : !read.whole && "the last of its words", !file && "a picture"].filter(Boolean).join(" and ");
      minna.say(`The page is a note now, in your inbox${lacks && `, but without ${lacks}`}.`, { title: "Open", run: () => minna.run("open", id) });
    } catch (e) {
      minna.say(`The page could not be saved: ${e.message ?? e}`);
    } finally {
      clearTimeout(slow);
      p.saving = false;
    }
  }
  /** What is chosen in the page as a note beside it, with where it is from. Read when the person asks, and never because the page says so. */
  async function keepChosen(p) {
    const leaf = p.card?.place.closest("[data-leaf]")?.dataset.leaf;
    if (p.saving || !leaf) return;
    p.saving = true;
    try {
      const read = (p.view && await p.view.read("chosen").catch(() => null)) || {};
      if (!read.text) return minna.say(p.chosen ? "The words could not be read." : "Choose some words in the page first.");
      const address = clean(read.url) || p.at.address;
      let what;
      await minna.together("Putting words from a page beside it", async () => {
        const { id } = await minna.notes.create(`---\ntitle: "${(brief(read.text) || short(address)).replace(/["\\]/g, "'")}"\n---\n${read.text}\n\n${link(read.title || short(address), address)}\n`);
        what = JSON.stringify({ form: "note", note: id, from: p.id });
        minna.run("put", { what, beside: leaf, still: true });
      });
      minna.say("The words are a note now, beside the page.", { title: "Show", run: () => minna.run("put", what) });
    } catch (e) {
      minna.say(`The words could not be saved: ${e.message ?? e}`);
    } finally {
      p.saving = false;
    }
  }

  /** A window that closes itself, as after a login, leaves no card behind. */
  function gone(p) {
    const without = (n) => {
      if (n.t === "leaf") return n.tabs.some((s) => s.id === p.id) ? (n.tabs.length > 1 ? { ...n, on: 0, tabs: n.tabs.filter((s) => s.id !== p.id) } : null) : n;
      const kids = n.kids.map((kid, i) => [without(kid), n.size[i]]).filter(([kid]) => kid), all = kids.reduce((sum, [, size]) => sum + size, 0);
      return kids.length > 1 ? { ...n, kids: kids.map(([kid]) => kid), size: kids.map(([, size]) => size / all) } : kids[0]?.[0] ?? null;
    };
    minna.change("", (draft) => { for (const page of draft.pages) if (page.root) page.root = without(page.root); });
  }

  const pages = begin(minna, {
    there,
    keys: KEYS,
    told(p, what, more) {
      if (what === "address" || what === "title" || what === "place") save(p);
      else if (what === "new") opens(p, more);
      else if (what === "closed" && p.born) gone(p);
      else if (what === "download" && more.how === "done") minna.say(`${more.name} is among your downloads.`);
      else if (what === "download" && more.how === "broken") minna.say(`${more.name} broke off on its way, and is not among your downloads.`);
      else p.card?.hear(what, more);
    },
  });

  // The keys, also when the sheet around the page has the focus, or nothing has it and a page was used last. Else they are not for a page.
  addEventListener("keydown", (e) => {
    if (e.defaultPrevented || !e.ctrlKey || e.altKey || e.key.toLowerCase() !== "s") return;
    const on = document.activeElement, leaf = on?.closest("[data-leaf]");
    if (!leaf && on && on !== document.body && !on.matches(".stage")) return;
    const p = leaf ? pages.find((p) => leaf.contains(p.card.place)) : pages.last();
    if (!p) return;
    e.preventDefault();
    void (e.shiftKey ? keepChosen(p) : keepPage(p));
  }, { signal: minna.signal });

  // ---------------------------------------------------------------- a card

  minna.add("form", {
    id: "web",
    title: "Browser",
    more: "A web page from the internet",
    least: [420, 340],
    sizes: [["Picture", 0, 0], ["Page", 300, 240]],
    afar: (s) => pages.small(s.id),
    mount(el, props) {
      let { sheet: s } = props;
      const p = pages.page(s.id, read(s));
      const waiting = born.get(p.at.mark);
      if (waiting) {
        born.delete(p.at.mark);
        p.born = true;
      }
      delete p.at.mark;
      (p.had ??= new Set()).add(p.at.address);
      p.way = () => (wall() ? p.at.links ?? minna.settings.get("links") : "here");

      const button = (name, title, onclick) => make("button", `tool sq browser-${name}`, { type: "button", title, ariaLabel: title, onclick }, icon(name));
      const back = button("back", "Back (Alt and left arrow)", () => p.view?.back());
      const forward = button("forward", "Forward (Alt and right arrow)", () => p.view?.forward());
      const again = button("reload", "Load again (F5)", () => (p.on ? p.view?.stop() : p.view ? p.view.reload() : pages.touch(p)));
      const mark = make("span", "browser-icon");
      const field = make("input", "", { type: "text", spellcheck: false, autocomplete: "off", ariaLabel: "Address, or what to search for", placeholder: "Search, or write an address" });
      const found = make("span", "browser-found", { role: "status" });
      const links = button("beside", "", () => { p.at.links = p.way() === "beside" ? "here" : "beside"; void p.view?.links(p.way()); save(p); draw(); });
      const note = button("note", "Save the page as a note (Ctrl S)", () => keepPage(p));
      const chosen = button("chosen", "Put what is chosen beside the page (Ctrl Shift S)", () => keepChosen(p));
      const out = make("a", "tool sq browser-out", { title: "Open in your usual browser", ariaLabel: "Open in your usual browser" }, icon("out"));
      const form = make("form", "browser-field", {}, mark, field, found);
      const bar = make("div", "browser-bar", { role: "toolbar", ariaLabel: "The page" }, back, forward, form, chosen, again, note, links, out);
      const picture = make("img", "", { alt: "", draggable: false });
      const said = make("p", "", { role: "status" });
      const place = make("div", "browser-place", { tabIndex: 0, role: "button" }, picture, said);
      const box = el.appendChild(make("div", "browser", {}, bar, place));

      // The field shows the address, or what is looked for in the page.
      let finds = false;
      const small = () => props.w < 300 || props.h < 240;
      const rests = () => (document.activeElement === field ? field.value : (field.value = finds ? "" : short(p.at.address ?? "")));
      function look(on) {
        if (finds !== on) p.view?.find("").catch(() => {});
        finds = on;
        found.textContent = "";
        field.placeholder = on ? "Find in the page" : "Search, or write an address";
        field.ariaLabel = on ? "Find in the page" : "Address, or what to search for";
        box.classList.toggle("browser-finds", on);
        if (on) field.value = "", field.focus();
        else rests();
      }
      const toField = () => { look(false); field.focus(); field.select(); };

      async function draw() {
        const { address = "", title = "" } = p.at, way = p.way();
        back.disabled = !p.back;
        forward.disabled = !p.forward;
        if (again.dataset.on !== `${p.on}`) {
          again.dataset.on = p.on;
          again.replaceChildren(icon(p.on ? "stop" : "reload"));
          again.title = again.ariaLabel = p.on ? "Stop" : "Load again (F5)";
        }
        if (mark.dataset.of !== (p.icon ?? "")) {
          mark.dataset.of = p.icon ?? "";
          mark.replaceChildren(p.icon ? make("img", "", { src: p.icon, alt: "" }) : icon("globe"));
        }
        links.hidden = !wall() || !address;
        if (links.dataset.way !== way) {
          links.dataset.way = way;
          links.replaceChildren(icon(way));
          links.title = links.ariaLabel = way === "beside" ? "Links open beside. Press for: in the same card" : "Links open here. Press for: beside, in a card of their own";
        }
        again.hidden = note.hidden = !address;
        chosen.hidden = !p.chosen;
        out.hidden = !/^http/.test(address); // a window that a site has just opened is nowhere yet
        box.classList.toggle("browser-empty", !address);
        out.href = address;
        rests();
        box.classList.toggle("browser-small", small());
        box.classList.toggle("browser-loads", p.on);
        place.ariaLabel = !address ? "" : small() ? `${title || address}. Press to fill the page` : `${title || address}. Press to go into the page`;
        said.textContent = p.broken === "crashed" ? "The page went down. Press here to open it again." : p.broken === "closed" ? "The page closed itself. Press here to open it again." : p.broken ?? "";
        said.hidden = !said.textContent && (!!p.picture || !p.on);
        if (p.picture && picture.src !== p.picture) {
          picture.src = p.picture;
          await picture.decode().catch(() => {});
        }
        picture.hidden = !p.picture;
      }

      form.onsubmit = (event) => event.preventDefault();
      field.onfocus = () => { if (!finds) field.value = p.at.address ?? "", field.select(); };
      field.addEventListener("blur", () => { if (finds && !field.value) look(false); else rests(); });
      field.oninput = () => finds && p.view?.find(field.value).catch(() => {});
      box.onkeydown = (e) => {
        if (e.key === "Enter" && e.target === field) {
          e.preventDefault();
          if (finds) return void p.view?.find(field.value, e.shiftKey).catch(() => {});
          const address = addressOf(field.value, minna.settings.get("search"));
          if (!address) return;
          field.blur();
          p.born = false; // it is the person's now, whoever opened it
          pages.go(p, address);
          save(p);
          void draw();
        } else if (e.key === "Escape" && e.target === field) {
          e.preventDefault();
          e.stopPropagation();
          if (finds) look(false);
          field.blur();
          if (p.view) pages.touch(p);
        } else if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f" && p.view) {
          e.preventDefault();
          e.stopPropagation();
          look(true);
        }
      };
      const goIn = () => {
        if (!p.at.address) return field.focus();
        const leaf = place.closest("[data-leaf]")?.dataset.leaf;
        if (small() && leaf) minna.run("fill", leaf);
        pages.touch(p);
      };
      place.onclick = goIn;
      // Whoever has pressed it is about to read in it, and not to move the wall.
      place.addEventListener("wheel", (e) => { if (!e.ctrlKey && pages.comes(p)) e.preventDefault(), e.stopPropagation(); }, { passive: false });
      place.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") e.preventDefault(), goIn(); };

      const card = {
        place,
        draw,
        /** As close as the wall is, so that a page is only larger or smaller there and is not laid out anew. */
        zoom: () => (wall() && !minna.state.remembered.open?.fill ? minna.state.remembered.wall?.[minna.state.page]?.zoom ?? 1 : 1),
        hear(what, more) {
          if (what === "found") found.textContent = !field.value ? "" : more.count ? `${more.at || 1} of ${more.count}` : "None";
          else if (what === "wheel") {
            void pages.turned(p, more, ({ by, x, y }) => {
              const r = place.getBoundingClientRect();
              place.dispatchEvent(new WheelEvent("wheel", { deltaY: by, ctrlKey: true, bubbles: true, cancelable: true, clientX: r.x + x * r.width, clientY: r.y + y * r.height }));
            });
          } else if (what === "tabbed") {
            place.focus();
          } else if (what === "key") {
            if (more === "Ctrl s") return void keepPage(p);
            if (more === "Ctrl Shift s") return void keepChosen(p);
            if (more === "Ctrl r" || more === "F5") return void p.view.reload();
            if (more === "Alt ArrowLeft") return void p.view.back();
            if (more === "Alt ArrowRight") return void p.view.forward();
            void p.view.leave().then(() => (more === "Ctrl f" ? look(true) : toField()));
          }
        },
      };
      p.card = card;
      p.cards.add(card);
      if (waiting) pages.adopt(p, waiting);
      void draw();
      void pages.kept.then(draw);
      // Somebody has just put it here, or gone to it, and has something to write.
      if (!p.at.address) setTimeout(() => (props.opened || (el.closest("[data-leaf]")?.contains(document.activeElement) && !el.contains(document.activeElement))) && field.focus(), 60);
      const given = clean(s.data?.address);
      if (given && p.at.address !== given && !sheet(s.id)) pages.go(p, given); // `minna.go("form:web", { address })`
      const stop = minna.watch(() => [wall(), minna.settings.get("links"), minna.settings.get("alive")], () => { void p.view?.links(p.way()).catch(() => {}); void draw(); pages.soon(); });
      return {
        update(next) {
          props = next;
          s = next.sheet;
          // Somebody else wrote another address there, such as an agent. An undo brings back one that the page has had, and that is not that.
          const to = clean(sheet(s.id)?.data?.address);
          if (to && to !== p.at.address) p.had.has(to) ? save(p) : (p.had.add(to), pages.go(p, to, false));
          void draw();
          pages.soon();
        },
        stop() {
          stop();
          p.cards.delete(card);
          // Filling the page there are two for a moment, and in a hurry it may be the older that stays.
          const other = [...p.cards].pop();
          if (p.card === card && other) p.card = other, void other.draw(), pages.soon();
          else if (p.card === card) pages.leave(p);
          box.remove();
        },
      };
    },
  });
  minna.add("command", { id: "browser", title: "Browser: a new page", more: "a web page from the internet", at: "page", run: () => minna.run("put", { what: JSON.stringify({ form: "web", data: { mark: `${Date.now()}` } }) }) });

  return () => pages.stop();
}
