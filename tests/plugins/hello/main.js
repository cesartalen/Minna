export function start(minna) {
  minna.add("form", {
    id: "hello",
    mount(el, { sheet, opened }) {
      const input = el.appendChild(document.createElement("input"));
      input.value = sheet.data?.name ?? "";
      if (opened) input.focus();
    },
  });
  minna.add("command", { id: "hello", title: "Say hello", run: () => minna.go("form:hello", { name: "Ada" }) });
}
