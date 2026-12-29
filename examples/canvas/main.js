// Shows and changes .canvas files, in the open format JSON Canvas (jsoncanvas.org). What it does not know in a file stays as it is.
const SVG = "http://www.w3.org/2000/svg";
const words = new TextDecoder();
const make = (name, className, text = "") => Object.assign(document.createElement(name), { className, textContent: text });
const middle = ({ x, y, width, height }, side) => [x + width * ({ left: 0, right: 1 }[side] ?? 0.5), y + height * ({ top: 0, bottom: 1 }[side] ?? 0.5)];

function parse(bytes) {
  const all = JSON.parse(words.decode(bytes).trim() || "{}");
  const nodes = (all.nodes ??= []);
  const edges = (all.edges ??= []);
  if (!Array.isArray(nodes) || !Array.isArray(edges) || !nodes.every((n) => [n.x, n.y, n.width, n.height].every(Number.isFinite))) throw new Error("not a canvas");
  return all;
}

export function start(minna) {
  minna.add("file", {
    id: ".canvas",
    title: "Canvas",
    mount(el, { file, w, h }) {
      const box = el.appendChild(make("div", "canvas"));
      const board = box.appendChild(make("div", "canvas-board"));
      let all, mark, held, field;
      let [save, rescue] = [];
      let scale = 1;
      let turn = Promise.resolve();

      async function read() {
        const now = await minna.files.read(file);
        [all, mark] = [parse(now.bytes), now.mark];
      }
      /** One change, made again in what is there now if somebody else was first. Answers whether it was saved. */
      const change = (edit) => {
        turn = turn.then(async () => {
          for (let i = 0; i < 5; i++) {
            if (!all) await read();
            const next = structuredClone(all);
            edit(next);
            const saved = await minna.files.save(file, JSON.stringify(next, null, "\t"), mark);
            if (saved.ok) return !!([all, mark] = [next, saved.mark]);
            await read();
          }
          throw new Error("somebody else changes it all the time");
        }).catch((e) => void minna.say(`The canvas was not saved: ${e.message}`)).then((ok) => (draw(), ok));
        return turn;
      };
      const at = (id, edit) => change(({ nodes }) => nodes.filter((n) => n.id === id).forEach(edit));

      function write(card, node) {
        const mine = (field = make("textarea", "canvas-field"));
        field.value = node.text;
        field.setAttribute("aria-label", "The text of the card");
        let was = node.text; // what the person began from, or has saved
        let last;
        /** Puts the words in the file, and answers whether they are there. The same words only once, though two may ask. */
        save = () => {
          const text = mine.value;
          if (last?.text !== text) last = { text, done: keep(text).then((ok) => (ok || (last = undefined), ok)) };
          return last.done;
        };
        const keep = async (text) => {
          let apart;
          const put = ({ nodes }) => {
            const now = nodes.find((n) => n.id === node.id);
            apart = now && ![was, text].includes(now.text);
            // Others may have changed the card meanwhile, or taken it away. No words are lost: theirs stay, and these get a card of their own.
            if (!now) nodes.push({ ...node, text });
            else if (apart) nodes.push({ ...now, id: crypto.randomUUID(), text, y: now.y + now.height + 20 });
            else now.text = text;
          };
          if (text !== was && !(await change(put))) return false; // the field stays, with the words in it
          was = text;
          if (apart) minna.say("Somebody else changed that card too, so what you wrote is in a card of its own, below it.");
          return true;
        };
        /** The same when there will be no field to stay in: words that the canvas cannot take get a note. */
        rescue = async () => {
          const text = mine.value;
          if ((await save()) || text === was) return;
          was = text;
          const name = file.split("/").pop();
          await minna.core.create("", `# Words for ${name}\n\n${text}\n`);
          minna.say(`What you wrote could not be saved in ${name}, so it is in a note of its own.`);
        };
        field.onblur = async () => {
          if (!(await save())) return;
          if (field !== mine || document.activeElement === mine) return; // one goes on writing
          held = field = undefined;
          draw();
        };
        field.onkeydown = (e) => {
          if (e.key !== "Escape") return;
          e.stopPropagation(); // it ends the writing and nothing more
          field.blur();
        };
        held = node.id;
        card.replaceChildren(field);
        field.focus();
      }
      function card(node) {
        const leads = node.type === "file" ? String(node.file).replace(/\.md$/, "") : undefined;
        const one = make("div", `canvas-card canvas-${node.type}`, node.text ?? node.label ?? node.url ?? minna.notes.get(leads)?.title ?? leads);
        Object.assign(one.style, { left: `${node.x}px`, top: `${node.y}px`, width: `${node.width}px`, height: `${node.height}px` });
        one.tabIndex = 0;
        one.dataset.id = node.id;
        const open = () => (leads ? minna.run("open", leads) : node.type === "text" && write(one, node));
        one.ondblclick = open;
        one.onkeydown = (e) => {
          const step = { ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] }[e.key];
          if (e.target !== one || (!step && e.key !== "Enter")) return;
          e.preventDefault();
          if (step) void at(node.id, (n) => ((n.x += step[0]), (n.y += step[1])));
          else open();
        };
        one.onpointerdown = (e) => {
          if (e.button || e.target !== one) return;
          one.setPointerCapture(e.pointerId);
          held = node.id;
          const by = (now) => [(now.clientX - e.clientX) / scale, (now.clientY - e.clientY) / scale].map(Math.round);
          one.onpointermove = (now) => (one.style.translate = by(now).map((n) => `${n}px`).join(" "));
          one.onpointerup = one.onpointercancel = (now) => {
            one.onpointermove = one.onpointerup = one.onpointercancel = null;
            held = undefined;
            const [x, y] = now.type === "pointerup" ? by(now) : [0, 0];
            if (x || y) void at(node.id, (n) => ((n.x += x), (n.y += y)));
            else one.style.translate = "";
          };
        };
        return one;
      }
      /** All of it, as large as there is room for. */
      function draw() {
        if (!all || held) return;
        const on = document.activeElement?.closest?.(".canvas-card")?.dataset.id;
        const { nodes, edges } = all;
        const [left, top] = [Math.min(0, ...nodes.map((n) => n.x)) - 40, Math.min(0, ...nodes.map((n) => n.y)) - 40];
        const [right, end] = [Math.max(200, ...nodes.map((n) => n.x + n.width)) + 40, Math.max(120, ...nodes.map((n) => n.y + n.height)) + 40];
        scale = Math.max(0.3, Math.min(1, w / (right - left), h / (end - top)));
        const lines = document.createElementNS(SVG, "svg");
        lines.classList.add("canvas-lines");
        for (const edge of edges) {
          const [from, to] = [edge.fromNode, edge.toNode].map((id) => nodes.find((n) => n.id === id));
          if (!from || !to) continue;
          const line = lines.appendChild(document.createElementNS(SVG, "path"));
          line.setAttribute("d", `M${middle(from, edge.fromSide)}L${middle(to, edge.toSide)}`);
        }
        const [groups, others] = [true, false].map((group) => nodes.filter((n) => (n.type === "group") === group).map(card));
        board.replaceChildren(...groups, lines, ...others);
        Object.assign(board.style, { transform: `scale(${scale}) translate(${-left}px, ${-top}px)` });
        if (on && document.activeElement === document.body) board.querySelector(`[data-id="${CSS.escape(on)}"]`)?.focus({ preventScroll: true });
      }
      // Again when somebody else has changed it, but not for what was saved here.
      const stop = minna.watch(
        () => minna.files.get(file)?.mark,
        () => (turn = turn.then(async () => {
          if (minna.files.get(file)?.mark === mark) return;
          await read();
          draw();
        }).catch((e) => {
          all = undefined;
          if (!field) board.replaceChildren(make("p", "canvas-bad", `This canvas cannot be read: ${e.message}`));
        })),
      );
      const staying = minna.leaving(() => field && rescue()); // also when the window closes
      return {
        update(now) {
          [w, h] = [now.w, now.h];
          draw();
        },
        stop() {
          stop();
          staying();
          if (field) field.onblur = null;
          if (field) void rescue();
          box.remove();
        },
      };
    },
  });
  minna.add("command", {
    id: "canvas-new",
    title: "New canvas",
    at: "page",
    async run() {
      for (let i = 1; i < 100; i++) {
        const name = `Canvas${i > 1 ? ` ${i}` : ""}.canvas`;
        const nodes = [{ id: "first", type: "text", text: "Enter to write, arrows to move", x: 0, y: 0, width: 240, height: 80 }];
        if (minna.files.get(name) || !(await minna.files.save(name, JSON.stringify({ nodes, edges: [] }, null, "\t"))).ok) continue;
        return minna.run("open", name);
      }
    },
  });
}
