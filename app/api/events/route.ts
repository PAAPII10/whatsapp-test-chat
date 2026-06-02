import { emitter, type ChangeEvent } from "@/lib/events";

// SSE stream: pushes a message to the browser whenever data changes, so the
// chat list and open thread update instantly instead of polling.
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const encoder = new TextEncoder();
  let onChange: (e: ChangeEvent) => void;
  let heartbeat: ReturnType<typeof setInterval>;

  const stream = new ReadableStream({
    start(controller) {
      const send = (chunk: string) => {
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          // Controller already closed — ignore.
        }
      };

      send("retry: 3000\n\n");
      send("event: ping\ndata: connected\n\n");

      onChange = (e) => send(`data: ${JSON.stringify(e)}\n\n`);
      emitter.on("change", onChange);

      // Keep the connection alive through proxies/idle timeouts.
      heartbeat = setInterval(() => send(": keepalive\n\n"), 25000);

      request.signal.addEventListener("abort", () => {
        clearInterval(heartbeat);
        emitter.off("change", onChange);
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      });
    },
    cancel() {
      clearInterval(heartbeat);
      emitter.off("change", onChange);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
