import { markConversationRead } from "@/lib/store";
import { markRead } from "@/lib/whatsapp";
import { emitChange } from "@/lib/events";

// POST /api/read  { waId }
// Called when the agent opens/views a conversation on the web. Marks its inbound
// messages as read locally and sends a WhatsApp read receipt (blue ticks) to the
// contact — but only if there was something unread.
export async function POST(request: Request) {
  try {
    const { waId } = (await request.json()) as { waId?: string };
    if (!waId) return Response.json({ error: "Missing `waId`" }, { status: 400 });

    const id = String(waId).replace(/[^\d]/g, "");
    const lastInboundId = await markConversationRead(id);

    if (lastInboundId) {
      // Fire the read receipt; don't fail the request if WhatsApp errors.
      markRead(lastInboundId).catch((e) => console.error("markRead failed:", e));
      // Unread count changed — refresh other connected clients.
      emitChange({ type: "read", waId: id });
    }

    return Response.json({ ok: true, marked: lastInboundId !== null });
  } catch (err) {
    console.error("Read error:", err);
    const message = err instanceof Error ? err.message : "Unknown error";
    return Response.json({ error: message }, { status: 500 });
  }
}
