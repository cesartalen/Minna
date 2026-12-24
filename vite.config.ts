import { readFile } from "node:fs/promises";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig, type Connect, type Plugin } from "vite";

/** All CSS of the app goes in one layer, so any rule of a plugin wins without !important. */
const layer: Plugin = {
  name: "layer",
  transform: (code, id) => (/\.css$/.test(id) ? { code: `@layer minna {${code}}`, map: null } : undefined),
};

/** In the real app the core serves plugins. In a browser the examples in `tests/plugins` stand in for them. */
const serve: Connect.NextHandleFunction = async (req, res, next) => {
  const [, id, file] = /^\/plugins\/([a-z0-9-]+)\/\d+\/(main\.(?:js|css))$/.exec(req.url ?? "") ?? [];
  if (!id || !file) return next();
  try {
    const code = await readFile(`tests/plugins/${id}/${file}`);
    res.setHeader("content-type", file.endsWith("js") ? "text/javascript" : "text/css").end(code);
  } catch {
    next();
  }
};
const plugins: Plugin = {
  name: "plugins",
  configureServer: (server) => void server.middlewares.use(serve),
  configurePreviewServer: (server) => void server.middlewares.use(serve),
};

/** The class that keeps the styles of a component to itself. Short, since letters without a pattern cannot be compressed. */
const files: string[] = [];
const cssHash = ({ filename }: { filename: string }) => `s-${(files.includes(filename) ? files.indexOf(filename) : files.push(filename) - 1).toString(36)}`;

export default defineConfig({
  plugins: [svelte({ compilerOptions: { cssHash, runes: true } }), layer, plugins],
  clearScreen: false,
  server: {
    port: 5199,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**", "**/prototypes/**", "**/.claude/**"] },
  },
  // Terser makes what is sent 12 KB smaller than esbuild does.
  build: { target: "edge120", modulePreload: { polyfill: false }, minify: "terser", terserOptions: { compress: { passes: 2 } } },
});
