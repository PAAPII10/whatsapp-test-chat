import fs from "node:fs/promises";
import path from "node:path";
import { resolveMedia, downloadMedia } from "@/lib/whatsapp";

// GET /api/media/<mediaId>
// Serves WhatsApp media to the browser. WhatsApp media URLs are temporary and
// require an auth header, so we resolve + download server-side, cache to disk,
// and stream it. The browser can then use <img src="/api/media/<id>"> directly.
const DIR = path.join(process.cwd(), "data", "media");

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const safe = id.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safe) return new Response("Bad id", { status: 400 });

  const file = path.join(DIR, safe);
  const metaFile = `${file}.meta`;
  const headers = (contentType: string) => ({
    "Content-Type": contentType,
    "Cache-Control": "public, max-age=31536000, immutable",
  });

  // Serve from cache if we already downloaded it.
  try {
    const buf = await fs.readFile(file);
    let contentType = "application/octet-stream";
    try {
      contentType = (await fs.readFile(metaFile, "utf8")).trim() || contentType;
    } catch {
      // no meta — fall back to octet-stream
    }
    return new Response(new Uint8Array(buf), { headers: headers(contentType) });
  } catch {
    // not cached — fetch from WhatsApp below
  }

  try {
    const { url } = await resolveMedia(safe);
    const { bytes, contentType } = await downloadMedia(url);
    await fs.mkdir(DIR, { recursive: true });
    await fs.writeFile(file, Buffer.from(bytes));
    await fs.writeFile(metaFile, contentType);
    return new Response(new Uint8Array(bytes), { headers: headers(contentType) });
  } catch (err) {
    console.error("Media fetch failed:", err);
    return new Response("Media not available", { status: 404 });
  }
}
