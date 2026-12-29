// The smallest use of web pages: takes over the cards of the board that have an address, and has a field for another one.
// The page is a view of its own that lies over Minna's, so while the sheet moves a picture of it is shown.
const make = (tag, name, more = {}) => Object.assign(document.createElement(tag), { className: name, ...more });

export function start(minna) {
  minna.add("form", {
    id: "web",
    title: "A web page",
    least: [300, 240],
    mount(el, { sheet }) {
      const key = `web-page/${sheet.id}`;
      const box = el.appendChild(make("div", "web-page"));
      const form = make("form", "web-page-bar"), field = make("input", "", { ariaLabel: "Address", placeholder: "example.com", value: minna.state.remembered[key] ?? sheet.data?.address ?? "" });
      const back = make("button", "tool sq", { type: "button", textContent: "‹", title: "Back", disabled: true, onclick: () => view.back() });
      const place = make("div", "web-page-place"), picture = make("img", "", { alt: "" }), said = make("p", "", { role: "status" });
      form.append(back, field);
      place.append(picture, said);
      box.append(form, place);

      let view, ended = false, seen = false, last = "", still = 0, frame = 0;
      const say = (e) => (said.textContent = e.message);
      const heard = {
        address: ({ url, back: can }) => { minna.remember(key, field.value = url); back.disabled = !can; },
        loading: ({ on, ok }) => (said.textContent = on || ok ? "" : "The page could not be shown."),
        covered: (now) => typeof now === "string" && (picture.src = now), // a menu or a question of Minna's is open
        new: ({ url, view: other }) => { other.close(); view.go(url).catch(say); }, // no second view here: it opens in this one
        key: () => view.leave().then(() => field.select()),
        crashed: () => { view.close(); view = undefined; said.textContent = "The page went down. Press Enter in the address to open it again."; },
      };
      async function go(words) {
        const url = /^https?:/.test(words) ? words : `https://${words}`;
        said.textContent = "";
        if (view) return view.go(url);
        const made = await minna.web.open(url, { keys: ["Ctrl l"], on: (what, more) => heard[what]?.(more) });
        if (ended) return made.close();
        [view, seen, last] = [made, false, ""];
      }
      form.onsubmit = (event) => { event.preventDefault(); go(field.value.trim()).catch(say); };
      if (field.value) go(field.value).catch(say);

      // The view is put where its place is when that has been still for a moment, and is a picture until then.
      async function look() {
        frame = requestAnimationFrame(look);
        const { x, y, width, height } = place.getBoundingClientRect(), now = [x, y, width, height].join();
        if (!view) return;
        if (now !== last) {
          [last, still] = [now, performance.now()];
          if (seen) { seen = false; view.hide().then((shot) => shot && (picture.src = shot), say); }
        } else if (!seen && width && performance.now() - still > 150) {
          seen = true;
          const cut = el.getBoundingClientRect();
          minna.web.place([{ view, x, y, width, height, cut }]).then(() => view.show()).catch(say);
        }
      }
      look();
      return { stop() { ended = true; cancelAnimationFrame(frame); view?.close(); box.remove(); } };
    },
  });
}
