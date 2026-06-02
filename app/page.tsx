"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Conversation, Message } from "@/lib/store";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useDropzone } from "react-dropzone";
import { Paperclip } from "lucide-react";

// Safety-net poll in case the SSE connection drops; SSE drives instant updates.
const FALLBACK_POLL_MS = 12000;

export default function Home() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const threadRef = useRef<HTMLDivElement>(null);
  const lastTypingRef = useRef(0);
  const activeIdRef = useRef<string | null>(null);
  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);

  // Show a "…typing" indicator to the contact while we compose. Throttled —
  // the indicator lasts ~25s, so re-sending every few seconds keeps it alive.
  function notifyTyping() {
    if (!activeId) return;
    const now = Date.now();
    if (now - lastTypingRef.current < 4000) return;
    lastTypingRef.current = now;
    fetch("/api/typing", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: activeId }),
    }).catch(() => {});
  }

  const loadConversations = useCallback(async () => {
    const res = await fetch("/api/messages");
    const data = await res.json();
    setConversations(data.conversations ?? []);
  }, []);

  const loadThread = useCallback(async (waId: string) => {
    const res = await fetch(`/api/messages?waId=${waId}`);
    const data = await res.json();
    const msgs: Message[] = data.messages ?? [];
    setMessages(msgs);
    // Thread is open: mark any unread inbound as read (sends WhatsApp receipt).
    if (msgs.some((m) => m.direction === "in" && !m.read)) {
      fetch("/api/read", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ waId }),
      }).catch(() => {});
    }
  }, []);

  // Initial + on conversation switch.
  useEffect(() => {
    loadConversations();
  }, [loadConversations]);

  useEffect(() => {
    if (activeId) loadThread(activeId);
    else setMessages([]);
  }, [activeId, loadThread]);

  // SSE: instant updates whenever the server emits a change.
  useEffect(() => {
    const es = new EventSource("/api/events");
    es.onmessage = (e) => {
      let waId: string | undefined;
      try {
        waId = JSON.parse(e.data).waId;
      } catch {
        return; // ping/keepalive frames
      }
      loadConversations();
      const aid = activeIdRef.current;
      if (aid && (!waId || waId === aid)) loadThread(aid);
    };
    // EventSource auto-reconnects on error; nothing to do here.
    return () => es.close();
  }, [loadConversations, loadThread]);

  // Fallback poll in case SSE drops silently.
  useEffect(() => {
    const t = setInterval(() => {
      loadConversations();
      const aid = activeIdRef.current;
      if (aid) loadThread(aid);
    }, FALLBACK_POLL_MS);
    return () => clearInterval(t);
  }, [loadConversations, loadThread]);

  // Auto-scroll to newest.
  useEffect(() => {
    if (threadRef.current) {
      threadRef.current.scrollTop = threadRef.current.scrollHeight;
    }
  }, [messages]);

  async function sendMessage() {
    if (!draft.trim() || !activeId) return;
    setSending(true);
    setError(null);
    try {
      const res = await fetch("/api/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: activeId, text: draft.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to send");
      setDraft("");
      setMessages((m) => [...m, data.message]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to send");
    } finally {
      setSending(false);
    }
  }

  async function uploadFile(file: File) {
    if (!activeId || !file) return;
    setSending(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append("to", activeId);
      fd.append("file", file);
      if (draft.trim()) fd.append("caption", draft.trim());
      const res = await fetch("/api/send-media", { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to send media");
      setDraft("");
      setMessages((m) => [...m, data.message]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to send media");
    } finally {
      setSending(false);
    }
  }

  const { getRootProps, getInputProps, isDragActive, open } = useDropzone({
    accept: { "image/*": [], "video/*": [] },
    multiple: false,
    noClick: true,
    noKeyboard: true,
    onDrop: (accepted) => {
      if (accepted[0]) uploadFile(accepted[0]);
    },
  });

  const active = conversations.find((c) => c.waId === activeId);

  return (
    <div className="grid h-screen grid-cols-[360px_1fr] bg-wa-bg text-wa-text">
      {/* Sidebar */}
      <aside className="flex flex-col border-r border-wa-border bg-wa-sidebar">
        <div className="flex items-center justify-between bg-wa-panel px-4 py-3.5">
          <span className="text-lg font-semibold">Chats</span>
          <Button
            size="sm"
            className="rounded-full bg-wa-green text-white hover:bg-wa-green/90"
            onClick={() => setShowNew(true)}
          >
            + New
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto">
          {conversations.length === 0 && (
            <p className="p-5 text-sm leading-relaxed text-wa-dim">
              No conversations yet. Tap <b>+ New</b> to initiate one with a template.
            </p>
          )}
          {conversations.map((c) => (
            <button
              key={c.waId}
              onClick={() => setActiveId(c.waId)}
              className={cn(
                "flex w-full items-center gap-3 border-b border-wa-border px-4 py-3 text-left transition-colors hover:bg-wa-panel",
                c.waId === activeId && "bg-wa-panel2"
              )}
            >
              <Avatar className="h-11 w-11">
                <AvatarFallback className="bg-wa-green text-white">
                  {(c.name || c.waId).slice(0, 1).toUpperCase()}
                </AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <div className="flex justify-between gap-2">
                  <span className="truncate font-medium">{c.name || `+${c.waId}`}</span>
                  <span
                    className={cn(
                      "shrink-0 text-xs",
                      c.unread > 0 ? "font-medium text-wa-green" : "text-wa-dim"
                    )}
                  >
                    {formatTime(c.timestamp)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={cn(
                      "truncate text-sm",
                      c.unread > 0 ? "text-wa-text" : "text-wa-dim"
                    )}
                  >
                    {c.lastDirection === "out" ? "You: " : ""}
                    {previewText(c)}
                  </span>
                  {c.unread > 0 && (
                    <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-wa-green px-1.5 text-xs font-semibold text-white">
                      {c.unread}
                    </span>
                  )}
                </div>
              </div>
            </button>
          ))}
        </div>
      </aside>

      {/* Chat panel */}
      <main className="flex flex-col bg-wa-bg">
        {!activeId ? (
          <div className="grid flex-1 place-items-center text-center text-wa-dim">
            <div>
              <h2 className="mb-2 text-xl font-semibold text-wa-text">WhatsApp Test Chat</h2>
              <p>Select a conversation, or start a new one with a template message.</p>
            </div>
          </div>
        ) : (
          <div {...getRootProps()} className="relative flex flex-1 flex-col">
            <input {...getInputProps()} />
            {isDragActive && (
              <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center border-4 border-dashed border-wa-green bg-wa-bg/85 text-lg font-medium text-wa-green">
                Drop an image or video to send
              </div>
            )}
            <header className="flex items-center gap-3 border-b border-wa-border bg-wa-panel px-4 py-3">
              <Avatar className="h-10 w-10">
                <AvatarFallback className="bg-wa-green text-white">
                  {(active?.name || activeId).slice(0, 1).toUpperCase()}
                </AvatarFallback>
              </Avatar>
              <div>
                <div className="font-semibold">{active?.name || `+${activeId}`}</div>
                <div className="text-xs text-wa-dim">+{activeId}</div>
              </div>
            </header>

            <div ref={threadRef} className="flex flex-1 flex-col gap-1.5 overflow-y-auto px-4 py-5">
              {messages.map((m) => (
                <MessageBubble key={m.id} m={m} />
              ))}
            </div>

            {error && (
              <div className="bg-destructive/20 px-4 py-2 text-sm text-red-300">{error}</div>
            )}

            <footer className="flex items-center gap-2.5 bg-wa-panel px-4 py-3">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={open}
                disabled={sending}
                title="Attach image or video"
                className="shrink-0 rounded-full text-wa-dim hover:bg-wa-panel2 hover:text-wa-text"
              >
                <Paperclip className="h-5 w-5" />
              </Button>
              <Input
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  notifyTyping();
                }}
                onKeyDown={(e) => e.key === "Enter" && sendMessage()}
                placeholder="Type a message (works within the 24h window)…"
                disabled={sending}
                className="rounded-full border-none bg-wa-panel2 text-wa-text placeholder:text-wa-dim"
              />
              <Button
                onClick={sendMessage}
                disabled={sending || !draft.trim()}
                className="rounded-full bg-wa-green px-6 text-white hover:bg-wa-green/90"
              >
                Send
              </Button>
            </footer>
          </div>
        )}
      </main>

      <NewChatModal
        open={showNew}
        onOpenChange={setShowNew}
        onStarted={(waId) => {
          setShowNew(false);
          setActiveId(waId);
        }}
      />
    </div>
  );
}

function NewChatModal({
  open,
  onOpenChange,
  onStarted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStarted: (waId: string) => void;
}) {
  const [to, setTo] = useState("");
  const [template, setTemplate] = useState("hello_world");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function start() {
    const waId = to.replace(/[^\d]/g, "");
    if (!waId) {
      setErr("Enter a phone number with country code");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch("/api/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: waId, template }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to send");
      onStarted(waId);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to send");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Start a new chat</DialogTitle>
          <DialogDescription>
            The first message must be an approved <b>template</b> (24h-window rule).
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          <div className="grid gap-2">
            <Label htmlFor="to">Recipient (with country code)</Label>
            <Input
              id="to"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder="e.g. 919769538891"
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="template">Template name</Label>
            <Input
              id="template"
              value={template}
              onChange={(e) => setTemplate(e.target.value)}
              placeholder="hello_world"
            />
          </div>
          {err && <p className="text-sm text-red-500">{err}</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={start} disabled={busy} className="bg-wa-green text-white hover:bg-wa-green/90">
            {busy ? "Sending…" : "Send template"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function previewText(c: Conversation): string {
  if (c.lastText) return c.lastText;
  if (c.lastType === "image") return "📷 Photo";
  if (c.lastType === "video") return "🎥 Video";
  return "";
}

function MessageBubble({ m }: { m: Message }) {
  const isMedia = (m.type === "image" || m.type === "video") && !!m.mediaId;
  const meta = (
    <span className="flex items-center gap-1 whitespace-nowrap text-[10px] text-wa-dim">
      {formatTime(m.timestamp)}
      {m.direction === "out" && <StatusTicks status={m.status} />}
    </span>
  );

  if (isMedia) {
    return (
      <div
        className={cn(
          "max-w-[300px] overflow-hidden rounded-lg p-1 shadow-sm",
          m.direction === "out" ? "self-end bg-wa-bubble" : "self-start bg-wa-panel"
        )}
      >
        {m.type === "image" ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={`/api/media/${m.mediaId}`}
            alt={m.text || "image"}
            className="max-h-80 w-full rounded-md object-cover"
          />
        ) : (
          <video src={`/api/media/${m.mediaId}`} controls className="max-h-80 w-full rounded-md" />
        )}
        {m.text && (
          <div className="whitespace-pre-wrap break-words px-1.5 pt-1 text-sm">{m.text}</div>
        )}
        <div className="flex justify-end px-1.5 pb-0.5 pt-1">{meta}</div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "relative max-w-[65%] rounded-lg py-1.5 pl-2.5 text-sm leading-snug shadow-sm",
        m.direction === "out" ? "self-end bg-wa-bubble pr-[4.5rem]" : "self-start bg-wa-panel pr-12"
      )}
    >
      <span className="whitespace-pre-wrap break-words">{m.text}</span>
      <span className="absolute bottom-1 right-2">{meta}</span>
    </div>
  );
}

// WhatsApp-style delivery ticks: ✓ sent, ✓✓ delivered, blue ✓✓ read, ! failed.
function StatusTicks({ status }: { status: string }) {
  if (status === "failed") {
    return <span className="font-semibold text-red-400">!</span>;
  }
  const single = status === "sent";
  const read = status === "read";
  const color = read ? "#53bdeb" : "currentColor";
  return (
    <svg
      viewBox="0 0 18 12"
      className="h-3 w-[18px] shrink-0"
      fill="none"
      stroke={color}
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-label={status}
    >
      <path d={single ? "M3 6.5 L6.5 10 L13 2.5" : "M1 6.5 L4.5 10 L11 2.5"} />
      {!single && <path d="M6.5 6.5 L9.5 10 L16.5 2.5" />}
    </svg>
  );
}

function formatTime(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
