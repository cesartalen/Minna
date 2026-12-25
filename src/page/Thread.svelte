<script lang="ts">
  import { untrack } from "svelte";
  import { app, openPage } from "../state.svelte.ts";
  import { lits, whereIs } from "./answers.ts";
  import { drag } from "./drag.svelte.ts";
  import { calm, narrow } from "./open.svelte.ts";
  import { bend, routes } from "./thread.ts";
  import { clamp, leaves, type Rect } from "./tree.ts";

  /**
   * From what is chosen to one match in each of the other sheets: along the seams between them or, with `loose`, straight
   * through the air. The first child of a positioned box; `rects` say where the sheets lie in it, by leaf id, in its pixels.
   */
  let { rects, loose = false }: { rects: Record<string, Rect>; loose?: boolean } = $props();
  type Point = [number, number];
  interface Line { d: string; end?: Point; strong?: boolean }
  let lines = $state.raw<Line[]>([]);
  let svg: SVGSVGElement;

  /** What was pressed to choose it. */
  let source: Element | null = null;

  function draw() {
    const { pick } = app;
    const box = svg.parentElement!;
    const home = pick?.from && leaves(openPage().root).find((l) => l.tabs.some((s) => s.id === pick.from))?.id;
    if (!pick || !home || !rects[home] || narrow.current || drag.held) return void (lines = []);
    const frame = (id: string) => box.querySelector<HTMLElement>(`[data-leaf="${CSS.escape(id)}"]`);
    const own = frame(home);
    if (!own) return;
    const zero = box.getBoundingClientRect();
    const [left, top] = [zero.left - box.scrollLeft, zero.top - box.scrollTop];
    /** Where a line can leave or enter a sheet without crossing its text, and what it ends at. */
    const edge = (r: Rect, e: Element | null): { at: Point; to?: Point } => {
      const b = e?.getBoundingClientRect();
      if (!b) return { at: [r.x, r.y + 20] };
      const [x, X] = [b.left - left, b.right - left];
      const y = Math.round(clamp(b.top - top + Math.min(b.height / 2, 18), r.y + 6, r.y + r.h - 6));
      if (x - r.x < 52) return { at: [r.x, y], to: [Math.max(x - 5, r.x + 7), y] };
      if (r.x + r.w - X < 40) return { at: [r.x + r.w + 1, y], to: [Math.min(X + 5, r.x + r.w - 7), y] };
      // From a line of time it goes straight up or down, since along the line it would look like a time.
      const axis = e!.closest(".axis")?.getBoundingClientRect();
      if (axis) {
        const [at, to] = [Math.round((x + X) / 2), Math.round(axis.top - top + 1)];
        return { at: [at, to < r.y + r.h / 2 ? r.y : r.y + r.h + 1], to: [at, to] };
      }
      return { at: [r.x, y] };
    };
    if (!source?.isConnected || !own.contains(source)) source = own.querySelector(`[data-note="${CSS.escape(pick.notes[0] ?? "")}"]`);
    const from = edge(rects[home], source);
    const strong = (section: Element) => !!section.querySelector("[data-panel]");
    const ends = Object.entries(rects).flatMap(([id, r]) => {
      const section = id !== home && r.h > 60 && frame(id);
      const body = section && section.querySelector(".body");
      const e = body && lits(body).find((e) => !whereIs(e, body));
      return e ? [{ ...edge(r, e), r, strong: strong(section) }] : [];
    });
    const width = Math.max(box.clientWidth, ...Object.values(rects).map((r) => r.x + r.w));
    const near = ([x, y]: Point): Point => [clamp(x - 0.5, 1, width - 1), Math.max(1, y - 0.5)];
    if (loose) {
      const a = rects[home];
      lines = ends.map((e) => {
        const b = e.r;
        const right = b.x > a.x + a.w - 30;
        const side = right || b.x + b.w < a.x + 30;
        const below = b.y > a.y;
        const end = (r: Rect, { at, to = at }: typeof from, right: boolean, below: boolean): Point => (side ? [right ? r.x + r.w : r.x, to[1]] : [r.x + r.w / 2, below ? r.y + r.h : r.y]);
        const [p, q] = [end(a, from, right, below), end(b, e, !right, !below)];
        const k = Math.max(30, Math.abs(q[0] - p[0]) / 2) * (right ? 1 : -1);
        return { d: side ? `M${p}C${p[0] + k} ${p[1]} ${q[0] - k} ${q[1]} ${q}` : `M${p}L${q}`, end: q };
      });
      return;
    }
    const ways = routes(Object.values(rects), from.at, ends.map((e) => e.at));
    lines = [
      ...(ends.length ? [from.to ? { d: `M${from.to}L${near(from.at)}`, end: from.to, strong: strong(own) } : { d: "", end: near(from.at) }] : []),
      ...ways.flatMap((way, i): Line[] => {
        const { at, to, strong } = ends[i]!;
        if (!way) return [];
        const along = { d: bend(way.map(near)) };
        return to ? [along, { d: `M${near(at)}L${to}`, end: to, strong }] : [{ ...along, end: near(at) }];
      }),
    ];
  }

  // Drawn when the sheets have come to rest.
  $effect(() => {
    void [rects, loose, app.pick, drag.held, narrow.current];
    untrack(() => (lines = []));
    if (!app.pick) return;
    const timer = setTimeout(draw, calm.current ? 130 : 350);
    return () => clearTimeout(timer);
  });
  $effect(() => {
    if (app.pick) source = document.activeElement;
  });
  // It follows what is scrolled, in the sheets and in the page.
  $effect(() => {
    let frame = 0;
    const box = svg.parentElement!;
    const onscroll = () => {
      if (lines.length) frame ||= requestAnimationFrame(() => { frame = 0; draw(); });
    };
    box.addEventListener("scroll", onscroll, { capture: true, passive: true });
    return () => {
      box.removeEventListener("scroll", onscroll, true);
      cancelAnimationFrame(frame);
    };
  });
</script>

<svg bind:this={svg} class={{ loose }} aria-hidden="true">
  {#key app.pick}
    {#each lines as { d, end, strong }, i (i)}
      <path pathLength="1" class={{ strong }} {d} />
      {#if end}<circle class={{ strong }} cx={end[0]} cy={end[1]} r="4" />{/if}
    {/each}
  {/key}
</svg>

<style>
  svg { position: absolute; left: 0; top: 0; z-index: 3; width: 1px; height: 1px; pointer-events: none; overflow: visible; stroke: var(--blue); stroke-width: 2.5; }
  .loose { z-index: 0; }
  circle { fill: var(--blue); stroke: var(--bg); stroke-width: 1.5; }
  .strong { stroke: #fff; }
  circle.strong { fill: #fff; stroke: none; }
  @media (prefers-reduced-motion: no-preference) {
    path { stroke-dasharray: 1; animation: pull .45s var(--ease); }
    circle { animation: born .2s .3s backwards; }
  }
  @keyframes pull { from { stroke-dashoffset: 1; } }
  @keyframes born { from { opacity: 0; } }
</style>
