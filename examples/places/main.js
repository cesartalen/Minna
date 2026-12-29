// A map with the notes that have a place. The pictures come from a server that the person chooses: none is chosen from the beginning,
// since each has rules of its own for who may use it. Without internet the places are still there, and what was seen before.
import { flat, read, round, write } from "./place.js";
import { tiles } from "./tiles.js";

const SIDE = 256, LEAST = 1, CELL = 56; // a picture's side, the furthest away, and how near places are drawn as one
const make = (tag, name, text = "", more = {}) => Object.assign(document.createElement(tag), { className: name, textContent: text }, more);
const calm = matchMedia("(prefers-reduced-motion: reduce)");

export function start(minna) {
  const { notes, state } = minna;
  const chosen = () => state.arrangement.plugins.places;
  const maps = new Set();
  let source, from; // the tiles, and what they were made with
  function pictures() {
    if (from !== chosen()) {
      source?.stop();
      from = chosen();
      source = from && tiles(minna.internet.fetch, from, () => maps.forEach((map) => map.again()));
    }
    return source;
  }

  function mount(el, props) {
    const box = el.appendChild(make("div", "places"));
    const map = make("div", "places-map", "", { tabIndex: 0, role: "group", ariaLabel: "Map. The arrows move it, plus and minus go nearer and further away, and Home shows all places. Tab goes to the places." });
    const ground = make("div", "places-ground"), pins = make("div", "places-pins"), cross = make("div", "places-cross", "", { ariaHidden: "true" });
    const tools = make("div", "places-tools");
    const near = make("button", "tool sq", "+", { ariaLabel: "Nearer", title: "Nearer (+)", onclick: () => zoom(1) });
    const far = make("button", "tool sq", "−", { ariaLabel: "Further away", title: "Further away (-)", onclick: () => zoom(-1) });
    const all = make("button", "tool", "All", { title: "All places (Home)", onclick: () => fit() });
    const other = make("button", "tool", "Map…", { title: "Choose another map", onclick: () => { choosing = true; show(); form.elements[0].focus(); } });
    tools.append(near, far, all, other);
    const said = make("p", "places-said", "", { role: "status" }), again = make("button", "link", "Try again", { onclick: () => source?.again() });
    const line = make("div", "places-line");
    line.append(said, again);
    const credit = make("p", "places-credit");
    const list = make("div", "places-list", "", { role: "group", ariaLabel: "Places here", hidden: true });
    const put = make("div", "places-put");
    map.append(ground, pins, cross);
    const foot = make("div", "places-foot"); // above each other, so that nothing lies over the credit
    foot.append(list, put, credit);
    box.append(map, tools, line, foot);

    // ---------------------------------------------------------------- which map
    const form = make("form", "places-form");
    const fields = {};
    const field = (id, label, hint, more = {}) => {
      const it = make("label", "", label);
      it.append((fields[id] = make("input", "places-field", "", { spellcheck: false, autocomplete: "off", ...more })), make("small", "", hint));
      return it;
    };
    const never = make("button", "btn alt", "Cancel", { type: "button", onclick: () => { choosing = false; show(); map.focus(); } });
    const buttons = make("div", "places-buttons");
    buttons.append(make("button", "btn", "Use this map"), never);
    form.append(
      make("h3", "", "Choose a map"),
      make("p", "", "The pictures come from a server on the internet. It sees which places you look at, but nothing of your notes. Read first what its owner asks for: some want a key, and many do not allow every use."),
      field("url", "Address of the pictures", "With {z}, {x} and {y} in it, such as https://maps.example/{z}/{x}/{y}.png", { required: true }),
      field("credit", "Who made the map", "Always shown on it, as they ask for", { required: true, maxLength: 200 }),
      field("link", "Where that leads", "An address, if they ask for one", { type: "url" }),
      field("name", "Who asks", "Sent to the server. Many want a name of your own and a way to reach you", { required: true, pattern: "[ -~]+", maxLength: 200 }),
      field("most", "How near it goes", "The largest number that {z} may be", { type: "number", min: 1, max: 22, required: true }),
      buttons,
    );
    fields.url.oninput = fields.name.oninput = () => { fields.url.setCustomValidity(""); fields.name.setCustomValidity(""); };
    form.onsubmit = (event) => {
      event.preventDefault();
      const url = fields.url.value.trim();
      const wrong = !/^https?:\/\/[^/{}]+\/.*$/.test(url) || !["{z}", "{x}", "{y}"].every((part) => url.includes(part));
      fields.url.setCustomValidity(wrong ? "It begins with https:// and has {z}, {x} and {y} in it." : "");
      // Their rules: no name that many programs share.
      const osm = !wrong && /(^|\.)openstreetmap\.org$/.test(new URL(url.replace(/[{}]/g, "")).hostname) && fields.name.value.trim() === "notes-map/1";
      fields.name.setCustomValidity(osm ? "OpenStreetMap asks for a name of your own here, with a way to reach you." : "");
      if (!form.reportValidity()) return;
      choosing = false;
      const value = { url, credit: fields.credit.value.trim(), link: fields.link.value.trim(), name: fields.name.value.trim(), most: +fields.most.value };
      minna.change("Another map", (draft) => { draft.plugins.places = value; });
      show();
      map.focus();
    };
    box.append(form);

    // ---------------------------------------------------------------- where one looks
    const key = `places/view/${props.sheet.id}`;
    let choosing = false, arrived = props.opened;
    let w = 0, h = 0, waits = 0, view, goal, anchor, spots = [], groups = new Map(), level = -1, on = "", kept;
    const shown = new Map(); // address and place -> <img>
    const buttonsOf = new Map(); // group -> <button>
    const most = () => chosen()?.most ?? 18;
    const placing = () => notes.get(props.sheet.data?.place)?.id ?? null;
    const hold = ({ x, y, z }) => ({ x: ((x % 1) + 1) % 1, y: Math.max(0, Math.min(1, y)), z: Math.max(LEAST, Math.min(most(), z)) });
    const wide = (z) => SIDE * 2 ** z;
    const ratio = () => map.getBoundingClientRect().width / map.clientWidth || 1; // the person's size of text
    const point = (event) => { const r = map.getBoundingClientRect(), k = ratio(); return [(event.clientX - r.left) / k - w / 2, (event.clientY - r.top) / k - h / 2]; };

    /** Goes there softly. `at`: what lies there, counted from the middle, stays under it. */
    function go(to, at) {
      const next = { ...goal, ...to, z: Math.max(LEAST, Math.min(most(), to.z ?? goal.z)) };
      next.y = Math.max(0, Math.min(1, next.y));
      anchor = at && { at, x: view.x + at[0] / wide(view.z), y: view.y + at[1] / wide(view.z) };
      goal = next;
      if (calm.matches) view = { ...goal };
      if (anchor) Object.assign(goal, held(goal.z));
      if (calm.matches) view = { ...goal };
      draw();
    }
    const held = (z) => ({ x: anchor.x - anchor.at[0] / wide(z), y: anchor.y - anchor.at[1] / wide(z) });
    const zoom = (by, at = [0, 0]) => go({ z: Math.round(goal.z + by) }, at);
    function around(some) {
      if (!some.length) return { x: 0.5, y: 0.36, z: LEAST };
      const xs = some.map((s) => s.x), ys = some.map((s) => s.y);
      const [left, right, top, end] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      const room = Math.min(Math.max(80, w - 90) / Math.max(right - left, 1e-9), Math.max(60, h - 110) / Math.max(end - top, 1e-9));
      return { x: (left + right) / 2, y: (top + end) / 2, z: Math.max(LEAST, Math.min(most(), 14, Math.log2(room / SIDE))) };
    }
    const fit = (some = spots) => go(around(some));

    // ---------------------------------------------------------------- drawing
    /** Once for each picture on the screen, and on until it is where it should be. */
    const draw = () => (waits ||= requestAnimationFrame(frame));
    function frame() {
      waits = 0;
      if (!w || !h || !view || !chosen()) return;
      const step = { x: goal.x - view.x, y: goal.y - view.y, z: goal.z - view.z };
      const there = Math.abs(step.z) < 0.003 && Math.hypot(step.x, step.y) * wide(view.z) < 0.4;
      if (there) {
        view = goal = hold(goal);
        anchor = undefined;
        clearTimeout(kept);
        kept = setTimeout(() => minna.remember(key, { ...view }), 600);
      } else {
        const z = view.z + step.z * 0.24;
        view = anchor ? { ...held(z), z } : { x: view.x + step.x * 0.24, y: view.y + step.y * 0.24, z };
        draw();
      }
      lay();
      places();
    }
    function lay() {
      const server = pictures(), z = Math.round(view.z), n = 2 ** z, side = wide(view.z) / n;
      const [left, top] = [view.x * wide(view.z) - w / 2, view.y * wide(view.z) - h / 2];
      const now = new Set();
      const [x1, x2] = [Math.floor(left / side), Math.floor((left + w) / side)], [y1, y2] = [Math.max(0, Math.floor(top / side)), Math.min(n - 1, Math.floor((top + h) / side))];
      if (z === Math.round(goal.z)) for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) {
        const id = `${z}/${x}/${y}`;
        now.add(id);
        if (shown.has(id)) continue;
        const img = make("img", "", "", { alt: "", draggable: false });
        const url = from.url.replaceAll("{z}", z).replaceAll("{x}", ((x % n) + n) % n).replaceAll("{y}", y).replaceAll("{s}", "abc"[(x + y + n) % 3]).replaceAll("{r}", "");
        const it = { img, url, x: x / n, y: y / n, n, z, server };
        shown.set(id, it);
        void server.get(url).then((src) => {
          if (shown.get(id) !== it) return;
          if (src) {
            img.onload = img.onerror = () => ((it.done = true), draw());
            img.src = src;
            ground.append(img);
          } else [it.done, it.empty] = [true, src === null];
          draw();
        });
      }
      // What was there stays below until the new ones have come.
      const ready = now.size > 0 && [...now].every((id) => shown.get(id).done && !shown.get(id).empty);
      for (const [id, it] of shown) {
        const [a, b] = [Math.round(it.x * wide(view.z) - left), Math.round(it.y * wide(view.z) - top)];
        const [c, d] = [Math.round((it.x + 1 / it.n) * wide(view.z) - left), Math.round((it.y + 1 / it.n) * wide(view.z) - top)];
        const out = c < 0 || d < 0 || a > w || b > h;
        if (!now.has(id) && (out || ready || !it.done || Math.abs(it.z - z) > 4)) {
          it.server.leave(it.url);
          it.img.remove();
          shown.delete(id);
          continue;
        }
        Object.assign(it.img.style, { transform: `translate(${a}px, ${b}px)`, width: `${c - a}px`, height: `${d - b}px`, zIndex: it.z === z ? 30 : it.z });
      }
      near.disabled = goal.z >= most();
      far.disabled = goal.z <= LEAST;
    }
    /** Those that lie close are one button with their number, the same for as long as one looks from the same height. */
    function gather() {
      level = Math.round(view.z);
      groups = Map.groupBy(spots, (s) => `${Math.floor((s.x * wide(level)) / CELL)},${Math.floor((s.y * wide(level)) / CELL)}`);
      for (const [id, some] of groups) {
        const sum = some.reduce((sum, s) => [sum[0] + s.x, sum[1] + s.y], [0, 0]);
        groups.set(id, { id: `${level}:${id}`, some, x: sum[0] / some.length, y: sum[1] / some.length });
      }
    }
    function places() {
      if (Math.round(view.z) !== level) gather();
      const now = new Map();
      for (const group of groups.values()) {
        const x = (((group.x - view.x + 0.5) % 1) + 1) % 1 - 0.5; // the nearest way round the world
        const [a, b] = [x * wide(view.z) + w / 2, (group.y - view.y) * wide(view.z) + h / 2];
        if (a > -20 && b > -4 && a < w + 20 && b < h + 34) now.set(group.id, { ...group, a, b });
      }
      const focused = document.activeElement;
      let lost = false;
      for (const [id, button] of buttonsOf) if (!now.has(id)) (lost ||= button === focused, button.remove(), buttonsOf.delete(id));
      const names = [...now.values()].length <= 24;
      for (const [id, group] of now) {
        let button = buttonsOf.get(id);
        const one = group.some.length === 1 ? group.some[0].note : null;
        if (!button) {
          button = make("button", one ? "places-pin" : "places-many");
          button.append(make("i", ""), make("span", ""));
          button.onclick = () => (one ? open(one.id) : into(buttonsOf.get(id).group));
          button.onfocus = () => { on = id; stops(); };
          buttonsOf.set(id, button);
          pins.append(button);
        }
        button.group = group;
        const title = one ? one.title : `${group.some.length} places`;
        if (button.title !== title) {
          button.title = button.ariaLabel = title;
          button.lastChild.textContent = one ? title : group.some.length.toLocaleString("en");
          if (one) button.dataset.note = one.id;
        }
        button.classList.toggle("places-named", !!one && names);
        button.classList.toggle("places-left", group.a > w - 150);
        button.style.transform = `translate(${Math.round(group.a)}px, ${Math.round(group.b)}px)`;
      }
      if (lost) map.focus({ preventScroll: true });
      if (!now.has(on)) on = now.keys().next().value;
      stops();
    }
    const stops = () => { for (const [id, button] of buttonsOf) if (button.tabIndex !== (id === on ? 0 : -1)) button.tabIndex = id === on ? 0 : -1; };
    const open = (id) => minna.run("open", id);
    /** Nearer, or a list of them when they are in one spot. */
    function into({ some }) {
      const apart = Math.max(...some.map((s) => Math.hypot(s.x - some[0].x, s.y - some[0].y)));
      if (goal.z < most() - 0.01 && apart * wide(most()) > CELL) {
        const to = around(some);
        map.focus({ preventScroll: true });
        return go({ ...to, z: Math.min(most(), Math.max(to.z, goal.z + 1)) });
      }
      const rows = some.slice(0, 100).map(({ note }) => {
        const row = make("button", "row", "", { onclick: () => open(note.id) });
        row.dataset.note = note.id;
        row.append(make("b", "", note.title), make("span", "", note.gist || note.start));
        return row;
      });
      list.replaceChildren(make("button", "tool sq places-close", "×", { ariaLabel: "Close the list", onclick: close }), ...rows, ...(some.length > 100 ? [make("p", "", `${some.length - 100} more`)] : []));
      list.hidden = false;
      rows[0].focus();
    }
    function close() {
      list.hidden = true;
      (buttonsOf.get(on) ?? map).focus({ preventScroll: true });
    }

    /** All that does not move with the map. */
    function show() {
      const has = !!chosen(), id = placing(), small = box.clientWidth < 300 || box.clientHeight < 200;
      if (!has && small) form.hidden = true;
      else form.hidden = has && !choosing;
      never.hidden = !has;
      if (form.hidden || !form.contains(document.activeElement)) {
        const { url = "", credit = "", link = "", name = "notes-map/1", most = 18 } = chosen() ?? {};
        for (const [id, value] of Object.entries({ url, credit, link, name, most })) fields[id].value = value;
      }
      const away = !form.hidden;
      map.hidden = credit.hidden = !has || away;
      tools.hidden = map.hidden || small;
      put.hidden = !id || map.hidden;
      cross.hidden = put.hidden;
      if (map.hidden) list.hidden = true;
      const trouble = has ? source?.trouble : "";
      const words = has ? trouble || (spots.length || id ? "" : "No note has a place yet. Open one and press “Put on the map”.") : small ? "Choose a map first." : "";
      if (said.textContent !== words) said.textContent = words;
      again.hidden = has && !trouble;
      again.textContent = has ? "Try again" : "Choose";
      line.hidden = away || !words;
      if (has && credit.dataset.of !== `${chosen().credit} ${chosen().link}`) {
        credit.dataset.of = `${chosen().credit} ${chosen().link}`;
        const web = /^https?:\/\//.test(chosen().link);
        credit.replaceChildren(web ? make("a", "", chosen().credit, { href: chosen().link }) : chosen().credit);
      }
      const was = id ? [notes.get(id).meta.location ?? ""].flat().join(", ").trim() : "";
      if (id && put.dataset.of !== `${id} ${was}`) {
        put.dataset.of = `${id} ${was}`;
        const words = make("span", ""), name = make("b", "", notes.get(id).title);
        words.append("Move the map until ", name, " is under the cross.");
        if (was && !read(was)) words.append(` This takes the place of what is written there now: “${was.length > 80 ? `${was.slice(0, 80)}…` : was}”.`);
        put.replaceChildren(words, make("button", "btn", "Put it here", { onclick: here }), make("button", "btn alt", "Cancel", { onclick: () => minna.go("form:places") }));
      }
    }
    again.addEventListener("click", () => chosen() || minna.go("form:places"));
    async function here() {
      const at = round(goal);
      let id = placing();
      try {
        for (let i = 0; i < 5; i++) {
          id = notes.get(id)?.id ?? id; // it may have got another name
          const [now] = await minna.core.read([id]);
          if (!now) return minna.say("The note is not there any more.");
          if (!(await notes.save(id, write(now.text, at), now.head)).ok) continue;
          minna.say(`“${notes.get(id)?.title ?? id}” is on the map.`);
          return minna.go("form:places");
        }
        minna.say("Something else writes in the note all the time. Try again.");
      } catch (error) {
        minna.say(`The place could not be saved: ${error.message}`);
      }
    }

    // ---------------------------------------------------------------- hands
    map.onkeydown = (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      const pin = event.target.closest(".places-pins button");
      if (way && pin) {
        // The nearest one that way, and what lies aside counts double.
        const far = ({ a, b }) => { const [x, y] = [a - pin.group.a, b - pin.group.b], along = x * way[0] + y * way[1]; return along > 2 ? along + 2 * Math.abs(x * way[1] + y * way[0]) : Infinity; };
        const next = [...buttonsOf.values()].filter(({ group }) => group.a >= 0 && group.a <= w && group.b >= 0 && group.b <= h).map((button) => [far(button.group), button]).sort((a, b) => a[0] - b[0])[0];
        if (next && next[0] < Infinity) next[1].focus({ preventScroll: true });
      } else if (way) go({ x: goal.x + (way[0] * Math.min(160, w / 3)) / wide(goal.z), y: goal.y + (way[1] * Math.min(160, h / 3)) / wide(goal.z) });
      else if (event.key === "+" || event.key === "=") zoom(1);
      else if (event.key === "-") zoom(-1);
      else if (event.key === "Home") fit();
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    list.onkeydown = (event) => {
      if (event.key === "Escape") (event.preventDefault(), event.stopPropagation(), close());
    };
    // Only where one is: a wheel that goes past a small map turns the page.
    map.addEventListener("wheel", (event) => {
      if (!event.ctrlKey && !box.contains(document.activeElement)) return;
      event.preventDefault();
      go({ z: goal.z - Math.max(-1, Math.min(1, (event.deltaY * (event.deltaMode ? 30 : 1)) / (event.ctrlKey ? 60 : 240))) }, point(event));
    }, { passive: false });
    const fingers = new Map();
    let before, moved;
    const middle = () => { const all = [...fingers.values()]; return { x: all.reduce((s, p) => s + p[0], 0) / all.length, y: all.reduce((s, p) => s + p[1], 0) / all.length, apart: all.length > 1 ? Math.hypot(all[0][0] - all[1][0], all[0][1] - all[1][1]) : 0 }; };
    map.onpointerdown = (event) => {
      if (event.button || fingers.size > 1) return;
      fingers.set(event.pointerId, point(event));
      [before, moved] = [middle(), fingers.size > 1];
      if (moved) for (const id of fingers.keys()) map.setPointerCapture(id); // a place that one began on may be drawn anew
      view && (goal = { ...view }, anchor = undefined);
    };
    map.onpointermove = (event) => {
      if (!fingers.has(event.pointerId)) return;
      fingers.set(event.pointerId, point(event));
      const now = middle();
      if (!moved && Math.hypot(now.x - before.x, now.y - before.y) < 4) return; // a press on a place, not quite still
      if (!moved) for (const id of fingers.keys()) map.setPointerCapture(id);
      moved = true;
      const z = Math.max(LEAST, Math.min(most(), view.z + (now.apart && before.apart ? Math.log2(now.apart / before.apart) : 0)));
      const [x, y] = [view.x + before.x / wide(view.z), view.y + before.y / wide(view.z)];
      view = { x: x - now.x / wide(z), y: Math.max(0, Math.min(1, y - now.y / wide(z))), z };
      goal = { ...view };
      before = now;
      draw();
    };
    map.onpointerup = map.onpointercancel = (event) => {
      if (fingers.delete(event.pointerId) && fingers.size) before = middle();
    };
    map.addEventListener("click", (event) => moved && event.detail && (event.stopPropagation(), event.preventDefault(), (moved = false)), true);
    map.ondblclick = (event) => event.target.closest("button") || zoom(1, point(event));

    // ---------------------------------------------------------------- what comes from outside
    function size() {
      show();
      [w, h] = [map.clientWidth, map.clientHeight];
      if (!w || !h) return;
      if (!view) {
        const was = state.remembered[key], id = placing(), at = id && read(notes.get(id).meta.location);
        view = goal = hold(at ? { ...flat(at), z: 14 } : was && [was.x, was.y, was.z].every(Number.isFinite) ? was : around(spots));
      }
      if (arrived && !map.hidden) (map.focus({ preventScroll: true }), (arrived = false));
      else if (arrived && !form.hidden) (fields.url.focus({ preventScroll: true }), (arrived = false));
      draw();
    }
    const room = new ResizeObserver(size);
    room.observe(box);
    const stop = minna.watch(
      () => [chosen(), notes.parts, (props.sheet.part ? notes.of(props.sheet.part) : notes.all).filter((note) => note.meta.location)],
      ([, , some]) => {
        if (from !== chosen()) {
          for (const { img } of shown.values()) img.remove();
          shown.clear();
        }
        pictures();
        spots = some.flatMap((note) => { const at = read(note.meta.location); return at ? [{ note, ...flat(at) }] : []; });
        level = -1;
        size();
      },
    );
    const me = {
      again() {
        // Those that could not be had are asked for again.
        if (!source?.trouble) for (const [id, it] of shown) if (it.empty) shown.delete(id);
        show();
        draw();
      },
    };
    maps.add(me);
    return {
      update(next) {
        const other = next.sheet.part !== props.sheet.part, asks = next.sheet.data?.place !== props.sheet.data?.place;
        props = next;
        arrived ||= next.opened;
        if (other || (asks && placing())) view = undefined;
        size();
      },
      stop() {
        stop();
        room.disconnect();
        maps.delete(me);
        cancelAnimationFrame(waits);
        clearTimeout(kept);
        for (const { url, server } of shown.values()) server.leave(url);
        box.remove();
      },
    };
  }

  minna.add("form", {
    id: "places",
    title: "Map",
    least: [200, 160],
    fits: (some) => some.some((note) => read(note.meta.location)),
    mount,
  });
  minna.add("command", { id: "places", title: "Map", run: () => minna.go("form:places") });
  minna.add("command", {
    id: "places-put",
    title: "Put on the map",
    at: "note",
    run(note) {
      if (!note) return minna.say("Open a note first.");
      minna.run("close-note"); // on a phone it would lie over the map
      minna.go("form:places", { place: note });
    },
  });
  addEventListener("online", () => source?.again(), { signal: minna.signal });
  return () => source?.stop();
}
