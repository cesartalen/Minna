// The size of all JavaScript and CSS in `dist` as the app carries it, against the budget.
import { readdirSync, readFileSync } from "node:fs";
import { brotliCompressSync, constants } from "node:zlib";

const LIMIT = 140;
// As Tauri packs the files into the app: brotli at quality 9.
const packed = (file) => brotliCompressSync(readFileSync(file), { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }).length;
const files = readdirSync("dist", { recursive: true }).filter((f) => /\.(js|css)$/.test(f));
const kB = (n) => (n / 1024).toFixed(1).padStart(7);
let total = 0;
for (const file of files) {
  const size = packed(`dist/${file}`);
  total += size;
  console.log(kB(size), "KB ", file);
}
console.log(kB(total), `KB of ${LIMIT}, compressed`);
if (!files.length || total > LIMIT * 1024) process.exit(1);
