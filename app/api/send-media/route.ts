import fs from "node:fs/promises";
import path from "node:path";
import { uploadMedia, sendMedia } from "@/lib/whatsapp";
import { addMessage } from "@/lib/store";
import { emitChange } from "@/lib/events";

const DIR = path.join(process.cwd(), "data", "media");
const MAX_BYTES = 16 * 1024 * 1024; // WhatsApp video cap; images are smaller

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

    const mime = file.type || "application/octet-stream";
    const kind: "image" | "video" | null = mime.startsWith("image/")
      ? "image"
      : mime.startsWith("video/")
        ? "video"
        : null;
    if (!kind) {
      return Response.json({ error: "Only image or video files are supported" }, { status: 400 });
    }
    if (file.size > MAX_BYTES) {
      return Response.json({ error: "File too large (max 16 MB)" }, { status: 400 });
    }

    const bytes = await file.arrayBuffer();
    const mediaId = await uploadMedia(bytes, mime, file.name || `upload.${kind === "video" ? "mp4" : "jpg"}`);

    // Cache locally so the web preview is instant (no round-trip download).
    await fs.mkdir(DIR, { recursive: true });
    await fs.writeFile(path.join(DIR, mediaId), Buffer.from(bytes));
    await fs.writeFile(path.join(DIR, `${mediaId}.meta`), mime);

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
