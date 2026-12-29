// The sky in 3D: where the stars are, and that one sees and presses them there.
import assert from "node:assert/strict";
import { test } from "node:test";
import { around, facing, layOut, nearest, project, seenFrom, spread } from "../../examples/sky/space.js";

const notes = (name, n) => Array.from({ length: n }, (_, i) => ({ id: `${name}/${i}` }));

test("the same notes give the same sky, near their part, and each lies there once", () => {
  const parts = [{ id: "a", notes: notes("a", 300) }, { id: "b", notes: notes("b", 20) }, { id: "c", notes: [...notes("a", 5), ...notes("c", 5)] }];
  const one = layOut(parts), two = layOut(parts);
  assert.deepEqual(one.at, two.at);
  assert.equal(one.notes.length, 325);
  assert.equal(one.at.length, 975);
  for (let i = 0; i < 325; i++) {
    const p = [...one.at.slice(i * 3, i * 3 + 3)], far = Math.hypot(...p), [x, y, z] = one.middles[one.part[i]];
    assert.ok(far > 0.87 && far < 1.13 && p.every(Number.isFinite));
    assert.ok((p[0] * x + p[1] * y + p[2] * z) / far > 0.65, `${i} is near its part`);
  }
  assert.deepEqual(layOut([]).notes, []);
  assert.ok(spread(1).flat().every(Number.isFinite));
});

test("what one turns to is in the middle and in front, and is found by a press", () => {
  const { at } = layOut([{ id: "a", notes: notes("a", 200) }]);
  for (const i of [0, 57, 199]) {
    const p = [...at.slice(i * 3, i * 3 + 3)], m = seenFrom({ ...facing(...p), far: 3 }, 800, 500), [x, y, w] = project(m, ...p, 800, 500);
    assert.ok(Math.abs(x - 400) < 0.01 && Math.abs(y - 250) < 0.01, `${x} ${y}`);
    assert.ok(Math.abs(w - (3 - Math.hypot(...p))) < 1e-5);
    assert.equal(nearest(m, at.slice(i * 3, i * 3 + 3), 405, 250, 800, 500, 10), 0);
    assert.equal(nearest(m, at.slice(i * 3, i * 3 + 3), 440, 250, 800, 500, 10), -1);
  }
  const behind = seenFrom({ turn: 0, tilt: 0, far: 0.5 }, 800, 500);
  assert.equal(project(behind, 0, 0, 1, 800, 500), undefined);
  assert.ok(Math.abs(around(3, -3) - (2 * Math.PI - 3)) < 1e-9);
  assert.ok(Math.abs(around(0.1, 0.2) - 0.2) < 1e-9);
});
