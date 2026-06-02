// Thin wrapper around the WhatsApp Cloud API (Graph API).
const GRAPH_VERSION = process.env.GRAPH_API_VERSION || "v21.0";

interface TemplateComponent {
  type: string;
  parameters: { type: string; text: string }[];
}

function config() {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) {
    throw new Error(
      "Missing WHATSAPP_TOKEN or WHATSAPP_PHONE_NUMBER_ID in environment (.env.local)"
    );
  }
  return { token, phoneNumberId };
}

async function postMessage(payload: Record<string, unknown>) {
  const { token, phoneNumberId } = config();
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}/messages`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ messaging_product: "whatsapp", ...payload }),
  });
  const data = await res.json();
  if (!res.ok) {
    const detail = data?.error?.message || JSON.stringify(data);
    throw new Error(`WhatsApp API error (${res.status}): ${detail}`);
  }
  return data as { messages?: { id: string }[] };
}

/**
 * Mark an inbound message as read (blue ticks on the user's side). Optionally
 * also show a typing indicator to the user — it lasts up to 25s or until you
 * send your next message. Requires the id of a message the user sent you.
 */
export async function markRead(messageId: string, typing = false) {
  return postMessage({
    status: "read",
    message_id: messageId,
    ...(typing ? { typing_indicator: { type: "text" } } : {}),
  });
}

/** Send a free-form text message. Only works inside the 24h customer window. */
export async function sendText(to: string, text: string) {
  return postMessage({
    to,
    type: "text",
    text: { preview_url: false, body: text },
  });
}

/**
 * Send a template message — required to *initiate* a conversation (outside the
 * 24h window). `hello_world` is the default no-parameter sample template.
 */
export async function sendTemplate(
  to: string,
  name = "hello_world",
  language = "en_US",
  components?: TemplateComponent[]
) {
  const template: Record<string, unknown> = { name, language: { code: language } };
  if (components) template.components = components;
  return postMessage({ to, type: "template", template });
}

const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;

/** Resolve a media id to its temporary, auth-protected download URL. */
export async function resolveMedia(
  mediaId: string
): Promise<{ url: string; mime_type: string; file_size?: number }> {
  const { token } = config();
  const res = await fetch(`${GRAPH}/${mediaId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`resolveMedia error (${res.status}): ${data?.error?.message ?? JSON.stringify(data)}`);
  }
  return data;
}

/** Download media bytes from the temporary URL (requires the auth header). */
export async function downloadMedia(
  url: string
): Promise<{ bytes: ArrayBuffer; contentType: string }> {
  const { token } = config();
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`downloadMedia error (${res.status})`);
  const contentType = res.headers.get("content-type") ?? "application/octet-stream";
  const bytes = await res.arrayBuffer();
  return { bytes, contentType };
}

/** Upload media to WhatsApp; returns a media id usable in a message. */
export async function uploadMedia(
  bytes: ArrayBuffer | Uint8Array,
  mimeType: string,
  filename: string
): Promise<string> {
  const { token, phoneNumberId } = config();
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", mimeType);
  form.append("file", new Blob([bytes as BlobPart], { type: mimeType }), filename);
  const res = await fetch(`${GRAPH}/${phoneNumberId}/media`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` }, // do NOT set Content-Type — fetch adds the boundary
    body: form,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`uploadMedia error (${res.status}): ${data?.error?.message ?? JSON.stringify(data)}`);
  }
  return data.id as string;
}

/** Send an image or video message by media id, with an optional caption. */
export async function sendMedia(
  to: string,
  type: "image" | "video",
  mediaId: string,
  caption?: string
) {
  const media: Record<string, unknown> = { id: mediaId };
  if (caption) media.caption = caption;
  return postMessage({ to, type, [type]: media });
}
