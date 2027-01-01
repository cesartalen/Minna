import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./load.mjs";

const wall = await load("wall/wall.ts");
const { ALL, GAP, MARGIN, TAB } = wall;
const place = (x, y, w = 300, h = 200, z = 1) => ({ x, y, w, h, z });
const rect = ({ x, y, w, h }) => ({ x, y, w, h });
const free = (at, areas = []) => ({ at, areas });
const area = (id, x, y, w, h, has = []) => ({ id, name: id, x, y, w, h, has });
const over = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);

test("zooming keeps what lies under the pointer, and stops at the ends", () => {
  let view = { x: 120, y: -40, zoom: 1 };
  const under = (v) => [v.x + 700 / v.zoom, v.y + 300 / v.zoom];
  const before = under(view);
  for (const to of [0.7, 0.31, 1.8, 0.5]) {
    view = wall.zoomed(view, to, [700, 300]);
    under(view).forEach((v, i) => near(v, before[i]));
  }
  assert.equal(wall.zoomed(view, 90, [0, 0]).zoom, 2);
  assert.equal(wall.zoomed(view, 0, [0, 0]).zoom, 0.05);
});

test("what fits is centred, what does not stops at its edges", () => {
  const all = { x: 100, y: 100, w: 400, h: 2000 };
  const v = wall.centred({ x: 9000, y: 9000, zoom: 1 }, all, [1000, 800]);
  assert.equal(v.x, 100 - 300);
  assert.equal(v.y, 2100 + MARGIN - 800);
  assert.equal(wall.centred({ x: 9, y: 9, zoom: 1 }, null, [1000, 800]).x, 9);
  const free = wall.held({ x: -400, y: 500, zoom: 1 }, all, [1000, 800]);
  assert.deepEqual([free.x, free.y], [-400, 500], "a view where all is in sight is left alone");
});

test("see all shows all, and never larger than full size", () => {
  const all = { x: -500, y: 40, w: 4000, h: 900 };
  const v = wall.seeAll(all, [1000, 700]);
  assert.ok(v.x <= all.x && v.x + 1000 / v.zoom >= all.x + all.w && v.y <= all.y && v.y + 700 / v.zoom >= all.y + all.h);
  assert.equal(wall.seeAll({ x: 0, y: 0, w: 100, h: 100 }, [1000, 700]).zoom, 1);
});

test("a view moves no more than it must to show something", () => {
  const v = { x: 0, y: 0, zoom: 1 };
  assert.deepEqual(wall.shows(v, place(100, 100), [1000, 700]), v);
  assert.deepEqual(wall.shows(v, place(900, 100), [1000, 700]), { x: 1200 + MARGIN - 1000, y: 0, zoom: 1 });
  assert.equal(wall.shows(v, place(300, 0, 5000, 200), [1000, 700]).x, 300 - MARGIN, "too large: its corner");
});

test("what is new is seen with a piece of what is nearest, but not from very far away", () => {
  const r = { x: 2000, y: 0, w: 400, h: 300 };
  assert.deepEqual(wall.near(r, [place(0, 0, 500, 300), place(700, 0, 400, 300)]), { x: 900, y: 0, w: 1500, h: 300 });
  assert.deepEqual(wall.near(r, [place(-90_000, 0)]), { x: 800, y: 0, w: 1600, h: 300 });
  assert.deepEqual(wall.near(r, []), r);
});

test("the wall begins as the tidy page, floated apart", () => {
  const leaf = (id) => ({ t: "leaf", id, on: 0, tabs: [] });
  const at = wall.first({ t: "row", size: [0.5, 0.5], kids: [leaf("a"), { t: "col", size: [0.5, 0.5], kids: [leaf("b"), leaf("c")] }] }, [1000, 700]);
  assert.equal(at.b.x - at.a.x - at.a.w, GAP);
  assert.equal(at.c.y - at.b.y - at.b.h, GAP);
  assert.equal(at.a.x, GAP);
  assert.equal(at.b.x + at.b.w, 1000 - GAP);
  assert.equal(at.a.h, 700 - 2 * GAP);
  assert.deepEqual(wall.first(null, [1000, 700]), {});
});

test("a new sheet lands in the middle if it is free, else in line beside something", () => {
  const seen = { x: 0, y: 0, w: 1000, h: 700 };
  assert.deepEqual(wall.spot(free({}), [400, 300], seen), { x: 300, y: 200, w: 400, h: 300 });
  const at = { a: place(100, 50, 400, 600), b: place(516, 50, 400, 300) };
  assert.deepEqual(wall.spot(free(at), [400, 300], seen), { x: 516, y: 366, w: 400, h: 300 });
  for (let n = 0; n < 30; n++) {
    const r = wall.spot(free(at, [area("k", 0, 900, 500, 500)]), [400, 320], seen);
    for (const p of [...Object.values(at), { x: 0, y: 900 - TAB, w: 500, h: 500 + TAB }]) assert.ok(!over(r, p));
    at[`n${n}`] = { ...r, z: 1 };
  }
});

test("what comes from a sheet in a frame lies close to it in the frame, which grows when it is full and pushes nothing together", () => {
  // Room in it: beside the page, and the frame is as it was.
  const roomy = free({ page: place(24, 24, 400, 300) }, [area("k", 0, 0, 1300, 800, ["page"])]);
  assert.deepEqual(wall.spotIn(roomy, "k", [400, 300], roomy.at.page), { x: 24, y: 340, w: 400, h: 300 });
  // Full, with another frame close by and a loose sheet: six more come, one after another.
  let f = free({ page: place(24, 24, 400, 300), a: place(440, 24, 400, 300), far: place(1000, 100, 300, 200), loose: place(0, 420, 300, 200) }, [area("k", 0, 0, 864, 348, ["page", "a"]), area("m", 976, 76, 348, 248, ["far"])]);
  const page = rect(f.at.page);
  for (let n = 0; n < 6; n++) {
    const was = f.areas.find((a) => a.id === "k");
    f = wall.parted(wall.put(f, { [`n${n}`]: wall.spotIn(f, "k", [400, 300], f.at.page) }, "k"), "k", was);
    const [k, m] = f.areas, all = Object.entries(f.at);
    assert.deepEqual(rect(f.at.page), page, "the page that is read does not move");
    assert.equal(k.has.length, 3 + n);
    for (const id of k.has) { const p = f.at[id]; assert.ok(p.x >= k.x && p.y >= k.y && p.x + p.w <= k.x + k.w && p.y + p.h <= k.y + k.h, id); }
    all.forEach(([, a], i) => all.slice(i + 1).forEach(([, b]) => assert.ok(!over(a, b), `${n}`)));
    assert.ok(!over(k, m) && !over(k, f.at.loose));
  }
  const far = (id) => Math.hypot(f.at[id].x - page.x, f.at[id].y - page.y);
  assert.ok(far("n0") < 500 && Math.max(...["n1", "n2", "n3"].map(far)) < 1000, "close to it");
});

test("the frame that is looked at has more than half of what is seen", () => {
  const some = [area("k", 0, 0, 1000, 800), area("m", 1100, 0, 1000, 800)];
  assert.equal(wall.areaSeen(some, { x: 100, y: 0, w: 900, h: 700 })?.id, "k");
  assert.equal(wall.areaSeen(some, { x: 900, y: 0, w: 1100, h: 700 })?.id, "m");
  assert.equal(wall.areaSeen(some, { x: 0, y: 0, w: 4000, h: 3000 }), undefined);
});

test("a sheet joins an area only when it is put down in it", () => {
  let f = free({ a: place(50, 80), b: place(900, 80) }, [area("k", 0, 50, 500, 400, ["a"])]);
  f = wall.moveArea(f, "k", 850, 0);
  assert.deepEqual(rect(f.at.a), rect(place(900, 80)));
  assert.deepEqual([f.areas[0].has, f.at.b.x], [["a"], 900], "what it lands on is not taken along");
  f = wall.put(f, { b: place(1000, 200) });
  assert.deepEqual(f.areas[0].has, ["a", "b"]);
  f = wall.moveArea(f, "k", -850, 0);
  assert.deepEqual([f.at.a.x, f.at.b.x], [50, 150]);
  f = wall.put(f, { a: place(900, 900) });
  assert.deepEqual(f.areas[0].has, ["b"]);
});

test("a frame always shows around what is in it", () => {
  let f = wall.frame(free({ a: place(0, 0), b: place(310, 0), c: place(2000, 0) }), "k", { x: 100, y: 50, w: 400, h: 100 });
  const [k] = f.areas;
  assert.deepEqual(k.has, ["a", "b"]);
  assert.deepEqual(rect(k), wall.grown({ x: 0, y: 0, w: 610, h: 200 }, MARGIN));
  f = wall.put(f, { b: place(400, 60) });
  assert.deepEqual(rect(f.areas[0]), { x: -MARGIN, y: -MARGIN, w: 700 + 2 * MARGIN, h: 260 + 2 * MARGIN });
  f = wall.sizeArea(f, "k", 10, 10);
  assert.equal(f.areas[0].w, 700 + 2 * MARGIN);
  f = wall.put(wall.frame(f, "l", { x: 390, y: 50, w: 340, h: 240 }), {});
  assert.deepEqual(f.areas.map((a) => a.has), [["a"], ["b"]], "what a new frame is pulled around belongs to it");
  assert.deepEqual(wall.put(f, { a: place(420, 70) }).areas.map((a) => a.has), [["a"], ["b"]], "still in its own, though another lies on top");
});

test("what is put down lies on top, and what is gone is forgotten", () => {
  const f = wall.put(free({ a: place(0, 0, 300, 200, 7), b: place(0, 0, 300, 200, 3) }, [area("k", 5000, 0, 300, 300, ["gone"])]), { b: place(10, 10) });
  assert.ok(f.at.b.z > f.at.a.z);
  assert.deepEqual(wall.kept(f, new Set(["a"])), free({ a: f.at.a }, [area("k", 5000, 0, 300, 300, [])]));
});

test("pulling an edge moves only that edge, and stops at the least size", () => {
  const r = { x: 100, y: 100, w: 300, h: 200 };
  assert.deepEqual(wall.pulled(r, ALL, 5, -7), { ...r, x: 105, y: 93 });
  assert.deepEqual(wall.pulled(r, { right: true }, 50, 50), { ...r, w: 350 });
  assert.deepEqual(wall.pulled(r, { left: true, top: true }, 9000, -10), { x: 220, y: 90, w: 180, h: 210 });
  assert.deepEqual(wall.pulled(r, { right: true, bottom: true }, -9000, -9000), { ...r, w: 180, h: 120 });
});

test("edges hold on to the nearest line, and the guide reaches just between the two", () => {
  const o = { x: 0, y: 0, w: 300, h: 200 };
  const at = (r, sides = ALL) => wall.snap(r, [o, { x: 5000, y: 5000, w: 1, h: 1 }], sides, 6);
  const beside = at({ x: 312, y: 3, w: 200, h: 200 });
  assert.deepEqual(beside.r, { x: 316, y: 0, w: 200, h: 200 });
  assert.deepEqual(beside.guides.find((g) => g.axis === "y"), { axis: "y", at: 0, from: 0, to: 516 });
  assert.deepEqual(at({ x: 340, y: 40, w: 200, h: 200 }), { r: { x: 340, y: 40, w: 200, h: 200 }, guides: [] });
  assert.deepEqual(at({ x: 2, y: 300, w: 295, h: 200 }, { right: true }).r, { x: 2, y: 300, w: 298, h: 200 }, "only the pulled edge");
});

test("a new frame gets room, and nothing that was apart comes together", () => {
  const f = wall.parted(wall.frame(free({ news: place(0, 0, 700, 800), italian: place(716, 0, 460, 280), house: place(716, 296, 460, 230), rest: place(716, 542, 460, 258) }), "a", { x: 700, y: 290, w: 500, h: 540 }), "a");
  const [a] = f.areas;
  assert.deepEqual([a.x - f.at.news.x - 700, wall.whole(a).y - f.at.italian.y - 280], [GAP, GAP]);
  assert.deepEqual(rect(f.at.house), { x: 716, y: 296, w: 460, h: 230 });
  let seed = 3;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 200; round++) {
    const cells = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`s${i}`, place((i % 4) * 340 + random(30), Math.floor(i / 4) * 240 + random(30))]));
    let g = free(cells);
    for (const id of ["a", "b"]) g = wall.parted(wall.frame(g, id, { x: random(900), y: random(600), w: 250 + random(500), h: 200 + random(400) }), id);
    const all = Object.values(g.at);
    all.forEach((p, i) => all.slice(i + 1).forEach((q) => assert.ok(!over(p, q), `round ${round}`)));
  }
});

test("tidying up lines things up where they are, and changes nothing the second time", () => {
  const f = wall.straighten(free({ a: place(10, 5, 400, 610), b: place(431, 0, 300, 290), c: place(440, 320, 310, 300) }));
  const { a, b, c } = f.at;
  assert.deepEqual([a.y, b.x], [b.y, c.x]);
  assert.deepEqual([b.x - a.x - a.w, c.y - b.y - b.h], [GAP, GAP]);
  assert.deepEqual([a.w, a.h, b.w, b.h, c.w, c.h], [400, 610, 300, 290, 310, 300], "sizes are kept");
  assert.deepEqual(wall.straighten(f), f);
});

test("a grid that is a little off is exactly in line afterwards, and what lies far away stays there", () => {
  let seed = 3;
  const off = (by) => ((seed = (seed * 48271) % 2147483647) % (2 * by + 1)) - by;
  for (let round = 0; round < 300; round++)
    for (const [cols, rows, by] of [[3, 3, 6], [5, 4, 15]]) {
      const at = {};
      for (let i = 0; i < cols * rows; i++) at[i] = place((i % cols) * 420 + off(by), Math.floor(i / cols) * 340 + off(by), 400, 320);
      at.far = place(6000, 4000, 400, 320);
      const now = wall.straighten(free(at)).at;
      for (let i = 0; i < cols * rows; i++) {
        assert.equal(now[i].x, now[i % cols].x);
        assert.equal(now[i].y, now[i - (i % cols)].y);
        assert.ok(Math.abs(now[i].x - at[i].x) < 80 && Math.abs(now[i].y - at[i].y) < 80);
      }
      assert.deepEqual([now.far.x, now.far.y], [6000, 4000]);
    }
});

test("whatever the wall looks like, tidying leaves nothing on top of anything and every sheet in its own area", () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 200; round++) {
    const at = Object.fromEntries(Array.from({ length: 1 + random(12) }, (_, i) => [`s${i}`, place(random(3000), random(2000), 180 + random(600), 120 + random(500))]));
    let f = free(at);
    for (let i = 0; i < random(4); i++) f = wall.frame(f, `k${i}`, { x: random(2500), y: random(1500), w: 300 + random(900), h: 300 + random(700) });
    const { at: now, areas } = wall.straighten(f);
    assert.deepEqual(wall.straighten({ at: now, areas }), { at: now, areas }, `round ${round}: pressed again`);
    for (const [id, p] of Object.entries(now)) assert.deepEqual([p.w, p.h], [f.at[id].w, f.at[id].h], `round ${round}: ${id} keeps its size`);
    const sheets = Object.values(now);
    sheets.forEach((p, i) => sheets.slice(i + 1).forEach((q) => assert.ok(!over(p, q), `round ${round}`)));
    areas.forEach((a, i) => areas.slice(i + 1).forEach((b) => assert.ok(!over(wall.whole(a), wall.whole(b)), `round ${round}`)));
    for (const a of areas)
      for (const [id, p] of Object.entries(now)) {
        const inside = p.x >= a.x + MARGIN - 1 && p.y >= a.y + MARGIN - 1 && p.x + p.w <= a.x + a.w - MARGIN + 1 && p.y + p.h <= a.y + a.h - MARGIN + 1;
        assert.ok(a.has.includes(id) ? inside : !over(p, wall.whole(a)), `round ${round}: ${id} and ${a.id}`);
      }
  }
});

test("a note begun in a place belongs there, however small the place is", () => {
  const f = wall.frame(free({}), "small", { x: 0, y: 0, w: 200, h: 140 });
  const now = wall.put(f, { n: { x: 150, y: 100, w: 400, h: 340 } }, "small");
  assert.deepEqual(now.areas[0].has, ["n"]);
  assert.ok(now.areas[0].w >= 550 + MARGIN);
});

test("what lies on top is counted from 1 again before it reaches the names", () => {
  let f = free({ a: place(0, 0, 200, 200), b: place(300, 0, 200, 200), c: place(600, 0, 200, 200) });
  for (let i = 0; i < 2500; i++) f = i % 2 ? wall.raise(f, "a") : wall.put(f, { b: f.at.b });
  assert.ok(f.at.a.z < 1010 && f.at.a.z > f.at.b.z && f.at.b.z > f.at.c.z);
});

test("a new sheet stays in sight if it can", () => {
  const f = free({ a: place(372, 134, 460, 520) });
  const at = wall.spot(f, [400, 320], { x: 0, y: 0, w: 1205, h: 788 });
  assert.deepEqual([at.x, at.y], [372 + 460 + GAP, 134]);
});

test("several move together: what is in a place that goes along stays in it, the others join or leave", () => {
  const was = free({ a: place(0, 0), b: place(24, 624, 300, 200, 2), c: place(2000, 0, 300, 200, 3) }, [area("in", 0, 600, 400, 300, ["b"]), area("far", 1000, 600, 500, 400)]);
  const now = wall.moveAll(was, new Set(["a", "in", "b"]), 1050, 700);
  assert.deepEqual([rect(now.at.a), rect(now.at.b), rect(now.at.c)], [rect(place(1050, 700)), rect(place(1074, 1324)), rect(place(2000, 0))]);
  assert.deepEqual(now.areas.map((x) => x.has), [["b"], ["a"]]);
  assert.deepEqual([now.areas[0].x, now.areas[0].y], [1050, 1300]);
  assert.deepEqual(wall.moveAll(now, new Set(["a"]), -1050, -700).areas[1].has, []);
});

test("a frame chooses the sheets it touches, and a place only when it is all around it", () => {
  const all = free({ a: place(0, 0), b: place(400, 0) }, [area("p", -24, -24, 760, 260, ["a", "b"])]);
  assert.deepEqual(wall.caught(all, { x: 250, y: 50, w: 100, h: 10 }), ["a"]);
  assert.deepEqual(wall.caught(all, { x: 300, y: 0, w: 100, h: 200 }), []);
  assert.deepEqual(wall.caught(all, { x: -30, y: -30, w: 800, h: 300 }), ["a", "b", "p"]);
});
