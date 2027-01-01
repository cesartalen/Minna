// The notes as stars on a ball that one turns, drawn by WebGL. Each part is a cloud with a colour of its own, and linked notes have a line
// between them. Nothing is drawn while nothing moves. Where the stars are: see space.js.
import { around, facing, layOut, nearest, project, seenFrom, within } from "./space.js";

const make = (tag, name, text = "", more = {}) => Object.assign(document.createElement(tag), { className: name, textContent: text }, more);
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const HOME = { turn: 0.6, tilt: 0.35, far: 3 }, NEAR = 0.25, FAR = 5, NAMES = 12;

// `paint` has the colour, and how much of it is seen. What lies behind is paler.
const SHADERS = [`#version 300 es
uniform mat4 seen; uniform float far, dots; in vec3 at; in vec4 paint; in float size; out vec4 color;
void main() {
  gl_Position = seen * vec4(at, 1.0);
  float w = gl_Position.w;
  gl_PointSize = clamp(size * dots * 2.6 / max(w, 0.05), 1.5 * dots, 26.0 * dots);
  color = paint * mix(1.0, 0.2, clamp((w - far + 0.9) / 1.9, 0.0, 1.0));
}`, `#version 300 es
precision mediump float; uniform bool round_; in vec4 color; out vec4 dot_;
void main() {
  dot_ = color;
  if (round_) { float r = length(gl_PointCoord - 0.5) * 2.0; dot_ *= 1.0 - smoothstep(0.75, 1.0, r); }
}`];

/** What is on the graphics card. All of it is made anew when the card has lost it. */
function card(canvas) {
  const gl = canvas.getContext("webgl2", { antialias: true, powerPreference: "low-power" });
  if (!gl) return;
  const program = gl.createProgram();
  SHADERS.forEach((text, i) => {
    const shader = gl.createShader(i ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER);
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  });
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  const uniform = Object.fromEntries(["seen", "far", "dots", "round_"].map((name) => [name, gl.getUniformLocation(program, name)]));
  /** `parts`: [name, how many numbers for each] */
  const shape = (...parts) => {
    const all = gl.createVertexArray(), buffers = {};
    gl.bindVertexArray(all);
    for (const [name, many] of parts) {
      const where = gl.getAttribLocation(program, name);
      gl.bindBuffer(gl.ARRAY_BUFFER, (buffers[name] = gl.createBuffer()));
      gl.enableVertexAttribArray(where);
      gl.vertexAttribPointer(where, many, gl.FLOAT, false, 0, 0);
    }
    return { all, buffers, count: 0 };
  };
  const [stars, lines] = [shape(["at", 3], ["paint", 4], ["size", 1]), shape(["at", 3], ["paint", 4])];
  const put = (it, name, data) => (gl.bindBuffer(gl.ARRAY_BUFFER, it.buffers[name]), gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW));
  return {
    gl,
    fill(scene) {
      put(stars, "at", scene.at), put(stars, "paint", scene.paint), put(stars, "size", scene.size);
      put(lines, "at", scene.ends), put(lines, "paint", scene.linePaint);
      [stars.count, lines.count] = [scene.at.length / 3, scene.ends.length / 3];
    },
    draw(seen, far, dots) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniformMatrix4fv(uniform.seen, false, seen);
      gl.uniform1f(uniform.far, far);
      gl.uniform1f(uniform.dots, dots);
      for (const [it, how, round] of [[lines, gl.LINES, 0], [stars, gl.POINTS, 1]]) {
        if (!it.count) continue;
        gl.uniform1i(uniform.round_, round);
        gl.bindVertexArray(it.all);
        gl.drawArrays(how, 0, it.count);
      }
    },
  };
}

function mount(el, props, minna) {
  const box = el.appendChild(make("div", "sky", "", { tabIndex: 0, role: "application" }));
  const over = box.appendChild(make("div", "sky-names", "", { ariaHidden: "true" }));
  const ring = over.appendChild(make("i", "sky-ring"));
  const said = box.appendChild(make("p", "sky-said", "", { ariaLive: "polite" }));
  const away = box.appendChild(make("p", "sky-away", "", { hidden: true, role: "alert" }));
  const names = Array.from({ length: NAMES }, () => over.appendChild(make("span", "sky-name")));
  const one = over.appendChild(make("b", "sky-one"));

  let view = { ...HOME, ...minna.state.remembered["sky/view"] };
  let canvas, on; // `on`: what is on the card, undefined while it is lost
  let scene = { notes: [], at: new Float32Array(), part: [], middles: [], titles: [] };
  let index = new Map(), picked = "", over_ = -1;
  let [wide, high, frame, seen, goal, speed] = [0, 0, 0, false, undefined, undefined];

  // ------------------------------------------------------------------ what there is

  function gather() {
    const { part } = props.sheet, { notes } = minna;
    const parts = (part ? notes.parts.filter((p) => p.id === part) : notes.here).map((p) => ({ id: p.id, title: p.title, notes: notes.of(p.id) })).filter((p) => p.notes.length);
    if (!parts.length && !part && notes.all.length) parts.push({ id: "", title: "", notes: notes.all });
    scene = { ...layOut(parts), titles: parts.map((p) => p.title) };
    index = new Map(scene.notes.map((n, i) => [n.id, i]));
    if (!index.has(picked)) picked = "";
    over_ = -1;
    const pairs = [];
    scene.notes.forEach((n, i) => { for (const id of n.near) { const k = index.get(id); if (k !== undefined && k !== i) pairs.push(i, k); } });
    scene.pairs = pairs;
    scene.ends = new Float32Array(pairs.flatMap((i) => [...scene.at.subarray(i * 3, i * 3 + 3)]));
    scene.size = new Float32Array(scene.notes.map((n) => (scene.notes.length < 400 ? 5 : 3.2) + Math.min(5, Math.sqrt(n.words) / 7) + Math.min(3, n.near.length * 0.5)));
    box.ariaLabel = `Sky with ${scene.notes.length} notes. Arrows turn it, plus and minus go nearer and farther, Page Down goes from note to note, and Enter opens.`;
    paint();
  }
  function paint() {
    const { dark, pick } = minna.state, lit = pick && new Set(pick.notes);
    const colors = scene.titles.map((_, k) => rgb((225 + k * 137.5) % 360, dark ? 0.75 : 0.62, dark ? 0.72 : 0.42));
    const line = dark ? 0.75 : 0.35;
    const many = 0.4 * Math.min(1, Math.sqrt(400 / (scene.pairs.length || 1))); // lines that lie on each other hide the stars
    const strong = (i) => (!lit ? 1 : lit.has(scene.notes[i].id) ? 1 : 0.15);
    scene.paint = new Float32Array(scene.notes.flatMap((_, i) => { const a = strong(i); return [...colors[scene.part[i]].map((c) => c * a), a]; }));
    scene.linePaint = new Float32Array(scene.pairs.flatMap((i) => { const a = many * strong(i); return [line * a, line * a, line * a, a]; }));
    on?.fill(scene);
    draw();
  }

  // ------------------------------------------------------------------ the card

  /** A canvas of its own each time, since one whose card is lost for good never gets it back. */
  function begin() {
    canvas?.remove();
    on = undefined;
    canvas = make("canvas", "", "", { ariaHidden: "true" });
    canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault(); // then it may come back
      if (e.target !== canvas) return;
      on = undefined;
      gone("The picture was lost, since the graphics card had to let go of it.");
    });
    canvas.addEventListener("webglcontextrestored", (e) => e.target === canvas && ready());
    ready();
  }
  function ready() {
    try {
      on = card(canvas);
    } catch (e) {
      console.error(e);
    }
    if (!on) return gone("This computer cannot draw in 3D just now.");
    away.hidden = true;
    if (!canvas.isConnected) box.prepend(canvas);
    on.fill(scene);
    size();
  }
  function gone(why) {
    away.hidden = false;
    away.replaceChildren(why, " ", make("button", "link", "Draw it again", { onclick: () => (begin(), box.focus({ preventScroll: true })) }));
  }
  /** Not when the page has no more use for it, but now: a browser has room for only some sixteen. */
  const letGo = () => on?.gl.getExtension("WEBGL_lose_context")?.loseContext();

  // ------------------------------------------------------------------ drawing

  const dots = () => devicePixelRatio * (box.currentCSSZoom ?? 1);
  function size() {
    [wide, high] = [box.clientWidth, box.clientHeight];
    if (!wide || !high || !on) return;
    const by = Math.min(2, dots());
    [canvas.width, canvas.height] = [Math.round(wide * by), Math.round(high * by)];
    draw();
  }
  const draw = () => seen && (frame ||= requestAnimationFrame(show));
  let last = 0;
  function show(now) {
    frame = 0;
    const by = Math.min(50, now - last || 16);
    last = now;
    if (goal) {
      const part = calm.matches ? 1 : 1 - Math.exp(-by / 110);
      for (const k of ["turn", "tilt", "far"]) view[k] += ((goal[k] ?? view[k]) - view[k]) * part;
      if (["turn", "tilt", "far"].every((k) => Math.abs((goal[k] ?? view[k]) - view[k]) < 0.002)) (goal = undefined), keep();
    } else if (speed) {
      view.turn += speed[0] * by, (view.tilt = within(view.tilt + speed[1] * by, -1.5, 1.5));
      speed = speed.map((v) => v * Math.exp(-by / 260));
      if (Math.hypot(...speed) < 0.00003) (speed = undefined), keep();
    }
    if (!on || !wide) return;
    const m = seenFrom(view, wide, high);
    on.draw(m, view.far, Math.min(2, dots()));
    label(m);
    if (goal || speed) draw();
    else last = 0;
  }
  /** Names of the parts, or of the nearest notes when one is close. What would lie on another is left out. */
  function label(m) {
    const some = [], spot = (i) => project(m, scene.at[i * 3], scene.at[i * 3 + 1], scene.at[i * 3 + 2], wide, high);
    const is = over_ >= 0 ? over_ : (index.get(picked) ?? -1), at = is >= 0 && spot(is);
    ring.hidden = one.hidden = !at;
    if (at) {
      one.textContent = scene.notes[is].title.slice(0, 80);
      const long = Math.min(260, one.textContent.length * 8 + 16);
      put(one, at[0] + 14 + long > wide ? Math.max(4, at[0] - 14 - one.offsetWidth) : at[0] + 14, at[1]);
      ring.style.transform = `translate(${at[0]}px, ${at[1]}px)`;
      some.push([at[1], at[0], one.textContent.length * 8 + 20]);
    }
    const free = ([x, y], text) => x > 0 && x < wide - 30 && y > 8 && y < high - 8 && some.every(([b, a, long]) => Math.abs(y - b) > 18 || x > a + long || x + text.length * 7.5 + 16 < a);
    let n = 0;
    const tell = (p, text, strong) => { if (n === NAMES || !p || !free(p, text)) return; const it = names[n++]; it.textContent = text; it.classList.toggle("part", strong); it.hidden = false; put(it, p[0] + (strong ? 0 : 9), p[1]); some.push([p[1], p[0], text.length * 7.5 + 16]); };
    if (wide > 220) scene.middles.forEach(([x, y, z], k) => { const p = project(m, x * 1.2, y * 1.2, z * 1.2, wide, high); if (p && p[2] < view.far + 0.15) tell(p, scene.titles[k], true); });
    if (view.far < 2.1 && wide > 220) {
      const close = [];
      for (let i = 0; i < scene.notes.length; i++) { const p = i !== is && spot(i); if (p && p[2] < view.far && p[0] > 0 && p[1] > 0 && p[0] < wide && p[1] < high) close.push([p, i]); }
      for (const [p, i] of close.sort((a, b) => a[0][2] - b[0][2]).slice(0, 60)) tell(p, scene.notes[i].title.slice(0, 40), false);
    }
    for (const it of names.slice(n)) it.hidden = true;
  }
  const put = (it, x, y) => (it.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translateY(-50%)`);

  // ------------------------------------------------------------------ the hand and the keys

  let later;
  const keep = () => { clearTimeout(later); later = setTimeout(() => minna.remember("sky/view", { ...view }), 500); };
  /** To a view, gliding, or at once for who wants less motion. */
  function go(next) {
    speed = undefined;
    const from = goal ?? view;
    goal = { ...from, ...next };
    goal.tilt = within(goal.tilt, -1.5, 1.5);
    goal.far = within(goal.far, NEAR, FAR);
    draw();
  }
  const where = (e) => { const r = box.getBoundingClientRect(), by = r.width / box.offsetWidth || 1; return [(e.clientX - r.left) / by, (e.clientY - r.top) / by]; };
  const hit = (p, e) => (on ? nearest(seenFrom(view, wide, high), scene.at, ...p, wide, high, e.pointerType === "touch" ? 24 : 12) : -1);
  function choose(i) {
    picked = scene.notes[i].id;
    go({ turn: around(view.turn, facing(...scene.at.subarray(i * 3, i * 3 + 3)).turn), tilt: facing(...scene.at.subarray(i * 3, i * 3 + 3)).tilt, far: within(view.far, 1.6, 2.4) }); // from outside, or it would be behind one
    said.textContent = `${scene.notes[i].title}, ${scene.titles[scene.part[i]]}, ${i + 1} of ${scene.notes.length}`;
  }

  const down = new Map(); // fingers: where they are
  let press; // { id, i, from, far, at }: which star it went down on is decided then
  box.onpointerdown = (e) => {
    if (e.button || e.target.closest("button")) return;
    e.preventDefault(); // or Minna would pull something
    box.focus({ preventScroll: true });
    box.setPointerCapture(e.pointerId);
    const p = where(e), i = hit(p, e);
    down.set(e.pointerId, p);
    goal = speed = undefined;
    press = down.size === 1 ? { note: scene.notes[i]?.id, from: p, time: e.timeStamp } : undefined;
  };
  box.onpointermove = (e) => {
    const p = where(e), was = down.get(e.pointerId);
    if (!was) {
      const i = hit(p, e);
      box.classList.toggle("star", i >= 0);
      if (i !== over_) (over_ = i), draw();
      return;
    }
    if (down.size === 2) {
      const other = [...down].find(([id]) => id !== e.pointerId)[1], far = (q) => Math.hypot(q[0] - other[0], q[1] - other[1]) || 1;
      view.far = within((view.far * far(was)) / far(p), NEAR, FAR);
    } else if (press && !press.moved && Math.hypot(p[0] - press.from[0], p[1] - press.from[1]) < 5) return;
    else {
      const by = (Math.max(0.15, view.far - 0.9) * 1.1) / Math.min(wide, high), step = [(p[0] - was[0]) * by, (p[1] - was[1]) * by];
      view.turn += step[0];
      view.tilt = within(view.tilt + step[1], -1.5, 1.5);
      if (press) (press.moved = true), (press.speed = step.map((v) => v / Math.max(8, e.timeStamp - press.time))), (press.time = e.timeStamp);
    }
    down.set(e.pointerId, p);
    over_ = -1;
    draw();
  };
  box.onpointerup = box.onpointercancel = (e) => {
    if (!down.delete(e.pointerId) || down.size) return;
    const it = press;
    press = undefined;
    if (e.type === "pointercancel") return keep();
    if (it?.moved) {
      if (!calm.matches && e.timeStamp - it.time < 60) speed = it.speed;
      draw();
      keep();
    } else if (it?.note) (picked = it.note), draw(), minna.run("open", it.note);
    else keep();
  };
  box.onpointerleave = () => { if (over_ >= 0) (over_ = -1), draw(); };
  box.addEventListener("wheel", (e) => {
    e.preventDefault();
    goal = speed = undefined;
    view.far = within(view.far * Math.exp((e.deltaY * (e.deltaMode ? 24 : 1)) / 700), NEAR, FAR);
    draw();
    keep();
  }, { passive: false });
  box.onkeydown = (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.target !== box) return;
    const by = 0.25 * Math.min(1, view.far - 0.1), now = goal ?? view, n = scene.notes.length, i = index.get(picked) ?? -1;
    const run = {
      ArrowLeft: () => go({ turn: now.turn + by }), ArrowRight: () => go({ turn: now.turn - by }), ArrowUp: () => go({ tilt: now.tilt + by }), ArrowDown: () => go({ tilt: now.tilt - by }),
      "+": () => go({ far: now.far / 1.25 }), "=": () => go({ far: now.far / 1.25 }), "-": () => go({ far: now.far * 1.25 }), Home: () => go({ ...HOME, turn: around(view.turn, HOME.turn) }), 0: () => go({ ...HOME, turn: around(view.turn, HOME.turn) }),
      PageDown: () => n && choose((i + 1) % n), PageUp: () => n && choose(i < 0 ? n - 1 : (i - 1 + n) % n), Enter: () => i >= 0 && minna.run("open", picked),
    }[e.key];
    if (!run) return;
    e.preventDefault();
    run();
  };

  // ------------------------------------------------------------------ from the beginning to the end

  const eye = new IntersectionObserver(([it]) => {
    seen = it.isIntersecting;
    if (!seen) return void (cancelAnimationFrame(frame), (frame = 0));
    if (canvas && on) size();
    else begin(); // the first time, or it was lost while nobody looked
  });
  eye.observe(box);
  const sized = new ResizeObserver(size);
  sized.observe(box);
  const stops = [
    minna.watch(() => [minna.notes.all, minna.notes.here, minna.notes.parts], gather),
    minna.watch(() => [minna.state.dark, minna.state.pick], () => scene.pairs && paint()),
  ];
  if (props.opened) box.focus({ preventScroll: true });
  return {
    update(next) {
      const other = next.sheet.part !== props.sheet.part;
      props = next;
      if (next.opened) box.focus({ preventScroll: true });
      if (other) gather();
    },
    stop() {
      stops.forEach((stop) => stop());
      eye.disconnect();
      sized.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(later);
      canvas = undefined; // what is told of it from now on is not heard
      letGo();
      box.remove();
    },
  };
}

function rgb(hue, much, light) {
  const a = much * Math.min(light, 1 - light);
  return [0, 8, 4].map((n) => { const k = (n + hue / 30) % 12; return light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); });
}

export function start(minna) {
  minna.add("form", { id: "sky", title: "Sky in 3D", least: [220, 200], fits: (notes) => notes.length > 4, mount: (el, props) => mount(el, props, minna) });
  minna.add("command", { id: "sky", title: "Sky in 3D", run: () => minna.go("form:sky") });
}
