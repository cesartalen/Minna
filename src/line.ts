import { who } from "./who.ts";

/** So many at once for each plugin, and the rest wait behind those: a flood would stop the page, and Windows' browser for good. What Minna
 *  itself asks for waits for none of it, and in a line of its own only if `too`. */
const lines = new Map<string, { under: number; wait: ((go: void) => void)[]; at: number }>();
export async function inLine<T>(most: number, run: () => Promise<T>, too = false): Promise<T> {
  const by = who();
  if (!by && !too) return run();
  const off = by?.signal?.aborted; // what has stopped can still read
  const key = `${by?.id ?? ""} ${most}`;
  const line = lines.get(key) ?? { under: 0, wait: [], at: 0 };
  lines.set(key, line);
  if (line.under < most) line.under++;
  else await new Promise<void>((go) => line.wait.push(go));
  try {
    if (!off) by?.signal?.throwIfAborted(); // turned off while this one waited
    return await run();
  } finally {
    const next = line.wait[line.at++];
    if (next) next();
    else {
      line.under--;
      Object.assign(line, { wait: [], at: 0 });
    }
  }
}
