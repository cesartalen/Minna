// Loads the app's own modules in Node, through Vite, so that tests need no build step and no second compiler.
import { after } from "node:test";
import { createServer } from "vite";

// The browser's bundle of dependencies is not used here, and test files that run side by side would write it over each other.
const unbundled = {
  name: "unbundled",
  configResolved(config) {
    for (const { optimizeDeps } of [config, ...Object.values(config.environments)]) optimizeDeps.include = [];
  },
};
const server = await createServer({ appType: "custom", logLevel: "error", plugins: [unbundled], optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false, watch: null } });
after(() => server.close());
export const load = (file) => server.ssrLoadModule(`/src/${file}`);
