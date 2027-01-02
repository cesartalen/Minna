<script module lang="ts">
  /** The text somebody wrote in last. */
  let hand: HTMLElement | undefined;
  /** What the page gave the focus to by itself, such as the next heading when a sheet was closed. Nobody chose to go there. */
  let given = new WeakSet<EventTarget>(); // so that a sheet that is gone can be forgotten
  let moves = false;
  let pressed: Node | null = null;
  /** The person has pressed something else since the hand was in the text. */
  let left = false;
  addEventListener("pointerdown", (e) => ((moves = false), (left = !hand?.contains(e.target as Node)), (pressed = e.target as Node)), true);
  addEventListener("keydown", (e) => ((moves = /^(Tab|Arrow)/.test(e.key)), (pressed = null)), true);
  addEventListener("focusin", (e) => {
    const target = e.target as HTMLElement;
    const own = moves || target.contains(pressed) || !!target.closest(".inline");
    given = new WeakSet(own ? [] : [target]);
    // The page goes to the heading of a sheet it has opened, but the hand was in its text already.
    if (!own && !left && target.matches("[data-drag]") && hand?.isContentEditable && target.closest("section")?.contains(hand)) hand.focus({ preventScroll: true });
  });
</script>

<script lang="ts">
  import { tick, untrack, type Snippet } from "svelte";
  import type { Change, ErrorCode, NoteId, Piece } from "../core.ts";
  import { files } from "../files/files.svelte.ts";
  import { group } from "../forms/words.ts";
  import { changes, notes } from "../notes.svelte.ts";
  import { near } from "../Near.svelte";
  import { fell } from "../plugins.svelte.ts";
  import { stage } from "../page/open.svelte.ts";
  import { get, list, ownerOf, run, view } from "../registry.svelte.ts";
  import Slot from "../Slot.svelte";
  import { app, go, say } from "../state.svelte.ts";
  import type { Block, Entries, Hand, Handle, Kind, TextType } from "../types.ts";
  import { mount, type Aside, type Editor } from "./editor.ts";
  import { asking, groupOf, hand as hands } from "./hand.ts";
  import { addPicture, find, picture, target } from "./links.ts";
  import type { Clash } from "./versions.ts";
  import { differing, latest, said, when } from "./said.ts";
  import Tools from "./Tools.svelte";
  import Words from "./Words.svelte";
  import { arrived, between, catches, drafts, writing, type Writing } from "./writing.svelte.ts";

  /**
   * The text of a note, as it is read and as it is written: only the caret tells them apart. It saves by itself.
   *   <Slot kind="piece" id="editor" props={{ note: id }} />   fills its place and scrolls
   * Lines that are not part of the text, such as who changed a paragraph, hang below it: room is made under the
   * paragraph, and nothing is ever put into the text itself.
   */
  interface Props {
    note?: NoteId;
    /** A note that is being begun. Then `note` is not used. */
    draft?: Writing;
    editing?: boolean;
    /** Takes the height it needs, and somebody around it scrolls. */
    flow?: boolean;
    /** Opens at the top, with the caret below the title, and not where the hand was last or at the end. */
    top?: boolean;
    /** Hangs under the title, or stands first if the text begins without one. */
    under?: Snippet<[headed: boolean]>;
    /** The person is done, by Escape. */
    onleave?(): void;
    /** What is written here is another note now, because the one it was is gone. */
    onmoved?(to: NoteId): void;
  }
  let { note, draft, editing = true, flow = false, top = false, under, onleave, onmoved }: Props = $props();

  const id = $derived(note && (notes.get(note)?.id ?? note));
  let last: Writing | undefined;
  /** Removed by others and just being written there again, it is still the same one, although the folder tells of the new note first. */
  const w = $derived(draft ?? (id ? untrack(() => (last = editing && last?.id === null && !last.gone ? last : writing(id))) : undefined));

  let ed = $state.raw<Editor>();
  let page = $state.raw<HTMLElement>();
  let headed = $state(false);
  let blank = $state(true);

  // ---------------------------------------------------------------- what hangs under paragraphs

  interface Drawn { id: string; block: Block }
  interface Hung { at: HTMLElement; clash?: Clash; change?: Change; piece?: Piece; drawn?: Drawn }
  let hung = $state.raw<Hung[]>([]);
  const outside = $derived(w?.id ? latest(changes.all).filter((c) => c.note === w.id && !c.undone) : []);
  function look() {
    if (!ed || !page || !w) return;
    headed = page.firstElementChild?.tagName === "H1";
    blank = page.childElementCount === 1 && !page.textContent && !page.querySelector("img, .box");
    untrack(insides);
    const end = page.lastElementChild as HTMLElement;
    const next: Hung[] = drawings();
    for (const clash of w.clashes) next.push({ at: ed.shown(clash.mine, clash.at) ?? end, clash });
    for (const change of outside)
      for (const piece of change.pieces) {
        const at = piece.after && ed.shown(piece.after);
        if (at && at !== page.firstElementChild) next.push({ at, change, piece });
      }
    if (next.length !== hung.length || next.some((h, i) => h.at !== hung[i]!.at || h.clash !== hung[i]!.clash || h.piece !== hung[i]!.piece || h.drawn !== hung[i]!.drawn)) hung = next;
    fold();
  }
  $effect(() => {
    void [w?.clashes, outside];
    look();
  });

  /** What plugins add must not stop the text: one that throws is taken out. Not at once, since an effect may be reading the registry. */
  function tried<K extends Kind, T>(kind: K, entry: Entries[K], ask: () => T): T | undefined {
    try {
      const answer = asking(ask);
      if (answer instanceof Promise) throw new TypeError(`${kind} "${entry.id}": it must answer at once, not with a promise`);
      return answer;
    } catch (e) {
      queueMicrotask(() => fell(kind, entry, e));
    }
  }
  /** Blocks that a plugin draws. They hang over their source, which stays in the text and is folded away. */
  function drawings(): Hung[] {
    const some = list("drawing").reverse(); // the newest first
    if (!some.length) return [];
    const was = hung.flatMap((h) => h.drawn ?? []);
    let n = 0;
    return ed!.blocks().flatMap(({ at, type, name, text }) => {
      const block: Block = { type, name: type === "embed" ? target(name) : name, text, note: w!.id ?? undefined };
      const id = some.find((d) => tried("drawing", d, () => d.fits({ ...block })))?.id;
      if (!id) return [];
      const old = was[n++];
      const same = old?.id === id && (Object.keys(block) as (keyof Block)[]).every((k) => old.block[k] === block[k]);
      return { at, drawn: same ? old : { id, block } };
    });
  }

  /** What a plugin has put in a line. It stays the same element when its words are others, so that a field keeps its focus. */
  interface Guest { id: string; type: TextType; text: string; line: number; from: number; to: number; el: HTMLElement; slot: Handle<object> }
  let guests: Guest[] = [];
  /** The blocks that they stand in. */
  let filled = new Set<HTMLElement>();
  const places = new Map<object, Map<string, Found[]>>();
  /** The block with the caret, where the words show as they are written. */
  let source: HTMLElement | undefined;
  function insides() {
    const some = list("inline").reverse(); // the newest first
    if (!ed || !(some.length || guests.length) || ed.composing()) return;
    const here = ed;
    if (!down) source = ed.here();
    const lines = ed.lines();
    const want = lines.flatMap(({ text, type, free }, line) => {
      const all: (Pick<Guest, "id" | "type" | "text" | "line" | "from" | "to">)[] = [];
      for (const one of some)
        for (const [from, to] of tried("inline", one, () => asked("inline", one, places, text, type as TextType)) ?? [])
          if (from <= to && free(from, to) && !all.some((x) => (from < x.to && x.from < to) || (from === x.from && to === x.to))) all.push({ id: one.id, type: type as TextType, text: text.slice(from, to), line, from, to });
      return all.sort((a, b) => a.from - b.from || a.to - b.to);
    });
    const next: Guest[] = [];
    for (const id of new Set([...guests, ...want].map((x) => x.id))) {
      const [old, now] = [guests.filter((x) => x.id === id), want.filter((x) => x.id === id)];
      // Those with the same words from the beginning and from the end are the same, and those between them in order.
      let [front, back] = [0, 0];
      const most = Math.min(old.length, now.length);
      while (front < most && old[front]!.text === now[front]!.text) front++;
      while (back < most - front && old.at(-1 - back)!.text === now.at(-1 - back)!.text) back++;
      now.forEach((x, i) => {
        const fromEnd = now.length - i;
        const same = fromEnd <= back ? old.splice(-fromEnd, 1, undefined!)[0] : i < old.length - back ? old.splice(i, 1, undefined!)[0] : undefined;
        if (same) {
          const other = same.text !== x.text || same.type !== x.type;
          Object.assign(same, x);
          if (other) same.slot.update!(shown(same));
          next.push(same);
        } else if (lines[x.line]!.at !== source) next.push(guest(x));
      });
      for (const gone of old) if (gone) stop(gone);
    }
    guests = next;
    const by = new Map(group(next, (x) => `${x.line}`));
    const now = new Set<HTMLElement>();
    lines.forEach((line, i) => {
      const mine = line.at === source ? [] : (by.get(`${i}`) ?? []);
      if (mine.length) now.add(line.at);
      if (mine.length || filled.has(line.at)) line.inside(mine.sort((a, b) => a.from - b.from || a.to - b.to));
    });
    filled = now;

    function shown(x: Omit<Guest, "slot">) {
      const put = (markdown: string) => {
        may("put");
        const { line, from, to } = x;
        void here.said().at({ line, at: from }, { line, at: to }).put(String(markdown), true, groupOf(ownerOf(get("inline", x.id))));
      };
      return { kind: "inline", id: x.id, props: { text: x.text, type: x.type, note: w?.id ?? undefined, put } };
    }
    function guest(x: (typeof want)[number]): Guest {
      const el = document.createElement("span");
      el.className = "inline";
      el.contentEditable = "false";
      const title = get("inline", x.id)?.title;
      if (title) Object.assign(el, { role: "group", ariaLabel: title });
      const made = { ...x, el } as Guest;
      el.onclick = (e) => {
        if (editing && !e.defaultPrevented && !controls(e, el)) here.said().at({ line: made.line, at: made.from }).go();
      };
      made.slot = view<object>("slot", "", Slot).mount(el, shown(made))!;
      return made;
    }
  }
  function stop(x: Guest) {
    x.slot.stop!();
    x.el.remove();
  }
  $effect(() => {
    void ed;
    places.clear();
    insides();
  });
  const may = (what: string) => {
    if (hands.asked) throw new Error(`${what}: nothing can be written from \`find\`, \`fits\`, \`offer\`, \`mount\` or \`update\`. Write from a command, or when something is pressed`);
    hands.typed = false;
  };

  const extras = $derived(list("extra").filter((x) => x.at === "note"));
  /** The block with the caret, whose source is shown. It stays as it is while the pointer is down, so that nothing moves under it. */
  let within = $state.raw<HTMLElement>();
  let down = false;
  /** Words are being chosen with the pointer, which the drawings do not stand in the way of. */
  let picking = $state(false);
  const lift = () => {
    down = picking = false;
    moved();
  };
  let folded: HTMLElement[] = [];
  function fold() {
    const now = down ? untrack(() => within) : ed?.here();
    within = now;
    const next = hung.flatMap((h) => (h.drawn && h.at !== now ? h.at : []));
    if (next.length === folded.length && next.every((e, i) => e === folded[i] && "folded" in e.dataset)) return;
    for (const e of folded) delete e.dataset.folded;
    for (const e of next) e.dataset.folded = "";
    folded = next;
    place();
  }
  /** Drawings of what is chosen, which show no letters that the browser could colour. */
  let taken = $state.raw<HTMLElement[]>([]);
  function moved() {
    if (beside && !down && ed?.here() !== bare) marks();
    if (guests.length && !down && ed?.here() !== source) insides();
    if (!folded.length && !hung.length) return;
    fold();
    const next = folded.length && page?.contains(getSelection()!.anchorNode) ? ed!.chosen() : [];
    if (next.length !== taken.length || next.some((e, i) => e !== taken[i])) taken = next;
  }
  /** A drawing is pressed: its source is written in, unless it did something of its own. */
  function unfold(e: MouseEvent & { currentTarget: Element }, at: HTMLElement) {
    if (editing && !e.defaultPrevented && !controls(e, e.currentTarget)) ed?.into(at);
  }
  const controls = (e: MouseEvent, within: Element) => within.contains((e.target as Element).closest("a, button, input, select, textarea, summary, label, [tabindex]"));

  let first = $state<HTMLElement>();
  let caps = $state<HTMLElement[]>([]);
  let made: HTMLElement[] = [];
  /** Makes room for what hangs, and puts it there. All is measured before anything is moved. */
  function place() {
    if (!page) return;
    const room = new Map<HTMLElement, number>();
    const all: [cap: HTMLElement, at: HTMLElement, below: number][] = [];
    const hang = (cap: HTMLElement | undefined, at: HTMLElement | null) => {
      if (!cap || !at) return;
      all.push([cap, at, room.get(at) ?? 0]);
      room.set(at, (room.get(at) ?? 0) + cap.offsetHeight);
    };
    if (headed) hang(first, page.firstElementChild as HTMLElement);
    hung.forEach((h, i) => hang(caps[i], h.at));
    for (const e of made) if (!room.has(e)) e.style.marginBottom = e.style.height = "";
    for (const [e, height] of room) {
      const over = "folded" in e.dataset; // it lies under its drawing, so that words can be chosen from here to there
      e.style.marginBottom = over ? "0" : `${height}px`;
      e.style.height = over ? `${height}px` : "";
    }
    made = [...room.keys()];
    const tops = all.map(([, at, below]) => [at.offsetTop, "folded" in at.dataset ? 0 : at.offsetHeight, below] as const);
    all.forEach(([cap], i) => {
      const [top, height, below] = tops[i]!;
      cap.style.top = `${top + height + below}px`;
      cap.style.setProperty("--up", `${height + below}px`);
    });
  }
  $effect(() => {
    void [hung, headed];
    place();
  });
  function sized(el: HTMLElement) {
    const observer = new ResizeObserver(place);
    observer.observe(el);
    return () => observer.disconnect();
  }

  // ---------------------------------------------------------------- what is chosen, and questions

  const plain = (s: string) => s.toLowerCase().replace(/[\u00c0-\u024f]/g, (c) => c.normalize("NFD")[0]!);
  const own: [name: string, range: Range][] = [];
  const theirs: typeof own = []; // what plugins have marked
  /** Coloured by the browser, so that not even this puts anything into the text. */
  function colour() {
    if (!page || typeof Highlight === "undefined") return;
    clear();
    marks();
    const words = plain(app.pick?.word ?? "").match(/[\p{L}\p{N}]+/gu) ?? [];
    const wanted = words.length ? new RegExp(`(?<![\\p{L}\\p{N}])(${words.join("|")})[\\p{L}\\p{N}]*`, "gu") : null;
    const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.nodeValue!;
      const some = (name: string, from: number, length: number) => {
        const range = new Range();
        range.setStart(n!, from);
        range.setEnd(n!, from + length);
        mark(own, name, range);
      };
      if (wanted) for (const m of plain(text).matchAll(wanted)) some("picked", m.index, m[0].length);
      if (/::|[QA]: /.test(text)) for (const m of text.matchAll(/^[QA]:(?= )| :: /gm)) some("asked", m.index, m[0].length);
    }
  }
  function mark(all: typeof own, name: string, range: Range) {
    if (!CSS.highlights.has(name)) CSS.highlights.set(name, new Highlight());
    CSS.highlights.get(name)!.add(range);
    all.push([name, range]);
  }
  function clear(...some: (typeof own)[]) {
    for (const all of some.length ? some : [own, theirs]) for (const [name, range] of all.splice(0)) CSS.highlights.get(name)?.delete(range);
  }
  type Found = [from: number, to: number, beside: string];
  /** The block with the caret, where nothing is shown beside the words, so that it does not stand in the way of writing. It waits for the pointer, as `within`. */
  let bare: HTMLElement | undefined;
  let beside = false;
  /** What plugins have found, by the text they were asked about, until something they have read changes. */
  let found = new Map<object, Map<string, Found[]>>();
  function asked(kind: "mark" | "inline", m: { id: string; find: Entries["mark"]["find"] }, found: Map<object, Map<string, Found[]>>, text: string, type: TextType) {
    const mine = found.get(m) ?? new Map<string, Found[]>();
    found.set(m, mine);
    if (mine.size > 20_000) mine.clear();
    const key = `${type} ${text}`;
    const all = mine.get(key) ?? [...(m.find(text, type, w?.id ?? undefined) ?? [])].map(([from, to, beside]) => {
      if (!Number.isInteger(from) || !Number.isInteger(to)) throw new TypeError(`${kind} "${m.id}": find gives pairs of numbers, [from, to]`);
      return [Math.max(0, from), Math.min(to, text.length), `${beside ?? ""}`.replace(/[\t\n\r ]+/g, " ").slice(0, 200)] as Found;
    });
    mine.set(key, all);
    return all;
  }
  /** Only what is in sight, or a screen away: every range on the page makes each key slower. */
  function marks() {
    if (typeof Highlight === "undefined") return;
    clear(theirs);
    if (!ed || ed.composing()) return;
    const some = list("mark");
    if (!some.length && !beside) return;
    if (!down) bare = ed.here();
    const says = new Map<object, Aside[]>();
    const near = new Map<HTMLElement, boolean>();
    const lines = ed.lines().filter(({ at }) => {
      if (!near.has(at)) {
        const { top, bottom } = at.getBoundingClientRect();
        near.set(at, bottom > -innerHeight && top < 2 * innerHeight);
      }
      return near.get(at);
    });
    for (const m of some)
      tried("mark", m, () => {
        for (const line of lines) {
          const { type, text, range } = line;
          for (const [from, to, words] of asked("mark", m, found, text, type as TextType)) {
            if (from < to) mark(theirs, m.id, range(from, to));
            if (words && from <= to) says.set(line, [...(says.get(line) ?? []), { at: to, says: words, by: m.id }]);
          }
        }
      });
    if (beside || says.size) for (const line of some.length ? lines : ed.lines()) line.beside(line.at === bare ? [] : (says.get(line) ?? []));
    beside = some.length > 0 && (beside || says.size > 0);
  }
  let scrolled: ReturnType<typeof setTimeout> | undefined;
  const passed = () => {
    if (found.size) scrolled ??= setTimeout(() => ((scrolled = undefined), marks()), 100);
  };
  let later: ReturnType<typeof setTimeout> | undefined;
  const colourSoon = () => {
    clearTimeout(later);
    later = setTimeout(colour, 250);
  };
  $effect(() => {
    void [app.pick?.word, ed];
    found.clear();
    colour();
  });

  // ---------------------------------------------------------------- the text

  /** Goes on where the hand was, in this sheet or another. */
  function resume(ed: Editor, at = w?.caret?.(), tries = 90, follow = true) {
    hand = page;
    left = false;
    ed.focus(at, follow);
    const on = document.activeElement!;
    // A page that comes or goes takes no focus before it is seen. Letters wait until then.
    if (on !== page && tries && (on.matches("body, .place") || given.has(on)))
      return void requestAnimationFrame(() => page?.isConnected && editing && hand === page && !left && resume(ed, at, tries - 1, follow));
    if (w) w.caret = ed.caret;
    const keys = w && arrived(w);
    if (keys) ed.type(keys);
  }

  const changed = () => {
    look();
    colourSoon();
  };
  /** To a note, or to a file that a plugin shows. */
  const leads = (to: string) => to[0] === "#" && w?.id ? w.id : (find(to) ?? files.get(to)?.id);
  const put = (w: Writing) => (root: HTMLElement) =>
    untrack(() => {
      const text = w.text!;
      const editor = mount(root, text, {
        titled: !!draft,
        below: w.named && !w.dirty,
        find: leads,
        picture: (written, img) => picture(w.id ?? "", written, img),
        onchange() {
          w.typed(field);
          if (!editing) void w.save(); // a box that was ticked while reading, which can be undone at once
          changed();
        },
        async onpicture(file) {
          w.wanted = true; // it lies beside the note, so there must be one
          if (!w.id) await w.save();
          if (w.id) return addPicture(w.id, file);
          say("The picture could not be saved, because the note is not in your folder yet.");
        },
        onleave: () => onleave?.(),
        onredo: () => app.undone.length && run("redo"),
        onlink(to) {
          if ("url" in to) {
            const { protocol, username, password, href } = new URL(to.url);
            if (protocol === "mailto:") return say("This is an address for mail. Minna only opens links to the web.");
            if (username || password || href.length > 2000) return say("This link was not opened: it is too long, or hides where it leads.");
            return; // the core sees the press itself, and opens the browser
          }
          const id = leads(to.note);
          const place = /#(.+)$/s.exec(to.note)?.[1];
          if (id) run("open", place && !id.endsWith(place) ? `${id}#${place}` : id);
          else say(`There is no note called “${to.note}” yet.${/\.[a-z]\w*$/i.test(to.note) ? " If it is a file, no plugin that is on shows it." : ""}`, { title: "Write it", run: () => run("write", to.note) });
        },
      });
      const field = {
        text: editor.text,
        composing: editor.composing,
        arriving: editor.arriving,
        editing: () => editing,
        resume: () => resume(editor),
        outside(text: string, tool?: boolean) {
          editor.outside(text, tool);
          changed();
        },
      };
      editor.edit(editing);
      w.enter(field);
      [page, ed] = [root, editor];
      look();
      const at = w.caret?.();
      const here = (by?: string) => {
        if (!root.isConnected || !editing) return null;
        return handed(editor.said(), by);
      };
      const handed = (at: ReturnType<Editor["said"]>, by?: string): Hand => {
        return {
          note: w.id ?? undefined,
          before: at.before,
          chosen: at.chosen,
          get from() { return at.from; },
          get to() { return at.to; },
          get box() { return at.box; },
          get lines() { return editor.lines().map(({ type, text, block: { level, depth, check } }) => ({ type: type as TextType, text, level, depth, done: check })); },
          at: (from, to) => handed(at.at(from, to), by),
          put(markdown) {
            may("put");
            void at.put(String(markdown), false, groupOf(by));
          },
          go() {
            may("go");
            void at.go();
          },
        };
      };
      root.addEventListener("focus", () => {
        hand = root;
        left = false;
        w.caret = editor.caret;
        hands.now = here;
      });
      if (top) root.closest(".alone")?.scrollTo(0, 0);
      if (draft ? at || app.page === "form:write" : editing) top ? resume(editor, editor.top(), 90, false) : resume(editor);
      return () => {
        clear();
        guests.splice(0).forEach(stop);
        clearTimeout(later);
        clearTimeout(scrolled);
        // The same page comes again in another window, such as a plugin's. What is typed until then is kept.
        if (drafts.now === w && app.page === "form:write" && hand === root && !left) between(w);
        void w.leave(field);
      };
    });
  $effect(() => ed?.edit(editing));
  // A link to a place in this note: when all of it is there.
  $effect(() => {
    const to = stage.place;
    if (!ed || !to || to.note !== w?.id) return;
    const here = ed;
    void tick().then(() => {
      if (stage.place !== to || !page?.checkVisibility()) return;
      stage.place = null;
      if (!here.find(to.place)) say(`There is no “${to.place}” in this note.`);
    });
  });
  $effect(() => {
    if (w?.adrift && !editing) w.lost();
  });
  $effect(() => {
    if (!draft && id && w?.id && w.id !== id && !notes.get(id)) onmoved?.(w.id);
  });
  /** Reading becomes writing where the person is looking. */
  let was = untrack(() => editing);
  $effect(() => {
    if (editing && !was && ed && page) {
      const s = getSelection();
      if (w?.caret) resume(ed);
      else if (s?.rangeCount && page.contains(s.anchorNode)) {
        s.collapseToEnd(); // the next letter takes nothing away
        page.focus({ preventScroll: true });
      } else if (page.getBoundingClientRect().height < innerHeight) ed.focus();
      else page.focus({ preventScroll: true });
    } else if (was && !editing) void w?.done();
    was = editing;
  });

  /** Letters typed when nothing else takes them belong here, and are no commands. So does every key when what had the hand is gone. */
  function stray(e: KeyboardEvent) {
    if (!ed || !page || !editing || !(draft || onleave) || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (hand !== page && hand?.isConnected && hand.isContentEditable) return;
    const at = document.activeElement as HTMLElement;
    const lost = at.matches("body, .place");
    const put = given.has(at);
    if (!lost && !put && e.eventPhase === 1) return;
    if (!(lost ? /^(.|Enter|Backspace|Delete|Arrow.*|Home|End)$/u : put ? /^(.|Enter|Backspace)$/u : /^\S$/u).test(e.key)) return;
    if (at.isContentEditable || at.matches("input, textarea, select") || at.closest("[popover], dialog") || app.dialog) return;
    if (page.closest("[inert]") || !page.checkVisibility({ visibilityProperty: true })) {
      // Covered, or coming or going, while somebody writes.
      if (hand !== page || left || !w) return;
      between(w);
      return catches(e);
    }
    e.stopPropagation();
    if (page.contains(getSelection()?.anchorNode ?? null)) page.focus({ preventScroll: true });
    else ed.focus(ed.caret());
  }

  /** A link or a #tag that the right button or the menu key was pressed on. */
  function oncontextmenu(e: MouseEvent) {
    const note = w?.id ?? undefined;
    const s = getSelection()!;
    const key = e.button !== 2 && (e as PointerEvent).pointerType !== "touch";
    const at = key ? { offsetNode: s.focusNode, offset: s.focusOffset } : document.caretPositionFromPoint(e.clientX, e.clientY);
    const el = key ? at?.offsetNode?.parentElement : (e.target as Element);
    if (!ed || !at || !el || !page?.contains(el)) return;
    const to = ed.to(el);
    if (to) return near(e, "link", to, { to, leads: leads(to), note });
    const text = at.offsetNode;
    if (!(text instanceof Text) || el.closest("code, pre")) return;
    for (const m of text.data.matchAll(TAG)) {
      const range = new Range();
      range.setStart(text, m.index);
      range.setEnd(text, m.index + m[0].length);
      if (key ? at.offset < m.index || at.offset > range.endOffset : ![...range.getClientRects()].some((r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom)) continue;
      return near(e, "tag", m[0], { tag: m[1], note });
    }
  }
  /** As in other programs: at least one letter, and not in the middle of a word or an address. */
  const TAG = /(?<![\p{L}\p{N}_&/#])#(?=[\d/-]*[\p{L}_])([\p{L}\p{N}_][\p{L}\p{N}\p{M}_/-]*)/gu;

  const HELD: Partial<Record<ErrorCode, string>> = {
    busy: "Another program is using the file.",
    full: "The disk is full.",
    folder: "Your notes folder is away.",
    readonly: "This file cannot be changed.",
    big: "This note is too long to save.",
  };
</script>

<svelte:document onkeydown={stray} onkeydowncapture={stray} onselectionchange={moved} onscrollcapture={passed} onfocusin={moved} onfocusout={() => setTimeout(moved)} />
<svelte:window onresize={passed} onpointerdowncapture={(e) => ((down = true), (picking = editing && !!page?.contains(e.target as Node)))} onpointerup={lift} onpointercancel={lift} />

{#snippet body(w: Writing)}
  <div class={["text", { titled: draft, picking }]}>
    {#if under}<div class={["first", { hung: headed }]} bind:this={first} {@attach sized}>{@render under(headed)}</div>{/if}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    {#key w}<div {@attach put(w)} {@attach sized} {oncontextmenu} onfocusout={() => void w.save()}></div>{/key}
    {#if draft && blank}<p class="hint" aria-hidden="true">Write anything</p>{/if}
    {#each hung as h, i (h.clash ?? h.piece ?? `${h.drawn!.id} ${i}`)}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions: the arrow keys go into its source -->
      <aside class={["hung", h.drawn ? "drawn" : "cap", { taken: h.drawn && taken.includes(h.at) }]} role={h.drawn && "figure"} aria-label={h.drawn && `Drawing: ${get("drawing", h.drawn.id)?.title || h.drawn.block.name || h.drawn.block.type}`} style:user-select={h.drawn && editing ? "none" : undefined} bind:this={caps[i]} {@attach sized} onclick={(e) => h.drawn && unfold(e, h.at)}>
        {#if h.drawn}
          {const open = $derived(h.at === within)}
          {const its = $derived(h.drawn.block)} <!-- the same as long as nothing in it is new, so that only what has changed is told -->
          {const block = $derived({ ...its, open })}
          <Slot kind="drawing" id={h.drawn.id} props={block} />
        {:else if h.clash}
          {const [, theirs] = $derived(differing(said(h.clash.mine), said(h.clash.theirs)))}
          <div class="clash">
            <h3>{h.clash.mine ? "This was also changed somewhere else, to:" : "You took away something that was changed somewhere else, to:"}</h3>
            <Words text={said(h.clash.theirs) || "Nothing. It was taken away."} only={theirs} />
            <div class="acts">
              <button class="btn" onclick={() => w.settle(h.clash!, "mine")}>Keep mine</button>
              {#if h.clash.theirs}
                <button class="btn alt" onclick={() => w.settle(h.clash!, "theirs")}>Use the other</button>
                {#if h.clash.mine}<button class="btn alt" onclick={() => w.settle(h.clash!, "both")}>Keep both</button>{/if}
              {:else}<button class="btn alt" onclick={() => w.settle(h.clash!, "theirs")}>Take it away</button>{/if}
            </div>
          </div>
        {:else}
          {const { why, at } = $derived(h.change!)}
          <small>{h.piece!.from ? (why ? "Your words, moved here by the agent" : "Moved here from another note") : `${h.piece!.before ? (why ? "Reworded" : "Changed") : "Added"} ${why ? "by the agent" : "outside Minna"}`} {when(at)}. <button class="link" onclick={() => go("form:night")}>See the change</button></small>
        {/if}
      </aside>
    {/each}
  </div>
  {#if extras.length}<div>{#each extras as x (x.id)}<div class="extra"><Slot kind="extra" id={x.id} props={{ note: w.id ?? undefined }} /></div>{/each}</div>{/if}
  {#if w.adrift}
    <div class="held" role="status"><p><b>This note was just removed outside Minna.</b> Write on, and it is kept as a new note.</p></div>
  {/if}
  {#if w.trouble}
    <div class="held" role="status">
      <p><b>{HELD[w.trouble] ?? "This could not be saved just now."}</b> {!w.kept ? "What you wrote is only in this window. Copy it somewhere safe." : w.trouble === "readonly" || w.trouble === "big" ? "What you wrote is kept on this device." : "What you wrote is kept on this device, and saved as soon as it can be."}</p>
      {#if w.trouble === "readonly" && w.id}<button class="link" onclick={() => w.asNew()}>Keep it as a new note</button>{:else}<button class="link" onclick={() => w.again()}>Try now</button>{/if}
    </div>
  {/if}
{/snippet}

{#if w && w.text !== undefined}
  {#if flow}{@render body(w)}{:else}<div class="alone">{@render body(w)}</div>{/if}
  {#if ed && page && editing}<Tools {ed} {page} note={w?.id} />{/if}
{/if}

<style>
  .alone { height: 100%; overflow-y: auto; padding: 0 var(--p) var(--p); }
  .text { position: relative; }
  .hung { position: absolute; left: 0; right: 0; }
  .first:not(.hung) { padding-bottom: 6px; }
  .cap { padding-bottom: 20px; }
  .cap::before { content: ""; position: absolute; left: -19px; top: calc(-1 * var(--up, 0px)); bottom: 20px; border-left: 5px double var(--blue); }
  /* In a flow it is as high as what is in it, and not as what is around it. */
  .extra > :global(.slot), :global(.slot:has(> .text)) { height: auto; }
  .picking .drawn { pointer-events: none; }
  .taken::after { content: ""; position: absolute; inset: 0; background: color-mix(in oklab, var(--blue) 24%, transparent); pointer-events: none; }
  .drawn { min-height: 36px; padding-bottom: 16px; overflow: auto hidden; font-family: var(--face); }
  small { display: block; padding-top: 4px; font-size: 14px; line-height: 20px; color: var(--sub); }
  .clash { margin-top: 10px; padding: 14px 16px 16px; background: var(--col); border-radius: 6px; }
  .clash h3 { font-size: 14px; font-weight: 600; margin-bottom: 4px; }
  .clash :global(p) { font: 400 17px/27px var(--read); }
  .acts { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
  .acts .btn { height: 34px; padding: 0 14px; font-size: 14px; }
  .hint { position: absolute; top: 0; left: 0; color: var(--sub); pointer-events: none; }
  .held { position: sticky; bottom: 12px; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; margin-top: 12px; padding: 10px 14px; background: var(--ink); color: var(--bg); border-radius: 6px; font-size: 14px; }
  .held p { flex: 1 1 240px; }
  .held .link { color: inherit; text-decoration: underline; text-underline-offset: 3px; }

  /* The text itself. The editor draws it, so Svelte cannot see these used. */
  :global {
    .ed:focus-visible { outline: 0; }
    .ed { white-space: pre-wrap; overflow-wrap: anywhere; font: 400 19px/31px var(--read); caret-color: var(--blue); }
    .ed > * { margin-bottom: 16px; text-wrap: pretty; }
    .ed > :last-child { margin-bottom: 0; }
    .ed :is(h1, h2, h3, h4, h5, h6) { font-family: var(--face); text-wrap: balance; }
    .ed h1 { font-size: 36px; line-height: 42px; font-weight: 680; letter-spacing: -.03em; font-stretch: var(--wide); }
    .ed h2 { font-size: 23px; line-height: 30px; font-weight: 670; letter-spacing: -.02em; margin: 30px 0 8px; }
    .ed :is(h3, h4, h5, h6) { font-size: 18px; line-height: 26px; font-weight: 670; letter-spacing: -.01em; margin: 24px 0 6px; }
    .ed > :first-child { margin-top: 0; }
    .ed li { position: relative; padding-left: calc(26px * (var(--d, 0) + 1)); margin-bottom: 5px; }
    .ed li::before { content: "•"; position: absolute; left: calc(26px * var(--d, 0) + 6px); color: var(--blue); }
    .ed li[data-n]::before { content: attr(data-n) "."; left: calc(26px * var(--d, 0) - 8px); width: 26px; text-align: right; font: 600 15px/1lh var(--face); }
    .ed li:has(> .box)::before { content: none; }
    .ed .box { position: absolute; left: calc(26px * var(--d, 0)); top: calc((1lh - 17px) / 2); width: 17px; height: 17px; border: 1.5px solid var(--sub); border-radius: 4px; cursor: pointer; }
    .ed .box::after { content: ""; position: absolute; inset: -7px; }
    .ed .box:hover { border-color: var(--blue); }
    .ed .box[aria-checked="true"] { background: var(--blue); border-color: var(--blue); }
    .ed .box[aria-checked="true"]::before { content: ""; position: absolute; left: 4.5px; top: 1px; width: 5px; height: 9px; border: solid var(--bg); border-width: 0 2px 2px 0; transform: rotate(42deg); }
    .ed .box[aria-checked="true"] + div { color: var(--sub); }
    .ed .in { padding-left: calc(26px * (var(--d, 0) + 1)); }
    .ed blockquote { padding-left: 18px; border-left: 3px solid var(--line); font-style: italic; }
    .ed :is(pre, .raw, code) { font: 15px/24px ui-monospace, "Cascadia Mono", Consolas, monospace; background: var(--col); border-radius: 5px; }
    .ed :is(pre, .raw) { padding: 12px 16px; text-wrap: wrap; }
    .ed code { padding: 2px 5px; }
    .ed pre code { padding: 0; background: none; }
    .ed .raw { color: var(--sub); }
    .ed strong { font-weight: 680; }
    .ed a { color: var(--blue); text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 4px; border-radius: 2px; }
    .ed a:hover { text-decoration-thickness: 2px; }
    .ed .beside { user-select: none; }
    .ed .beside::after { content: attr(data-says); margin-inline-start: .35em; font: 400 .82em var(--face); color: var(--sub); }
    .ed .covered { display: none; }
    .ed .inline { user-select: none; }
    .ed .inline > .slot { display: inline; }
    .ed a.nowhere { color: var(--sub); text-decoration-style: dotted; }
    .ed a[data-lit] { color: var(--ink); background: var(--pen); text-decoration: none; }
    .ed hr { border: 0; padding: 14px 0; background: linear-gradient(var(--line), var(--line)) 0 50% / 72px 1px no-repeat; }
    .ed table { display: block; width: fit-content; max-width: 100%; overflow-x: auto; border-collapse: collapse; font-size: 17px; line-height: 26px; }
    .ed :is(td, th) { min-width: 60px; padding: 7px 22px 7px 0; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; overflow-wrap: break-word; }
    .ed th { font: 650 14px/22px var(--face); border-bottom-color: var(--sub); }
    .ed .picture { display: inline-block; max-width: 100%; vertical-align: top; }
    .ed .hold:first-child + .picture:nth-last-child(2):has(.drawing), .ed .hold:first-child + .picture:nth-last-child(2) .drawing { width: 100%; }
    .ed:focus .chosen { outline: 3px solid var(--blue); outline-offset: 3px; border-radius: 4px; }
    .ed:focus:has(.chosen) { caret-color: transparent; }
    .ed .picture img { display: block; max-width: 100%; max-height: 460px; border-radius: 4px; }
    .ed .picture img + span { display: block; font: 14px/20px var(--face); color: var(--sub); margin-top: 6px; }
    .ed .picture img[hidden] + span { display: inline; margin: 0; padding: 4px 8px; background: var(--col); border-radius: 5px; }
    /* Turned round, a colour is still that colour. */
    :root[data-theme="dark"] img.lines { filter: invert(.93) hue-rotate(180deg); }
    /* A plugin draws it. The caret can still go into it, and then it is seen. */
    .ed [data-folded] { height: 0; margin-top: 0; padding-block: 0; border-block: 0; overflow: clip; opacity: 0; }
    .ed ::selection { background: color-mix(in oklab, var(--blue) 24%, transparent); }
    ::highlight(picked) { background-color: var(--pen); color: var(--ink); }
    ::highlight(asked) { color: var(--blue); }

    .titled .ed { min-height: 46cqh; font-size: 20px; line-height: 33px; }
    :is(.titled .ed > h1:first-child, .titled .hint) { font: 740 clamp(34px, 6cqi, 50px)/1.08 var(--face); letter-spacing: -.04em; margin-bottom: 18px; }
    @media (max-width: 760px) {
      .ed { font-size: 18px; line-height: 29px; }
      .ed h1 { font-size: 32px; line-height: 37px; }
    }
  }
</style>
