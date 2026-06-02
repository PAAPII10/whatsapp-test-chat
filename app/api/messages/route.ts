import { getConversations, getMessages } from "@/lib/store";

// GET /api/messages            -> list of conversations
// GET /api/messages?waId=123   -> full thread for one contact
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const waId = searchParams.get("waId");

  if (waId) {
    const messages = await getMessages(waId);
    return Response.json({ messages });
  }

  const conversations = await getConversations();
  return Response.json({ conversations });
}
