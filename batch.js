// Reads a batch of files into a private list. Returns null as soon as the batch is no longer current
// (the user chose other files), so a late read or a late failure can never touch the newer batch.
import { analyse, MAX_BYTES } from "./core.js";
export async function readBatch(files, isCurrent) {
  const batch = [];
  for (const f of files) {
    if (f.size > MAX_BYTES) {
      batch.push({ name: f.name, error: `Larger than ${MAX_BYTES / 1048576} MB; not processed.` });
      continue;
    }
    let bytes;
    try {
      bytes = new Uint8Array(await f.arrayBuffer());
    } catch {
      if (!isCurrent()) return null;
      batch.push({ name: f.name, error: "The file could not be read." });
      continue;
    }
    if (!isCurrent()) return null;
    try {
      const a = analyse(bytes);
      if (a.kind === "invalid-utf8-bom") {
        batch.push({
          name: f.name,
          error: "This file starts with a UTF-8 BOM but is not valid UTF-8, so it was not converted.",
        });
        continue;
      }
      const source = a.kind === "legacy" ? a.ranked[0].label : a.kind === "utf16-bom" ? "auto-bom" : "utf-8";
      batch.push({
        name: f.name,
        bytes,
        a,
        source,
        bomless: a.kind === "utf8" || a.kind === "ascii",
        confirmed: false,
      });
    } catch (e) {
      batch.push({ name: f.name, error: e.message });
    }
  }
  return isCurrent() ? batch : null;
}
