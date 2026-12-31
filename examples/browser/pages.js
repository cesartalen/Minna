// The life of the pages. A page is alive, with a view of its own that lies over Minna's window, or asleep, as a picture. The view is always at
// rest: as soon as its place moves it goes, and the same picture is already there under it. What Minna lays over a page is cut out of it by Minna.
import { clean } from "./address.js";
import { keep, load, one } from "./store.js";

/** How long a place has been still before its page comes back, and before one that sleeps wakes by itself. */
const STILL = 130, WAKES = 600;
/** Smaller than this a page cannot be used, only seen. */
export const LEAST = [260, 170];
/** Smaller, for a wall that is seen from afar. */
async function smaller(picture) {
  const img = new Image();
  img.src = picture;
  await img.decode();
  const by = Math.min(1, 480 / img.naturalWidth);
  const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(img.naturalWidth * by), height: Math.round(img.naturalHeight * by) });
  const pen = canvas.getContext("2d");
  pen.imageSmoothingQuality = "high";
  pen.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.8);
}

/** `told(page, what, more)` hears what the pages do. `there(id)`: whether a sheet is still somewhere. */
export function start(minna, { told, there, keys }) {
  /** By the sheet's id. */
  const pages = new Map();
  const most = () => minna.settings.get("alive");
  const kept = load(there).then((all) => {
    for (const [id, had] of all) give(id, had);
    seen();
  });
  function give(id, { picture, small, icon }) {
    const page = pages.get(id);
    if (!page) pictures.set(id, { picture, small, icon });
    else if (!page.picture) Object.assign(page, { picture, small, icon: page.icon || icon }), page.card?.draw();
  }
  /** A sheet that has come back, as by an undo, may have a picture that was not read at the start. */
  const sought = new Set();
  async function seek(id) {
    if (sought.has(id)) return;
    sought.add(id);
    await kept;
    if (pictures.has(id) || pages.get(id)?.picture) return;
    const had = await one(id);
    if (had) give(id, had), seen();
  }
  /** Of pages that have no card yet. */
  const pictures = new Map();
  // `afar` reads it, so that the wall is drawn again.
  const seen = () => minna.remember("browser/seen", (minna.state.remembered["browser/seen"] ?? 0) + 1);

  /** `at`: { address, title, links, place }. `places`: where one was in each page that this one has shown, by its address. */
  function page(id, at) {
    void seek(id);
    if (!pages.has(id)) pages.set(id, { id, at, places: new Map(at.place ? [[at.address, at.place]] : []), view: undefined, card: undefined, cards: new Set(), used: 0, back: false, forward: false, on: false, place: "away", ...pictures.get(id) });
    return pages.get(id);
  }

  // ---------------------------------------------------------------- pictures

  /** A new one, if somebody can have done something in the page since the last. It is drawn before the page goes. */
  async function shoot(p) {
    if (p.fresh || !p.view) return;
    p.fresh = !p.focused;
    const picture = await p.view.picture().catch(() => undefined);
    if (!picture) return;
    p.picture = picture;
    await p.card?.draw();
    clearTimeout(p.keeps);
    p.keeps = setTimeout(() => keepNow(p), 1500);
  }
  /** Ctrl and the wheel in a page. The wall waits for a new picture, or the page would lie still over a wall that moves. */
  async function turned(p, more, turn) {
    if (p.turns) return void (p.turns.by += more.by);
    p.turns = more;
    p.fresh = false;
    if (p.place === "front") await shoot(p);
    p.fresh = true;
    p.turns = undefined;
    turn(more);
  }
  async function keepNow(p) {
    p.small = await smaller(p.picture).catch(() => undefined);
    seen();
    await keep(p.id, { picture: p.picture, small: p.small, icon: p.icon });
  }

  // ---------------------------------------------------------------- alive

  /** By the view's id. What a new one tells may come before it is known whose it is, and one that a page has opened tells through that page. */
  const owners = new Map(), waits = new Map();
  function on(what, more, view) {
    const p = owners.get(view.id);
    if (p) hear(p, what, more);
    else if (waits.has(view.id) || waits.size < 50) waits.set(view.id, [...(waits.get(view.id) ?? []), [what, more]].slice(-50));
  }
  function own(p, view) {
    p.view = view;
    owners.set(view.id, p);
    for (const [what, more] of waits.get(view.id) ?? []) if (p.view === view) hear(p, what, more);
    waits.delete(view.id);
  }
  function end(p) {
    if (!p.view) return;
    owners.delete(p.view.id);
    p.view.close();
    Object.assign(p, { view: undefined, shown: undefined, place: "away", lies: undefined, focused: false, on: false, chosen: false, wrote: false, seeks: false });
  }
  function hear(p, what, more) {
    if (what === "title") p.at.title = more;
    else if (what === "icon") p.icon = more;
    else if (what === "address") {
      Object.assign(p, { back: more.back, forward: more.forward });
      // A view that has shown nothing yet is nowhere.
      if (more.url !== "about:blank" || !p.at.address) p.at.address = clean(more.url);
    }
    else if (what === "here") {
      p.wrote = false;
      const address = clean(more.url), at = p.places.get(address);
      if (!more.again && !p.returns) p.places.delete(address);
      else if (at) void p.view.place(at).catch(() => {});
      if (!at || (!more.again && !p.returns)) p.seeks = false, p.loaded?.();
    } else if (what === "place") {
      p.places.delete(clean(more.url));
      if (more.at) p.places.set(clean(more.url), more.at);
      if (p.places.size > 50) p.places.delete(p.places.keys().next().value);
    } else if (what === "there") p.seeks = false, p.loaded?.();
    else if (what === "written") p.wrote = true;
    else if (what === "chosen") p.chosen = more;
    else if (what === "loading") {
      p.on = more.on;
      if (more.on) p.chosen = false;
      if (!more.on) {
        p.loaded?.();
        p.returns = p.fresh = false;
        setTimeout(() => p.place === "front" && !p.on && shoot(p), 400);
      }
    } else if (what === "focus") {
      p.focused = more;
      if (more) Object.assign(p, { fresh: false, used: performance.now(), touched: true });
    } else if (what === "covered") {
      if (typeof more === "string") p.picture = more, p.card?.draw();
    } else if (what === "crashed" || what === "closed") {
      end(p);
      p.broken = what;
      p.loaded?.();
    }
    told(p, what, more);
    p.card?.draw();
  }
  /** The keyboard to the page, and no frame around something in Minna that would have it otherwise. */
  function enter(p) {
    p.asks = false;
    const at = document.activeElement;
    if (p.card?.place.closest("[data-leaf]")?.contains(at)) at.blur();
    void p.view.focus().catch(() => {});
  }
  /** Another page has opened this one, and it is here already. */
  function adopt(p, view) {
    Object.assign(p, { used: performance.now(), touched: true, on: true, asks: true });
    own(p, view);
    void view.links(p.way?.() ?? "here").catch(() => {});
  }
  async function wake(p) {
    p.wakes = p.returns = true;
    p.broken = undefined;
    const { address } = p.at;
    try {
      const view = await minna.web.open(address, { keys, on });
      p.on = true;
      p.seeks = p.places.has(address);
      own(p, view);
      await view.links(p.way?.() ?? "here");
      if (p.at.address !== address) await view.go(p.at.address);
    } catch (e) {
      p.broken = e.message;
    } finally {
      p.wakes = false;
      p.card?.draw();
      soon();
    }
  }
  async function sleep(p) {
    const { view } = p;
    p.sleeps = true;
    if (p.place === "front") await shoot(p);
    p.sleeps = false;
    if (p.view !== view) return;
    end(p);
    p.touched = false;
    p.card?.draw();
  }

  // ---------------------------------------------------------------- where they are

  const put = (p, seen) => minna.web.place([{ view: p.view, el: p.card.place, zoom: Math.max(0.25, p.card.zoom()), seen }]);
  /** Brings the view to where it is wanted, one thing after another: "front", "away" (it is ready, and not seen) or "rest". */
  async function follow(p) {
    if (p.follows) return;
    p.follows = true;
    try {
      while (p.view && (p.place !== p.wants || (p.wants === "front" && p.spot !== p.lies))) {
        const { view, wants, spot } = p;
        if (wants === "front") {
          if (!p.card) break;
          // It draws itself where nobody sees it, and comes when there is something to see.
          if (p.place === "rest" || p.shown !== view) {
            await put(p, false);
            await view.show();
            p.shown = view;
            // One where somebody was reading comes when it is there again, and until then its picture shows that.
            if (p.on || p.seeks) await new Promise((ok) => { p.loaded = () => p.seeks || ok(); setTimeout(ok, p.seeks ? 15_000 : 5000); });
            p.place = "away";
            if (p.wants !== "front" || p.spot !== spot) continue;
          }
          await put(p, true);
          Object.assign(p, { place: "front", lies: spot });
          if (p.asks) enter(p);
          setTimeout(() => p.place === "front" && !p.on && shoot(p), 200);
        } else {
          if (p.place === "front") {
            await shoot(p);
            if (p.view && p.card) await put(p, false);
            if (p.focused) await view.leave();
            p.lies = undefined;
          }
          if (wants === "rest" && p.wants === "rest") await view.rest();
          p.place = wants === "rest" && p.wants === "rest" ? "rest" : "away";
        }
      }
    } catch (e) {
      if (e.code !== "missing") console.log(e);
    } finally {
      p.follows = false;
    }
    // What was wanted meanwhile.
    if (p.view && p.view === p.shown && p.place !== p.wants) setTimeout(() => follow(p), 100);
  }
  const want = (p, wants, spot) => {
    p.wants = wants;
    if (spot) p.spot = spot;
    if (p.view) void follow(p);
  };

  // ---------------------------------------------------------------- which are alive

  const byUse = (a, b) => !!a.wrote - !!b.wrote || a.used - b.used;
  function arrange() {
    const now = performance.now();
    const cards = [...pages.values()].filter((p) => p.card && p.at.address);
    const inSight = new Map();
    for (const p of cards) {
      const { place } = p.card;
      const r = place.getBoundingClientRect();
      if (r.width < LEAST[0] * 0.6 || r.height < LEAST[1] * 0.6 || !place.checkVisibility({ visibilityProperty: true })) continue;
      if (r.right <= 40 || r.bottom <= 40 || r.x >= innerWidth - 40 || r.y >= innerHeight - 40) continue;
      inSight.set(p, `${p.at_} ${p.card.zoom()}`);
      p.shows = (Math.min(r.right, innerWidth) - Math.max(r.x, 0)) * (Math.min(r.bottom, innerHeight) - Math.max(r.y, 0));
    }
    // First those that somebody has used, then those that nobody has seen yet, and then those of which most is seen. One that is here already
    // stays before one that shows a little more.
    const rank = (p) => (p.touched ? 1e10 + p.used : !p.picture ? 1e9 : p.shows * (p.view ? 1.5 : 1));
    const alive = [...inSight.keys()].filter((p) => !p.broken && (p.view || p.wakes || p.touched || !p.picture || now - moved > WAKES)).sort((a, b) => rank(b) - rank(a)).slice(0, most());
    for (const p of cards) if (!alive.includes(p)) want(p, inSight.has(p) ? "away" : "rest");
    const living = () => [...pages.values()].filter((p) => (p.view || p.wakes) && !p.sleeps);
    let room = most() - living().length;
    for (const p of alive) {
      want(p, "front", inSight.get(p));
      if (p.view || p.wakes) continue;
      if (room-- <= 0) {
        // Whoever has been away from sight, or unused, for the longest. One where something is half written goes last, and only for one
        // that somebody wants to be in.
        const [last] = living().filter((o) => o.view && !alive.includes(o) && (p.touched || !p.picture || !o.wrote)).sort(byUse);
        if (!last) continue;
        void sleep(last);
      }
      void wake(p);
    }
    const over = living().filter((p) => p.view && !alive.includes(p)).sort(byUse);
    for (let n = living().length; n > most() && over.length; n--) void sleep(over.shift());
  }

  let moved = 0, looked = 0, frame = 0, due = false;
  const soon = () => (due = true);
  function look() {
    frame = requestAnimationFrame(look);
    const now = performance.now();
    let moves = false;
    for (const p of pages.values()) {
      if (!p.card) continue;
      const { x, y, width, height } = p.card.place.getBoundingClientRect();
      const at = `${x} ${y} ${width} ${height}`;
      if (at === p.at_) continue;
      p.at_ = at;
      moves = true;
      if (p.wants === "front") want(p, "away");
    }
    if (moves) [moved, due] = [now, true];
    // Also now and then, since a message or a note beside the page comes without anything else moving.
    if (now - moved < STILL || (!due && now - looked < 400)) return;
    [looked, due] = [now, false];
    arrange();
  }
  look();

  // Somebody has been in a page and comes back to Minna: the next thing may be to move the wall, and then the picture must be right.
  document.documentElement.addEventListener("pointerenter", () => {
    for (const p of pages.values()) if (p.place === "front") p.fresh = false, void shoot(p);
  }, { signal: minna.signal });

  return {
    page,
    kept,
    adopt,
    find: (is) => [...pages.values()].find((p) => p.card && is(p)),
    /** The one in sight that somebody was in last. */
    last: () => [...pages.values()].filter((p) => p.card && p.used && p.place === "front").sort((a, b) => b.used - a.used)[0],
    turned,
    soon,
    /** For the wall from afar. */
    small(id) {
      void minna.state.remembered["browser/seen"];
      void seek(id);
      const { small: picture, icon } = pages.get(id) ?? pictures.get(id) ?? {};
      return { picture, ...(icon && { icon }) };
    },
    /** Somebody wants to be in it. */
    touch(p, asks = true) {
      Object.assign(p, { used: performance.now(), touched: true, asks, broken: undefined });
      if (asks && p.place === "front") enter(p);
      soon();
    },
    /** Somebody has pressed it, and it is on its way. */
    comes: (p) => p.touched && !p.broken && (p.wakes || (!!p.view && (p.shown !== p.view || (p.on && p.place !== "front")))),
    go(p, address, asks = true) {
      Object.assign(p.at, { address });
      p.broken = undefined;
      p.returns = false;
      p.view?.go(address).catch(console.log);
      this.touch(p, asks);
    },
    /** Its card is gone. It rests, if the sheet is on another page or its page was only left. */
    leave(p) {
      p.card = undefined;
      want(p, "rest");
      setTimeout(() => {
        if (p.card || there(p.id)) return;
        end(p);
        pages.delete(p.id);
        if (p.picture) pictures.set(p.id, { picture: p.picture, small: p.small, icon: p.icon });
      }, 300);
    },
    stop: () => cancelAnimationFrame(frame),
  };
}
