import { EventEmitter } from "node:events";

// A single process-wide emitter shared across route handlers. Stashed on
// globalThis so it survives dev hot-reloads (and stays a singleton).
const g = globalThis as unknown as { __waEmitter?: EventEmitter };
export const emitter = g.__waEmitter ?? (g.__waEmitter = new EventEmitter());
emitter.setMaxListeners(0); // many concurrent SSE clients

export interface ChangeEvent {
  type: "message" | "status" | "read";
  waId?: string;
}

/** Notify all connected SSE clients that data changed. */
export function emitChange(event: ChangeEvent) {
  emitter.emit("change", event);
}
