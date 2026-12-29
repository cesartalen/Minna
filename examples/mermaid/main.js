// A block of code in the language "mermaid" is drawn by Mermaid (https://mermaid.js.org), which lies beside this file as it was released:
//
//   ```mermaid
//   flowchart TD
//     Rain --> Umbrella
//   ```

/** The library, fetched when the first drawing comes near. It puts itself on `window`, where another copy may want to be later. */
let library;
const load = () =>
  (library ??= import("./mermaid-13.0.0.min.js").then(
    () => {
      const { mermaid } = window;
      delete window.mermaid;
      delete window.mermaidPlugins;
      // "strict": words are only words, nothing in a note becomes code, and links lead to http, https and mailto.
      mermaid.initialize({ startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true });
      return mermaid;
    },
    (e) => {
      library = undefined;
      throw e;
    },
  ));

function why(e) {
  if (e.code === "UNSUPPORTED_DIAGRAM") return "The first line says what it is, such as flowchart TD, sequenceDiagram or gantt.";
  return `${e.line ? `Line ${e.line}: ` : ""}${e.shortMessage ?? "Mermaid could not draw this."}`;
}

/** The text of a drawing as elements. A `style` in text is blocked, but may be set from code. */
function made({ svg: text, width, diagramType }) {
  const svg = new DOMParser().parseFromString(text, "image/svg+xml").documentElement;
  if (svg.localName !== "svg") throw new Error("not an svg");
  for (const el of [svg, ...svg.querySelectorAll("[style]")]) {
    const style = el.getAttribute("style") ?? "";
    el.removeAttribute("style");
    el.style.cssText = style;
  }
  svg.style.minWidth = `${width * (diagramType === "pie" ? 0.6 : 0.75)}px`; // a narrow place shrinks it as long as it can be read, and then scrolls
  const words = new Set([...svg.querySelectorAll("text")].map((t) => t.textContent.trim()).filter(Boolean));
  if (!svg.hasAttribute("aria-labelledby")) svg.setAttribute("aria-label", `${diagramType}: ${[...words].join(", ")}`.slice(0, 1000));
  for (const a of svg.querySelectorAll("a")) {
    const to = a.getAttribute("href") ?? a.getAttribute("xlink:href") ?? "";
    if (/^https?:/.test(to)) a.prepend(Object.assign(document.createElementNS(svg.namespaceURI, "title"), { textContent: to })); // seen before it is pressed
    else for (const name of ["href", "xlink:href"]) a.removeAttribute(name); // it would lead nowhere
  }
  for (const image of svg.querySelectorAll("image")) if (!/^data:/.test(image.getAttribute("href"))) image.remove(); // the policy would stop it
  if (svg.querySelector("a[href]")) svg.setAttribute("role", "group"); // what is in an "img" cannot be reached
  return svg;
}

let count = 0;

export function start(minna) {
  minna.add("drawing", {
    id: "mermaid",
    title: "Diagram",
    fits: (block) => block.type === "code" && block.name.toLowerCase() === "mermaid",
    mount(el, block) {
      const id = `mermaid-${++count}`;
      const box = el.appendChild(document.createElement("div"));
      const [picture, text, wrong] = ["div", "pre", "p"].map((tag) => box.appendChild(document.createElement(tag)));
      box.className = "mermaid-box";
      let now = block, turn = 0, near = false, timer, width, reason, right;

      function show() {
        text.textContent = now.text;
        wrong.textContent = reason ?? "";
        // While one writes the text is there already, and the last drawing that could be made stays.
        box.dataset.is = reason === undefined ? "waiting" : now.open ? "open" : !reason ? "drawn" : right ? "partly" : "wrong";
      }
      /** In a narrow gantt chart the dates would lie on each other. */
      function apart() {
        let right = -Infinity;
        for (const date of picture.querySelectorAll(".mermaid-gantt .tick text")) {
          const at = date.getBoundingClientRect();
          if (at.left < right + 6) date.remove();
          else right = at.right;
        }
      }
      async function draw() {
        clearTimeout(timer);
        if (!near) return;
        const mine = ++turn;
        try {
          const mermaid = await load();
          const { fontFamily } = getComputedStyle(box);
          await document.fonts.load(`14px ${fontFamily}`); // the boxes are made to fit the letters
          if (mine !== turn) return;
          width = box.clientWidth;
          const drawn = await mermaid.render(id, now.text, { config: { theme: minna.state.dark ? "redux-dark" : "redux", fontFamily, gantt: { useWidth: width }, xyChart: { width: Math.min(width, 700), height: Math.min(width, 700) * 0.65 } } });
          if (mine !== turn) return;
          picture.replaceChildren(made(drawn));
          right = true;
          apart();
          reason = /<image href="(?!data:)/.test(drawn.svg) ? "A picture in it is not shown, since Minna gets nothing from outside by itself." : "";
        } catch (e) {
          if (mine !== turn) return;
          reason = why(e);
          right = false;
        }
        show();
      }

      const seen = new IntersectionObserver(([{ isIntersecting }]) => {
        if (!isIntersecting) return;
        seen.disconnect();
        near = true;
        void draw();
      }, { rootMargin: "600px", scrollMargin: "600px" });
      const sized = new ResizeObserver(() => near && box.clientWidth !== width && later()); // charts are made for a width
      const later = () => {
        clearTimeout(timer);
        timer = setTimeout(draw, 250);
      };
      show();
      seen.observe(box);
      sized.observe(box);
      const unwatch = minna.watch(() => [minna.state.dark, minna.state.arrangement.look], () => void draw());
      return {
        update(block) {
          const same = block.text === now.text;
          now = block;
          if (!same) later();
          show();
        },
        stop() {
          turn++;
          clearTimeout(timer);
          seen.disconnect();
          sized.disconnect();
          unwatch();
          box.remove();
        },
      };
    },
  });
  minna.add("command", { id: "mermaid", title: "Diagram", at: "line", run: () => minna.writing?.put("```mermaid\nflowchart TD\n  First --> Then\n```") });
}
