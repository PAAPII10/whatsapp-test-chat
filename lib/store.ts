import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

// Simple JSON-file backed message store. Plenty for local testing — no native
// deps, survives server restarts. For production swap this for a real DB.
const DATA_DIR = path.join(process.cwd(), "data");
const DB_FILE = path.join(DATA_DIR, "messages.json");

export type Direction = "in" | "out";

export interface Message {
  id: string;
  waId: string;
  name: string | null;
  direction: Direction;
  type: string;
  text: string;
  waMessageId: string | null;
  status: string;
  timestamp: number;
  // For inbound messages: has the agent read it on the web yet?
  read: boolean;
  // Media (image/video) — null for plain text.
  mediaId: string | null;
  mimeType: string | null;
}

export interface Conversation {
  waId: string;
  name: string | null;
  lastText: string;
  lastType: string;
  lastDirection: Direction;
  timestamp: number;
  unread: number;
}

export interface NewMessage {
  waId: string;
  direction: Direction;
  text: string;
  type?: string;
  waMessageId?: string | null;
  status?: string;
  name?: string | null;
  timestamp?: number;
  read?: boolean;
  mediaId?: string | null;
  mimeType?: string | null;
}

async function readAll(): Promise<Message[]> {
  try {
    const raw = await fs.readFile(DB_FILE, "utf8");
    return JSON.parse(raw) as Message[];
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

async function writeAll(messages: Message[]): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(DB_FILE, JSON.stringify(messages, null, 2));
}

/** Append a message to the store. Idempotent on waMessageId (WhatsApp ids are
 * globally unique), so webhook retries, echoes, and history imports can't create
 * duplicates. */
export async function addMessage(msg: NewMessage): Promise<Message> {
  const messages = await readAll();
  if (msg.waMessageId) {
    const existing = messages.find((m) => m.waMessageId === msg.waMessageId);
    if (existing) return existing;
  }
  const record: Message = {
    id: crypto.randomUUID(),
    waId: msg.waId,
    name: msg.name ?? null,
    direction: msg.direction,
    type: msg.type ?? "text",
    text: msg.text ?? "",
    waMessageId: msg.waMessageId ?? null,
    status: msg.status ?? (msg.direction === "out" ? "sent" : "received"),
    timestamp: msg.timestamp ?? Date.now(),
    // Inbound starts unread; outbound is irrelevant (treated as read).
    read: msg.read ?? msg.direction === "out",
    mediaId: msg.mediaId ?? null,
    mimeType: msg.mimeType ?? null,
  };
  messages.push(record);
  await writeAll(messages);
  return record;
}

/** Update delivery status for an outbound message by its WhatsApp message id. */
export async function updateStatus(waMessageId: string, status: string): Promise<void> {
  const messages = await readAll();
  let changed = false;
  for (const m of messages) {
    if (m.waMessageId === waMessageId) {
      m.status = status;
      changed = true;
    }
  }
  if (changed) await writeAll(messages);
}

/** All messages for one contact, oldest first. */
export async function getMessages(waId: string): Promise<Message[]> {
  const messages = await readAll();
  return messages
    .filter((m) => m.waId === waId)
    .sort((a, b) => a.timestamp - b.timestamp);
}

/** The WhatsApp id of the most recent inbound message from a contact, if any. */
export async function getLastInboundMessageId(waId: string): Promise<string | null> {
  const messages = await readAll();
  const inbound = messages
    .filter((m) => m.waId === waId && m.direction === "in" && m.waMessageId)
    .sort((a, b) => b.timestamp - a.timestamp);
  return inbound[0]?.waMessageId ?? null;
}

/** Conversation summaries (one per contact), most recently active first. */
export async function getConversations(): Promise<Conversation[]> {
  const messages = await readAll();
  const byContact = new Map<string, Message>();
  for (const m of messages) {
    const existing = byContact.get(m.waId);
    if (!existing || m.timestamp > existing.timestamp) {
      byContact.set(m.waId, m);
    }
  }
  // Prefer any known contact name, and tally unread inbound messages.
  const names = new Map<string, string>();
  const unread = new Map<string, number>();
  for (const m of messages) {
    if (m.name) names.set(m.waId, m.name);
    if (m.direction === "in" && m.read === false) {
      unread.set(m.waId, (unread.get(m.waId) ?? 0) + 1);
    }
  }

  return Array.from(byContact.entries())
    .map(([waId, last]) => ({
      waId,
      name: names.get(waId) ?? null,
      lastText: last.text,
      lastType: last.type,
      lastDirection: last.direction,
      timestamp: last.timestamp,
      unread: unread.get(waId) ?? 0,
    }))
    .sort((a, b) => b.timestamp - a.timestamp);
}

/**
 * Mark all inbound messages from a contact as read on the web. Returns the most
 * recent inbound WhatsApp message id so the caller can send a read receipt —
 * or null if there was nothing unread.
 */
export async function markConversationRead(waId: string): Promise<string | null> {
  const messages = await readAll();
  let changed = false;
  let lastInboundId: string | null = null;
  let lastTs = -1;

  for (const m of messages) {
    if (m.waId === waId && m.direction === "in") {
      if (m.read === false) {
        m.read = true;
        changed = true;
      }
      if (m.waMessageId && m.timestamp > lastTs) {
        lastTs = m.timestamp;
        lastInboundId = m.waMessageId;
      }
    }
  }

  if (!changed) return null; // nothing was unread
  await writeAll(messages);
  return lastInboundId;
}
