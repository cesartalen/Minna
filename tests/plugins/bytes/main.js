// Shows what is in a .bin file. It also wants .canvas, and endings that are not for plugins.
export function start(minna) {
  const show = (id) => ({
    id,
    title: `Bytes ${id}`,
    mount(el, { file }) {
      const box = el.appendChild(Object.assign(document.createElement("pre"), { className: "bytes" }));
      const stop = minna.watch(
        () => minna.files.get(file)?.mark,
        () => minna.files.read(file).then(({ bytes }) => (box.textContent = `${bytes.length}: ${[...bytes.slice(0, 16)].join(" ")}`), (e) => (box.textContent = e.code)),
      );
      return { stop: () => (stop(), box.remove()) };
    },
  });
  for (const id of [".bin", ".canvas", ".md", ".png", "bin", ".env"]) minna.add("file", show(id));
}
