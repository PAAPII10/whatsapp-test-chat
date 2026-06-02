import { ensureMediaCached } from "@/lib/media-cache";

// GET /api/media/<mediaId>
// Serves WhatsApp media to the browser. WhatsApp media URLs are temporary and
// require an auth header, so we resolve + download server-side, cache to disk,
// and stream it. The browser can then use <img src="/api/media/<id>"> directly.
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const safe = id.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safe) return new Response("Bad id", { status: 400 });

  try {
    const { buf, contentType } = await ensureMediaCached(safe);
    return new Response(new Uint8Array(buf), {
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  } catch (err) {
    console.error("Media fetch failed:", err);
    return new Response("Media not available", { status: 404 });
  }
}
