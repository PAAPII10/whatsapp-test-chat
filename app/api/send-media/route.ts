import { uploadMedia, sendMedia } from "@/lib/whatsapp";
import { writeCachedMedia } from "@/lib/media-cache";
import { ensureWhatsAppMedia } from "@/lib/transcode";
import { addMessage } from "@/lib/store";
import { emitChange } from "@/lib/events";

const MAX_BYTES = 64 * 1024 * 1024; // input cap (pre-transcode); output checked separately
const WA_MAX_BYTES = 16 * 1024 * 1024; // WhatsApp video cap

// POST /api/send-media  (multipart form: to, file, caption?)
export async function POST(request: Request) {
  try {
    const form = await request.formData();
    const to = String(form.get("to") ?? "").replace(/[^\d]/g, "");
    const file = form.get("file");
    const caption = String(form.get("caption") ?? "");

    if (!to || !(file instanceof File)) {
      return Response.json({ error: "Missing `to` or `file`" }, { status: 400 });
    }

    const origMime = file.type || "application/octet-stream";
    if (!origMime.startsWith("image/") && !origMime.startsWith("video/")) {
      return Response.json({ error: "Only image or video files are supported" }, { status: 400 });
    }
    if (file.size > MAX_BYTES) {
      return Response.json({ error: "File too large (max 64 MB)" }, { status: 400 });
    }

    const input = Buffer.from(await file.arrayBuffer());

    // Transcode unsupported formats (.mov -> mp4, .heic -> jpeg) so they send.
    let media;
    try {
      media = await ensureWhatsAppMedia(input, origMime);
    } catch (e) {
      return Response.json(
        { error: e instanceof Error ? e.message : "Unsupported file" },
        { status: 400 }
      );
    }
    const { buffer, mime } = media;
    const kind: "image" | "video" = mime.startsWith("video/") ? "video" : "image";

    if (buffer.length > WA_MAX_BYTES) {
      return Response.json(
        { error: "File exceeds WhatsApp's 16 MB limit after conversion" },
        { status: 400 }
      );
    }

    const ext = mime === "video/mp4" ? "mp4" : mime === "image/jpeg" ? "jpg" : "bin";
    const mediaId = await uploadMedia(buffer, mime, `upload.${ext}`);

    // Cache locally so the web preview is instant (no round-trip download).
    await writeCachedMedia(mediaId, buffer, mime);

    const apiRes = await sendMedia(to, kind, mediaId, caption || undefined);
    const waMessageId = apiRes?.messages?.[0]?.id ?? null;

    const record = await addMessage({
      waId: to,
      direction: "out",
      type: kind,
      text: caption,
      mediaId,
      mimeType: mime,
      waMessageId,
      status: "sent",
    });

    emitChange({ type: "message", waId: to });
    return Response.json({ ok: true, message: record });
  } catch (err) {
    console.error("Send media error:", err);
    const message = err instanceof Error ? err.message : "Unknown error";
    return Response.json({ error: message }, { status: 500 });
  }
}
