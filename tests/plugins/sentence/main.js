// Replaces the whole window with one sentence, shows the app's forms, and keeps its choice where undo reaches it.
export function start(minna) {
  const chosen = () => minna.state.arrangement.plugins.sentence ?? "diary";
  minna.add("command", {
    id: "sentence/next",
    title: "Next part",
    key: "ArrowRight",
    run() {
      const ids = minna.notes.parts.map((p) => p.id);
      minna.change("Next part", (draft) => {
        draft.plugins.sentence = ids[(ids.indexOf(chosen()) + 1) % ids.length];
      });
    },
  });
  minna.add("piece", {
    id: "shell",
    title: "Two Questions",
    mount(el) {
      const box = document.createElement("div");
      const title = document.createElement("h1");
      const page = document.createElement("div");
      box.className = "sentence";
      page.style.height = "500px";
      box.append(title, page);
      el.append(box);
      const props = () => ({ sheet: { id: "sentence", part: chosen() }, w: 800, h: 500 });
      const form = minna.show("form", "list", page, props());
      const stop = minna.watch(chosen, (part) => {
        title.textContent = `Show ${part}`;
        form.update(props());
      });
      return {
        stop() {
          stop();
          form.stop();
          box.remove();
        },
      };
    },
  });
}
