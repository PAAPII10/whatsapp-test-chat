import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import crypto from "node:crypto";
import ffmpegPath from "ffmpeg-static";
import sharp from "sharp";

// Formats WhatsApp accepts directly. Anything else (e.g. .mov/quicktime,
// .heic) gets transcoded below before upload.
const WA_IMAGE = new Set(["image/jpeg", "image/png", "image/webp"]);
const WA_VIDEO = new Set(["video/mp4", "video/3gpp"]);

export interface TranscodeResult {
  buffer: Buffer;
  mime: string;
  converted: boolean;
}

async function videoToMp4(input: Buffer): Promise<Buffer> {
  if (!ffmpegPath) throw new Error("ffmpeg binary not available");
  const id = crypto.randomUUID();
  const inFile = path.join(tmpdir(), `${id}.in`);
  const outFile = path.join(tmpdir(), `${id}.mp4`);
  await fs.writeFile(inFile, input);
  try {
    await new Promise<void>((resolve, reject) => {
      const proc = spawn(ffmpegPath as string, [
        "-i", inFile,
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-pix_fmt", "yuv420p", // broad player/WhatsApp compatibility
        "-c:a", "aac",
        "-movflags", "+faststart",
        "-y", outFile,
      ]);
      let err = "";
      proc.stderr.on("data", (d) => (err += d.toString()));
      proc.on("error", reject);
      proc.on("close", (code) =>
        code === 0 ? resolve() : reject(new Error(`ffmpeg failed: ${err.slice(-400)}`))
      );
    });
    return await fs.readFile(outFile);
  } finally {
    await fs.rm(inFile, { force: true });
    await fs.rm(outFile, { force: true });
  }
}

async function imageToJpeg(input: Buffer): Promise<Buffer> {
  return sharp(input).jpeg({ quality: 85 }).toBuffer();
}

/**
 * Ensure media is in a WhatsApp-accepted format, transcoding if needed:
 *   non-mp4/3gp video (e.g. .mov)  -> mp4
 *   non-jpeg/png/webp image (.heic) -> jpeg
 * Throws if the type isn't an image or video at all.
 */
export async function ensureWhatsAppMedia(buffer: Buffer, mime: string): Promise<TranscodeResult> {
  if (WA_IMAGE.has(mime) || WA_VIDEO.has(mime)) {
    return { buffer, mime, converted: false };
  }
  if (mime.startsWith("video/")) {
    return { buffer: await videoToMp4(buffer), mime: "video/mp4", converted: true };
  }
  if (mime.startsWith("image/")) {
    return { buffer: await imageToJpeg(buffer), mime: "image/jpeg", converted: true };
  }
  throw new Error(`Unsupported file type "${mime}" — only images and videos are supported`);
}
