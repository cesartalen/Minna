// Loads the app's own modules in Node, through Vite, so that tests need no build step and no second compiler.
import { after } from "node:test";
import { createServer } from "vite";

const server = await createServer({ appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false, watch: null } });
after(() => server.close());
export const load = (file) => server.ssrLoadModule(`/src/${file}`);
