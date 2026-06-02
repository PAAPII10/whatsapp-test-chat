import fs from "node:fs/promises";
import path from "node:path";
import { resolveMedia, downloadMedia } from "./whatsapp";

// Local disk cache for WhatsApp media so the browser can fetch it directly and
// instantly (no repeated round-trips to the Graph API).
const DIR = path.join(process.cwd(), "data", "media");

function paths(id: string) {
  const safe = id.replace(/[^a-zA-Z0-9_-]/g, "");
  return { safe, file: path.join(DIR, safe), meta: path.join(DIR, `${safe}.meta`) };
}

export async function readCachedMedia(id: string) {
  const { file, meta } = paths(id);
  const buf = await fs.readFile(file);
  let contentType = "application/octet-stream";
  try {
    contentType = (await fs.readFile(meta, "utf8")).trim() || contentType;
  } catch {
    // no meta sidecar — fall back to octet-stream
  }
  return { buf, contentType };
}

export async function writeCachedMedia(
  id: string,
  bytes: ArrayBuffer | Buffer,
  contentType: string
) {
  const { file, meta } = paths(id);
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  await fs.mkdir(DIR, { recursive: true });
  await fs.writeFile(file, buf);
  await fs.writeFile(meta, contentType);
}

/** Download + cache the media if not already cached. Safe to call repeatedly. */
export async function ensureMediaCached(id: string) {
  try {
    return await readCachedMedia(id);
  } catch {
    // not cached yet
  }
  const { url } = await resolveMedia(id);
  const { bytes, contentType } = await downloadMedia(url);
  await writeCachedMedia(id, bytes, contentType);
  return { buf: Buffer.from(bytes), contentType };
}
