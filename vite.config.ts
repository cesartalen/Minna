import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig, type Connect, type Plugin } from "vite";

/** All CSS of the app goes in one layer, so any rule of a plugin wins without !important. */
const layer: Plugin = {
  name: "layer",
  transform: (code, id) => (/\.css$/.test(id) ? { code: `@layer minna {${code}}`, map: null } : undefined),
};

/** In the real app the core serves plugins. In a browser those in `examples` and `tests/plugins` stand in for them. */
const serve: Connect.NextHandleFunction = async (req, res, next) => {
  const [, id, file, kind = ""] = /^\/plugins\/([a-z0-9-]+)\/\d+\/([\w.-]+\.(js|css|svg))$/.exec(req.url ?? "") ?? [];
  if (!id || !file) return next();
  try {
    const code = await readFile(`${existsSync(`examples/${id}`) ? "examples" : "tests/plugins"}/${id}/${file}`);
    res.setHeader("content-type", { js: "text/javascript", css: "text/css", svg: "image/svg+xml" }[kind]!).end(code);
  } catch {
    if (kind === "css") res.setHeader("content-type", "text/css").end(); // the core knows if there is one, the page in a browser does not
    else next();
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
  build: { rollupOptions: { input: ["index.html", "capture.html"] }, target: "edge120", modulePreload: { polyfill: false }, minify: "terser", terserOptions: { compress: { passes: 2 } } },
});
