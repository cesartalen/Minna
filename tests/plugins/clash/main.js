// Replaces one form inside the app's own window, and adds a look.
export function start(minna) {
  minna.add("form", {
    id: "list",
    title: "Big list",
    mount(el, { sheet }) {
      const list = document.createElement("ol");
      list.className = "clash";
      el.append(list);
      const stop = minna.watch(
        () => (sheet.part ? minna.notes.of(sheet.part) : minna.notes.all),
        (notes) =>
          list.replaceChildren(
            ...notes.map((note) => {
              const item = document.createElement("li");
              item.dataset.note = note.id;
              item.textContent = note.title;
              item.onclick = () => minna.choose({ label: note.title, notes: [note.id, ...minna.notes.links(note.id).map((n) => n.id)] });
              return item;
            }),
          ),
      );
      return {
        stop() {
          stop();
          list.remove();
        },
      };
    },
  });
  minna.add("look", { id: "clash/black", title: "Black", vars: { "--col": "#000", "--bg": "#111", "--ink": "#eee" } });
}
