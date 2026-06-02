import { markRead } from "@/lib/whatsapp";
import { getLastInboundMessageId } from "@/lib/store";

// POST /api/typing  { to }
// Shows a "…typing" indicator to the contact (lasts up to 25s, or until the
// next message is sent). Requires a recent inbound message to anchor to.
export async function POST(request: Request) {
  try {
    const { to } = (await request.json()) as { to?: string };
    if (!to) return Response.json({ error: "Missing `to`" }, { status: 400 });

    const waId = String(to).replace(/[^\d]/g, "");
    const messageId = await getLastInboundMessageId(waId);
    if (!messageId) {
      // No inbound message to anchor the indicator to — nothing to do.
      return Response.json({ ok: false, reason: "no inbound message" });
    }

    await markRead(messageId, true);
    return Response.json({ ok: true });
  } catch (err) {
    console.error("Typing error:", err);
    const message = err instanceof Error ? err.message : "Unknown error";
    return Response.json({ error: message }, { status: 500 });
  }
}
