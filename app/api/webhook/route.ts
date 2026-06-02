import { addMessage, updateStatus } from "@/lib/store";
import { emitChange } from "@/lib/events";
import { ensureMediaCached } from "@/lib/media-cache";

// Fire-and-forget: warm the local media cache so the image/video is ready by the
// time the agent opens the chat (avoids the empty-then-pop-in render).
function precache(mediaId: string | null) {
  if (mediaId) ensureMediaCached(mediaId).catch((e) => console.error("precache failed:", e));
}

// Webhook verification: Meta sends a GET with a challenge when you save the
// callback URL in the App dashboard. Echo back hub.challenge if the token matches.
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  if (mode === "subscribe" && token === process.env.WEBHOOK_VERIFY_TOKEN) {
    return new Response(challenge, { status: 200 });
  }
  return new Response("Forbidden", { status: 403 });
}

// A message object as it appears in `messages`, `message_echoes`, or `history`.
interface WAMessage {
  from?: string;
  to?: string;
  id: string;
  type: string;
  timestamp?: string;
  text?: { body: string };
  button?: { text: string };
  interactive?: {
    list_reply?: { title: string };
    button_reply?: { title: string };
  };
  image?: { id: string; mime_type?: string; caption?: string };
  video?: { id: string; mime_type?: string; caption?: string };
  // Present on history messages during coexistence backfill.
  history_context?: { status?: string; from_me?: boolean };
}

interface StatusUpdate {
  id: string;
  status: string;
  recipient_id?: string;
}

interface HistoryEntry {
  threads?: { id: string; messages?: WAMessage[] }[];
}

interface WebhookValue {
  metadata?: { display_phone_number?: string; phone_number_id?: string };
  contacts?: { profile?: { name?: string }; wa_id?: string }[];
  messages?: WAMessage[];
  statuses?: StatusUpdate[];
  message_echoes?: WAMessage[];
  history?: HistoryEntry[];
}

interface WebhookBody {
  entry?: { changes?: { field?: string; value?: WebhookValue }[] }[];
}

const digits = (s: string | undefined) => (s ?? "").replace(/[^\d]/g, "");

function extractText(m: WAMessage): string {
  return (
    m.text?.body ??
    m.button?.text ??
    m.interactive?.list_reply?.title ??
    m.interactive?.button_reply?.title ??
    `[${m.type}]`
  );
}

// Pull media (image/video) details + caption from a message, if any.
function extractMedia(m: WAMessage) {
  const media = m.image ?? m.video;
  const isMedia = m.type === "image" || m.type === "video";
  return {
    mediaId: media?.id ?? null,
    mimeType: media?.mime_type ?? null,
    // For media, the "text" is the caption (often empty); otherwise normal text.
    text: isMedia ? (media?.caption ?? "") : extractText(m),
  };
}

// Incoming events: live messages, status updates, Business-App echoes, and the
// one-time coexistence history backfill.
export async function POST(request: Request) {
  try {
    const body = (await request.json()) as WebhookBody;

    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const value = change.value ?? {};
        const contactName = value.contacts?.[0]?.profile?.name ?? null;
        const bizNumber = digits(value.metadata?.display_phone_number);

        // 1. Live inbound messages from users.
        for (const message of value.messages ?? []) {
          const media = extractMedia(message);
          await addMessage({
            waId: digits(message.from),
            name: contactName,
            direction: "in",
            type: message.type,
            text: media.text,
            mediaId: media.mediaId,
            mimeType: media.mimeType,
            waMessageId: message.id,
            timestamp: message.timestamp ? Number(message.timestamp) * 1000 : Date.now(),
          });
          precache(media.mediaId);
          // We do NOT mark as read here — receipts are sent only when the agent
          // opens the conversation on the web (see /api/read).
          emitChange({ type: "message", waId: digits(message.from) });
        }

        // 2. Delivery/read status updates for messages we sent.
        for (const status of value.statuses ?? []) {
          await updateStatus(status.id, status.status);
          emitChange({ type: "status", waId: status.recipient_id });
        }

        // 3. Echoes: messages sent from the WhatsApp Business App on the same
        //    number (coexistence). Mirrored to us as outbound.
        for (const echo of value.message_echoes ?? []) {
          const waId = digits(echo.to);
          const media = extractMedia(echo);
          await addMessage({
            waId,
            name: contactName,
            direction: "out",
            type: echo.type,
            text: media.text,
            mediaId: media.mediaId,
            mimeType: media.mimeType,
            waMessageId: echo.id,
            status: "sent",
            timestamp: echo.timestamp ? Number(echo.timestamp) * 1000 : Date.now(),
          });
          precache(media.mediaId);
          emitChange({ type: "message", waId });
        }

        // 4. History: one-time backfill of up to ~6 months of 1:1 chats during
        //    coexistence onboarding. Each thread is one contact.
        let importedHistory = false;
        for (const chunk of value.history ?? []) {
          for (const thread of chunk.threads ?? []) {
            for (const m of thread.messages ?? []) {
              const fromDigits = digits(m.from);
              const fromMe =
                m.history_context?.from_me ?? (bizNumber !== "" && fromDigits === bizNumber);
              const waId = fromMe ? digits(m.to) : fromDigits || digits(thread.id);
              const media = extractMedia(m);

              await addMessage({
                waId,
                name: contactName,
                direction: fromMe ? "out" : "in",
                type: m.type,
                text: media.text,
                mediaId: media.mediaId,
                mimeType: media.mimeType,
                waMessageId: m.id,
                status: m.history_context?.status?.toLowerCase() ?? (fromMe ? "sent" : "received"),
                // Historical inbound is already read — don't inflate unread counts.
                read: true,
                timestamp: m.timestamp ? Number(m.timestamp) * 1000 : Date.now(),
              });
              precache(media.mediaId);
              importedHistory = true;
            }
          }
        }
        if (importedHistory) emitChange({ type: "message" });
      }
    }

    return Response.json({ received: true });
  } catch (err) {
    console.error("Webhook error:", err);
    // Always 200 so Meta doesn't retry-storm us during testing.
    return Response.json({ received: true });
  }
}
