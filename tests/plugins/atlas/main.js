// Replaces the whole window, and shows the app's own editor inside its own page.
export function start(minna) {
  minna.add("piece", {
    id: "shell",
    title: "The Atlas",
    mount(el) {
      const map = document.createElement("div");
      const read = document.createElement("div");
      const atlas = document.createElement("div");
      atlas.className = "atlas";
      atlas.append(map, read);
      el.append(atlas);
      let open;
      const stop = minna.watch(
        () => minna.notes.all,
        (all) =>
          map.replaceChildren(
            ...all.map((note) => {
              const dot = document.createElement("button");
              dot.textContent = note.title;
              dot.onclick = () => {
                open?.stop();
                open = minna.show("piece", "editor", read, { note: note.id });
              };
              return dot;
            }),
          ),
      );
      return {
        stop() {
          stop();
          open?.stop();
          atlas.remove();
        },
      };
    },
  });
}
