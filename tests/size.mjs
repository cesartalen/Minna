// The compressed size of all JavaScript and CSS in `dist`, against the budget.
import { readdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const LIMIT = 150;
const files = readdirSync("dist", { recursive: true }).filter((f) => /\.(js|css)$/.test(f));
const kB = (n) => (n / 1024).toFixed(1).padStart(7);
let total = 0;
for (const file of files) {
  const size = gzipSync(readFileSync(`dist/${file}`), { level: 9 }).length;
  total += size;
  console.log(kB(size), "KB ", file);
}
console.log(kB(total), `KB of ${LIMIT}, compressed`);
if (!files.length || total > LIMIT * 1024) process.exit(1);
