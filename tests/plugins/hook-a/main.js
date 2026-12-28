// Hooks that do what the test asks for: window.hooks["hook-a"] = { before, after, tick, every }. The other is the same file.
export function start(minna) {
  const mine = () => window.hooks?.[minna.id] ?? {};
  const told = (what) => (window.told ??= []).push([minna.id, ...what]);
  minna.add("hook", {
    id: minna.id,
    every: mine().every,
    before(deed) {
      told(["before", deed.kind, deed.note, deed.by]);
      return mine().before?.(deed, minna);
    },
    after(deed) {
      told(["after", deed.kind, deed.note, deed.by]);
      return mine().after?.(deed, minna);
    },
    tick() {
      told(["tick"]);
      return mine().tick?.(minna);
    },
  });
}
