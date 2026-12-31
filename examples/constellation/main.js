// Notes as stars. The more links a note has, the larger its star.

const LAID_OUT = 240; // the most linked notes are placed with care, the rest lie around them as dust
const SVG = "http://www.w3.org/2000/svg";

// 0 to 1, and always the same for the same text, so that the same notes always give the same sky.
function chance(text) {
  let n = 2166136261;
  for (const c of text) n = Math.imul(n ^ c.codePointAt(0), 16777619);
  n = Math.imul(n ^ (n >>> 15), 2246822507);
  return ((n ^ (n >>> 13)) >>> 0) / 2 ** 32;
}

// Every star gets a place from 0 to 1 both ways. It is stretched to the sheet when it is drawn.
function sky(notes) {
  const stars = new Map(notes.map((note) => [note.id, { note, x: chance(note.id), y: chance(note.id + "y"), near: new Set() }]));
  for (const star of stars.values()) {
    for (const id of star.note.near) {
      const other = stars.get(id);
      if (other && other !== star) star.near.add(other), other.near.add(star);
    }
  }
  const all = [...stars.values()].sort((a, b) => b.near.size - a.near.size || (a.note.id < b.note.id ? -1 : 1));
  const main = all.slice(0, LAID_OUT);
  const room = 1 / Math.sqrt(main.length);
  const linked = main.map((a) => main.map((b) => a.near.has(b)));

  // Linked stars pull at each other and all others push away, in smaller and smaller steps.
  for (let step = 0.1; step > 0.002; step *= 0.96) {
    for (const star of main) star.dx = (0.5 - star.x) * 0.6, star.dy = (0.5 - star.y) * 0.6;
    main.forEach((a, i) => {
      for (let j = i + 1; j < main.length; j++) {
        const b = main[j], x = a.x - b.x, y = a.y - b.y, far = Math.sqrt(x * x + y * y) || 0.001;
        const force = (room * room * 0.5) / (far * far) - (linked[i][j] ? far / room : 0);
        a.dx += x * force, a.dy += y * force, b.dx -= x * force, b.dy -= y * force;
      }
    });
    for (const star of main) {
      const far = Math.hypot(star.dx, star.dy) || 1, go = Math.min(far, step) / far;
      star.x += star.dx * go, star.y += star.dy * go;
    }
  }
  for (const way of ["x", "y"]) {
    const from = Math.min(...main.map((star) => star[way])), size = Math.max(...main.map((star) => star[way])) - from;
    for (const star of main) star[way] = size ? (star[way] - from) / size : 0.5;
  }
  const by = new Map(); // of the stars that one of the dust is linked to, the first
  for (const star of main) for (const other of star.near) if (!by.has(other)) by.set(other, star);
  for (const star of all.slice(LAID_OUT)) {
    const to = by.get(star);
    const from = chance(star.note.id + "far"); // most lie close to the star they are linked to, some far away
    if (to) for (const way of ["x", "y"]) star[way] = to[way] + (star[way] - to[way]) * from;
  }
  return all;
}

function mount(el, props, minna) {
  const box = el.appendChild(document.createElement("div"));
  box.className = "constellation";
  box.role = "group";
  const svg = box.appendChild(document.createElementNS(SVG, "svg"));
  const [lines, dust, rays] = ["lines", "dust", "rays"].map((name) => {
    const path = svg.appendChild(document.createElementNS(SVG, "path"));
    path.setAttribute("class", "constellation-" + name);
    return path;
  });
  const buttons = new Map(); // by star; one of the dust gets its button when somebody comes to it
  let stars = [], key, lit;
  let home; // the star that Tab comes to
  let arrived = props.opened;

  const margin = () => Math.min(24, props.w / 9, props.h / 9);
  const px = (star) => margin() + star.x * (props.w - margin() * 2);
  const py = (star) => margin() + star.y * (props.h - margin() * 2);
  function radius(star) {
    const most = stars[0].near.size || 1;
    return (1.6 + Math.min(6.5, 2 * Math.sqrt(most)) * (star.near.size / most)) * Math.min(1, 0.5 + (props.w * props.h) / 200000);
  }
  const line = (a, b) => `M${px(a)} ${py(a)}L${px(b)} ${py(b)}`;
  const starOf = (button) => stars.find((star) => buttons.get(star) === button);

  function button(star) {
    let it = buttons.get(star);
    if (!it) {
      it = box.appendChild(document.createElement("button"));
      it.dataset.note = star.note.id;
      it.append(document.createElement("i"), document.createElement("span"));
      it.tabIndex = -1;
      buttons.set(star, it);
    }
    if (it.lastChild.textContent !== star.note.title) it.lastChild.textContent = star.note.title;
    it.style.left = px(star) + "px";
    it.style.top = py(star) + "px";
    it.style.setProperty("--r", radius(star) + "px");
    it.classList.toggle("constellation-left", px(star) > props.w * 0.6);
    return it;
  }

  function draw() {
    const { part } = props.sheet;
    const notes = part ? minna.notes.of(part) : minna.notes.all;
    const now = JSON.stringify(notes.map(({ id, near }) => [id, near]));
    const held = starOf(document.activeElement)?.note.id;
    if (now !== key) {
      key = now;
      stars = sky(notes);
      for (const it of buttons.values()) it.remove();
      buttons.clear();
    }
    const by = new Map(notes.map((note) => [note.id, note])); // a new title moves no star
    for (const star of stars) star.note = by.get(star.note.id);
    box.ariaLabel = `${notes.length} notes as stars`;
    box.dataset.empty = notes.length ? "" : "No stars yet. Every note will be one.";

    const large = stars.slice(0, Math.min(LAID_OUT, (props.w * props.h) / 2200)), shown = new Set(large);
    for (const [star, it] of buttons) if (!shown.has(star) && star.note.id !== held) it.remove(), buttons.delete(star);
    large.forEach(button);
    lines.setAttribute("d", large.flatMap((a) => [...a.near].filter((b) => shown.has(b) && a.note.id < b.note.id).map((b) => line(a, b))).join(""));
    lines.style.strokeWidth = 1 - large.length / 400;
    dust.setAttribute("d", stars.slice(large.length).map((star) => `M${px(star)} ${py(star)}h0`).join(""));
    show(large, "named", Math.max(1, (props.w * props.h) / 26000));

    home = stars.find((star) => star.note.id === (held ?? home?.note.id)) ?? stars[0];
    if (home) button(home).tabIndex = 0;
    if (home && (held || arrived)) button(home).focus({ preventScroll: true });
    if (home) arrived = false;
    light(starOf(document.activeElement));
  }

  // Shows some of the names, the first ones first, where no name lies on another name or on a star.
  function show(some, how, most = 20) {
    const edge = box.getBoundingClientRect();
    const taken = [...buttons.values()].map((it) => it.firstChild.getBoundingClientRect());
    const hit = (a, b) => a.left < b.right + 4 && b.left < a.right + 4 && a.top < b.bottom && b.top < a.bottom;
    for (const it of buttons.values()) it.classList.remove("constellation-" + how);
    let count = 0;
    for (const it of some.map((star) => buttons.get(star)).filter(Boolean)) {
      const a = it.lastChild.getBoundingClientRect();
      const outside = a.left < edge.left || a.right > edge.right;
      if (!it.matches(".constellation-lit") && (outside || taken.some((b) => hit(a, b)))) continue;
      it.classList.add("constellation-" + how);
      taken.push(a);
      if (++count >= most) break;
    }
  }

  // Lights one star, the lines from it and the stars they lead to.
  function light(star) {
    lit = star;
    const near = star ? [...star.near] : [];
    for (const it of buttons.values()) it.classList.remove("constellation-lit", "constellation-near");
    if (star) button(star).classList.add("constellation-lit");
    for (const other of near) buttons.get(other)?.classList.add("constellation-near");
    rays.setAttribute("d", near.map((other) => line(star, other)).join(""));
    show(star ? [star, ...near] : [], "told");
    box.classList.toggle("constellation-dim", !!star);
  }

  function nearest(far, least = Infinity) {
    let found;
    for (const star of stars) {
      const now = far(star);
      if (now < least) least = now, found = star;
    }
    return found;
  }
  function pointed(event) {
    const { left, top } = box.getBoundingClientRect();
    return starOf(event.target.closest("button")) ?? nearest((star) => Math.hypot(px(star) + left - event.clientX, py(star) + top - event.clientY), 28);
  }

  box.onpointermove = box.onpointerdown = (event) => {
    const star = pointed(event);
    if (star !== lit) light(star);
  };
  box.onpointerleave = () => light(starOf(document.activeElement));
  box.onclick = (event) => {
    const star = pointed(event);
    if (star) minna.run("open", star.note.id);
  };
  box.addEventListener("focusin", (event) => {
    button(home).tabIndex = -1;
    home = starOf(event.target);
    event.target.tabIndex = 0;
    light(home);
  });
  box.addEventListener("focusout", () => light());
  box.onkeydown = (event) => {
    const [x, y] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key] ?? [];
    if (x === undefined || event.altKey || event.ctrlKey) return;
    event.preventDefault();
    // The nearest star that way, where one that lies aside counts as farther off.
    const next = nearest((star) => {
      const along = (px(star) - px(home)) * x + (py(star) - py(home)) * y;
      const aside = Math.abs((px(star) - px(home)) * y + (py(star) - py(home)) * x);
      return along > 0 ? along + aside * 2 : Infinity;
    });
    if (next) button(next).focus();
  };

  const stop = minna.watch(() => [minna.notes.all, minna.notes.parts], draw);
  return {
    update(next) { props = next; arrived ||= next.opened; draw(); },
    stop() { stop(); box.remove(); },
  };
}

export function start(minna) {
  minna.add("form", { id: "constellation", title: "Constellation", least: [160, 120], fits: (notes) => notes.length > 2, mount: (el, props) => mount(el, props, minna) });
}
