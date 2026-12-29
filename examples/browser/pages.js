// The life of the pages. A page is alive, with a view of its own that lies over Minna's window, or asleep, as a picture. The view is always at
// rest: as soon as its place moves or something lies over it, it goes, and the same picture is already there under it.
import { keep, load } from "./store.js";

/** How long a place has been still before its page comes back, and before one that sleeps wakes by itself. */
const STILL = 130, WAKES = 600;
/** Smaller than this a page cannot be used, only seen. */
export const LEAST = [260, 170];
const NOWHERE = { x: 0, y: 0, width: 0, height: 0 };
const area = (r) => (r ? Math.max(0, r.width) * Math.max(0, r.height) : 0);
const box = (left, top, right, bottom) => ({ x: left, y: top, width: right - left, height: bottom - top });
const both = (a, b) => box(Math.max(a.x, b.x), Math.max(a.y, b.y), Math.min(a.x + a.width, b.x + b.width), Math.min(a.y + a.height, b.y + b.height));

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
    for (const [id, { picture, small, icon }] of all) {
      const page = pages.get(id);
      if (!page) pictures.set(id, { picture, small, icon });
      else if (!page.picture) Object.assign(page, { picture, small, icon: page.icon || icon }), page.card?.draw();
    }
    seen();
  });
  /** Of pages that have no card yet. */
  const pictures = new Map();
  // `afar` reads it, so that the wall is drawn again.
  const seen = () => minna.remember("browser/seen", (minna.state.remembered["browser/seen"] ?? 0) + 1);

  /** `at`: { address, title, links }. */
  function page(id, at) {
    if (!pages.has(id)) pages.set(id, { id, at, view: undefined, card: undefined, used: 0, back: false, forward: false, on: false, place: "away", ...pictures.get(id) });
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
    Object.assign(p, { view: undefined, shown: undefined, place: "away", lies: undefined, focused: false, on: false });
  }
  function hear(p, what, more) {
    if (what === "title") p.at.title = more;
    else if (what === "icon") p.icon = more;
    else if (what === "address") Object.assign(p, { back: more.back, forward: more.forward }), (p.at.address = more.url);
    else if (what === "loading") {
      p.on = more.on;
      if (!more.on) {
        p.loaded?.();
        p.fresh = false;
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
  /** Another page has opened this one, and it is here already. */
  function adopt(p, view) {
    Object.assign(p, { used: performance.now(), touched: true, on: true });
    own(p, view);
    void view.links(p.way?.() ?? "here").catch(() => {});
  }
  async function wake(p) {
    p.wakes = true;
    p.broken = undefined;
    const { address } = p.at;
    try {
      const view = await minna.web.open(address, { keys, on });
      p.on = true;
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
    if (p.place === "front") await shoot(p);
    if (p.view !== view) return;
    end(p);
    p.touched = false;
    p.card?.draw();
  }

  // ---------------------------------------------------------------- where they are

  /** Brings the view to where it is wanted, one thing after another: "front", "away" (it is ready, and not seen) or "rest". */
  async function follow(p) {
    if (p.follows) return;
    p.follows = true;
    try {
      while (p.view && (p.place !== p.wants || (p.wants === "front" && p.spot !== p.lies))) {
        const { view, wants, spot } = p;
        if (wants === "front") {
          // It draws itself where nobody sees it, and comes when there is something to see.
          if (p.place === "rest" || p.shown !== view) {
            await minna.web.place([{ view, ...spot, cut: NOWHERE }]);
            await view.show();
            p.shown = view;
            if (p.on) await new Promise((ok) => { p.loaded = ok; setTimeout(ok, 5000); });
            p.place = "away";
            if (p.wants !== "front" || p.spot !== spot) continue;
          }
          await minna.web.place([{ view, ...spot }]);
          Object.assign(p, { place: "front", lies: spot });
          if (p.asks) p.asks = false, void view.focus().catch(() => {});
          setTimeout(() => p.place === "front" && !p.on && shoot(p), 200);
        } else {
          if (p.place === "front") {
            await shoot(p);
            await minna.web.place([{ view, ...p.lies, cut: NOWHERE }]);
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
    if (spot && (!p.spot || JSON.stringify(spot) !== JSON.stringify(p.spot))) p.spot = spot;
    if (p.view) void follow(p);
  };

  /** What of a card's place can be seen: inside all that cuts it off, and beside what lies over it. undefined: too little for a page. */
  function open(place) {
    let seen = both(place.getBoundingClientRect(), box(0, 0, innerWidth, innerHeight));
    for (let el = place.parentElement; el; el = el.parentElement) if (getComputedStyle(el).overflow !== "visible") seen = both(seen, el.getBoundingClientRect());
    const all = area(seen);
    const own = place.closest("[data-leaf]") ?? place;
    for (let i = 0; i < 5 && area(seen); i++) {
      const over = above(own, seen);
      if (!over) return area(seen) > 0.3 * all && seen.width > 80 && seen.height > 60 ? seen : undefined;
      const [right, bottom] = [seen.x + seen.width, seen.y + seen.height];
      seen = [
        box(seen.x, seen.y, Math.min(right, over.left), bottom), box(Math.max(seen.x, over.right), seen.y, right, bottom),
        box(seen.x, seen.y, right, Math.min(bottom, over.top)), box(seen.x, Math.max(seen.y, over.bottom), right, bottom),
      ].sort((a, b) => area(b) - area(a))[0];
    }
  }
  /** Something that lies over it, found by looking at points in it. */
  function above(own, r) {
    for (let i = 0; i <= 8; i++)
      for (let j = 0; j <= 8; j++) {
        let el = document.elementFromPoint(r.x + 1 + ((r.width - 2) * i) / 8, r.y + 1 + ((r.height - 2) * j) / 8);
        if (!el || own.contains(el) || el.contains(own)) continue;
        while (el.parentElement && !el.parentElement.contains(own)) el = el.parentElement;
        const its = el.getBoundingClientRect();
        if (area(its)) return its;
      }
  }

  // ---------------------------------------------------------------- which are alive

  function arrange() {
    const now = performance.now();
    const cards = [...pages.values()].filter((p) => p.card && p.at.address);
    const inSight = new Map();
    for (const p of cards) {
      const { place } = p.card;
      const r = place.getBoundingClientRect();
      if (r.width < LEAST[0] * 0.6 || r.height < LEAST[1] * 0.6 || !place.checkVisibility({ visibilityProperty: true })) continue;
      const cut = open(place);
      if (cut) inSight.set(p, { x: r.x, y: r.y, width: r.width, height: r.height, zoom: Math.max(0.25, p.card.zoom()), cut });
    }
    const few = inSight.size <= most();
    // First those that somebody has used, then those that nobody has seen yet, and then the others while there is room.
    const rank = (p) => (p.touched ? 1e9 + p.used : !p.picture ? 1e8 : p.view ? 1e7 : 0);
    const alive = [...inSight.keys()].filter((p) => !p.broken && (p.view || p.wakes || p.touched || !p.picture || (few && now - moved > WAKES))).sort((a, b) => rank(b) - rank(a)).slice(0, most());
    for (const p of cards) if (!alive.includes(p)) want(p, inSight.has(p) ? "away" : "rest");
    let room = most() - [...pages.values()].filter((p) => p.view || p.wakes).length;
    for (const p of alive) {
      want(p, "front", inSight.get(p));
      if (p.view || p.wakes) continue;
      if (room-- <= 0) {
        // Whoever has been away from sight, or unused, for the longest.
        const [last] = [...pages.values()].filter((o) => o.view && !alive.includes(o)).sort((a, b) => a.used - b.used);
        if (!last) continue;
        void sleep(last);
      }
      void wake(p);
    }
    const over = [...pages.values()].filter((p) => p.view && !alive.includes(p)).sort((a, b) => a.used - b.used);
    for (let n = [...pages.values()].filter((p) => p.view || p.wakes).length; n > most() && over.length; n--) void sleep(over.shift());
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
    soon,
    /** For the wall from afar. */
    small: (id) => (void minna.state.remembered["browser/seen"], pages.get(id)?.small ?? pictures.get(id)?.small),
    /** Somebody wants to be in it. */
    touch(p) {
      Object.assign(p, { used: performance.now(), touched: true, asks: true, broken: undefined });
      if (p.place === "front") p.asks = false, void p.view.focus().catch(() => {});
      soon();
    },
    go(p, address) {
      Object.assign(p.at, { address });
      p.broken = undefined;
      p.view?.go(address).catch(console.log);
      this.touch(p);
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
