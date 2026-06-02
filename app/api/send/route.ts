import { sendText, sendTemplate } from "@/lib/whatsapp";
import { addMessage } from "@/lib/store";
import { emitChange } from "@/lib/events";

interface SendBody {
  to?: string;
  text?: string;
  template?: string;
  language?: string;
  params?: (string | number)[];
}

// POST /api/send
//   text:     { to, text }
//   template: { to, template, language?, params? }
export async function POST(request: Request) {
  try {
    const { to, text, template, language, params } = (await request.json()) as SendBody;
    if (!to) {
      return Response.json({ error: "Missing `to`" }, { status: 400 });
    }
    const waId = String(to).replace(/[^\d]/g, "");

    let apiResponse: { messages?: { id: string }[] };
    let storedText: string;
    let type: string;

    if (template) {
      const components =
        Array.isArray(params) && params.length
          ? [
              {
                type: "body",
                parameters: params.map((t) => ({ type: "text", text: String(t) })),
              },
            ]
          : undefined;
      apiResponse = await sendTemplate(waId, template, language || "en_US", components);
      storedText = `[template: ${template}]${params?.length ? ` ${params.join(", ")}` : ""}`;
      type = "template";
    } else if (text) {
      apiResponse = await sendText(waId, text);
      storedText = text;
      type = "text";
    } else {
      return Response.json({ error: "Provide `text` or `template`" }, { status: 400 });
    }

    const waMessageId = apiResponse?.messages?.[0]?.id ?? null;
    const record = await addMessage({
      waId,
      direction: "out",
      type,
      text: storedText,
      waMessageId,
      status: "sent",
    });

    emitChange({ type: "message", waId });
    return Response.json({ ok: true, message: record });
  } catch (err) {
    console.error("Send error:", err);
    const message = err instanceof Error ? err.message : "Unknown error";
    return Response.json({ error: message }, { status: 500 });
  }
}
