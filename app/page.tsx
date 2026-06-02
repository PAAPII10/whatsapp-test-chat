"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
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
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useDropzone } from "react-dropzone";
import { Paperclip, Plus, Loader2, X, Trash2, ZoomIn, ZoomOut, Maximize } from "lucide-react";
import { TransformWrapper, TransformComponent } from "react-zoom-pan-pinch";

interface PendingMedia {
  id: string;
  file: File;
  url: string;
  caption: string;
  kind: "image" | "video";
}

// Keep the OS file picker broad so any image/video (incl. .mov/.heic) is
// selectable — the server transcodes unsupported formats before sending.
const DROPZONE_ACCEPT = {
  "image/*": [],
  "video/*": [],
};
const UNSUPPORTED_MSG = "Only images and videos can be sent.";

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
  const [lightbox, setLightbox] = useState<string | null>(null);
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

  // Auto-scroll to the bottom on a conversation switch / first load, and when
  // a genuinely new message arrives. A plain refresh (SSE/poll re-fetching the
  // same messages) reassigns the array but doesn't change its last id, so we
  // leave the scroll position alone and don't yank the user down while reading.
  const lastSeenRef = useRef<{ id: string | null; len: number }>({ id: null, len: 0 });
  useEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    const lastId = messages.length ? messages[messages.length - 1].id : null;
    const prev = lastSeenRef.current;
    const isNew = prev.id !== lastId || messages.length > prev.len;
    lastSeenRef.current = { id: lastId, len: messages.length };
    if (isNew) el.scrollTop = el.scrollHeight;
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

  // Staged media awaiting review/captioning before send.
  const [pending, setPending] = useState<PendingMedia[]>([]);
  const [mediaProgress, setMediaProgress] = useState<{ done: number; total: number } | null>(null);

  const addFiles = useCallback((files: File[]) => {
    // Accept any image/video — the server transcodes unsupported formats
    // (.mov -> mp4, .heic -> jpeg) before sending to WhatsApp.
    const media = files.filter((f) => f.type.startsWith("image/") || f.type.startsWith("video/"));
    const rejected = files.filter((f) => !media.includes(f));
    if (rejected.length) {
      setError(`${rejected.map((f) => f.name).join(", ")}: ${UNSUPPORTED_MSG}`);
    }
    const items = media.map<PendingMedia>((f) => ({
      id: crypto.randomUUID(),
      file: f,
      url: URL.createObjectURL(f),
      caption: "",
      kind: f.type.startsWith("video/") ? "video" : "image",
    }));
    if (items.length) setPending((p) => [...p, ...items]);
  }, []);

  const { getRootProps, getInputProps, isDragActive, open } = useDropzone({
    accept: DROPZONE_ACCEPT,
    multiple: true,
    noClick: true,
    noKeyboard: true,
    onDrop: (accepted, rejections) => {
      addFiles(accepted);
      if (rejections.length) {
        setError(`${rejections.map((r) => r.file.name).join(", ")}: ${UNSUPPORTED_MSG}`);
      }
    },
  });

  async function sendAllMedia() {
    if (!activeId || pending.length === 0) return;
    setError(null);
    setMediaProgress({ done: 0, total: pending.length });
    try {
      for (let i = 0; i < pending.length; i++) {
        const item = pending[i];
        const fd = new FormData();
        fd.append("to", activeId);
        fd.append("file", item.file);
        if (item.caption.trim()) fd.append("caption", item.caption.trim());
        const res = await fetch("/api/send-media", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to send media");
        setMessages((m) => [...m, data.message]);
        setMediaProgress({ done: i + 1, total: pending.length });
      }
      pending.forEach((p) => URL.revokeObjectURL(p.url));
      setPending([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to send media");
    } finally {
      setMediaProgress(null);
    }
  }

  function cancelMedia() {
    pending.forEach((p) => URL.revokeObjectURL(p.url));
    setPending([]);
  }

  async function handleDelete(id: string) {
    if (
      !confirm(
        "Delete this message? It stays on the recipient's WhatsApp — this only removes it from this app."
      )
    )
      return;
    setMessages((m) => m.filter((x) => x.id !== id));
    try {
      await fetch(`/api/messages?id=${id}`, { method: "DELETE" });
    } catch {
      // next refresh will restore it if the server delete failed
    }
  }

  const active = conversations.find((c) => c.waId === activeId);

  return (
    <div className="grid h-screen grid-cols-[360px_1fr] bg-wa-bg text-wa-text">
      {/* Sidebar */}
      <aside className="flex min-h-0 flex-col overflow-hidden border-r border-wa-border bg-wa-sidebar">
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

        <ScrollArea className="flex-1">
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
        </ScrollArea>
      </aside>

      {/* Chat panel */}
      <main className="flex min-h-0 flex-col overflow-hidden bg-wa-bg">
        {!activeId ? (
          <div className="grid flex-1 place-items-center text-center text-wa-dim">
            <div>
              <h2 className="mb-2 text-xl font-semibold text-wa-text">WhatsApp Test Chat</h2>
              <p>Select a conversation, or start a new one with a template message.</p>
            </div>
          </div>
        ) : (
          <div {...getRootProps()} className="relative flex min-h-0 flex-1 flex-col">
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

            <ScrollArea viewportRef={threadRef} className="min-h-0 flex-1">
              <div className="flex flex-col gap-1.5 px-4 py-5">
                {messages.map((m) => (
                  <MessageBubble
                    key={m.id}
                    m={m}
                    onDelete={handleDelete}
                    onPreview={setLightbox}
                  />
                ))}
              </div>
            </ScrollArea>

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

      <MediaComposer
        items={pending}
        setItems={setPending}
        onAddMore={open}
        onSend={sendAllMedia}
        onCancel={cancelMedia}
        progress={mediaProgress}
      />

      {lightbox && <Lightbox src={lightbox} onClose={() => setLightbox(null)} />}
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

function MediaComposer({
  items,
  setItems,
  onAddMore,
  onSend,
  onCancel,
  progress,
}: {
  items: PendingMedia[];
  setItems: Dispatch<SetStateAction<PendingMedia[]>>;
  onAddMore: () => void;
  onSend: () => void;
  onCancel: () => void;
  progress: { done: number; total: number } | null;
}) {
  const [idx, setIdx] = useState(0);
  const sending = progress !== null;
  const open = items.length > 0;
  const current = items[Math.min(idx, items.length - 1)];

  useEffect(() => {
    if (idx > items.length - 1) setIdx(Math.max(0, items.length - 1));
  }, [items.length, idx]);

  const updateCaption = (id: string, caption: string) =>
    setItems((prev) => prev.map((p) => (p.id === id ? { ...p, caption } : p)));

  const removeItem = (id: string) =>
    setItems((prev) => {
      const it = prev.find((p) => p.id === id);
      if (it) URL.revokeObjectURL(it.url);
      return prev.filter((p) => p.id !== id);
    });

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o && !sending) onCancel();
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            Send {items.length} {items.length === 1 ? "file" : "files"}
          </DialogTitle>
        </DialogHeader>

        {current && (
          <div className="flex flex-col gap-3">
            <div className="flex h-64 items-center justify-center overflow-hidden rounded-md bg-black/40">
              {current.kind === "image" ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={current.url} alt="" className="max-h-64 max-w-full object-contain" />
              ) : (
                <video src={current.url} controls className="max-h-64 max-w-full" />
              )}
            </div>

            <Input
              value={current.caption}
              onChange={(e) => updateCaption(current.id, e.target.value)}
              placeholder="Add a caption…"
              disabled={sending}
            />

            <div className="flex gap-2 overflow-x-auto pb-1">
              {items.map((it, i) => (
                <div key={it.id} className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => setIdx(i)}
                    className={cn(
                      "h-14 w-14 overflow-hidden rounded-md border-2",
                      i === idx ? "border-wa-green" : "border-transparent opacity-70"
                    )}
                  >
                    {it.kind === "image" ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={it.url} alt="" className="h-full w-full object-cover" />
                    ) : (
                      <video src={it.url} className="h-full w-full object-cover" />
                    )}
                  </button>
                  {!sending && (
                    <button
                      type="button"
                      onClick={() => removeItem(it.id)}
                      className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-red-500 text-white"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              ))}
              <button
                type="button"
                onClick={onAddMore}
                disabled={sending}
                className="flex h-14 w-14 shrink-0 items-center justify-center rounded-md border-2 border-dashed border-wa-dim text-wa-dim hover:border-wa-green hover:text-wa-green"
              >
                <Plus className="h-5 w-5" />
              </button>
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={sending}>
            Cancel
          </Button>
          <Button
            onClick={onSend}
            disabled={sending || items.length === 0}
            className="bg-wa-green text-white hover:bg-wa-green/90"
          >
            {sending ? (
              <>
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                Sending {progress.done}/{progress.total}…
              </>
            ) : (
              `Send ${items.length}`
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MediaImage({ src, alt, onClick }: { src: string; alt: string; onClick?: () => void }) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div className="flex h-32 w-48 items-center justify-center rounded-md bg-black/30 text-xs text-wa-dim">
        Image unavailable
      </div>
    );
  }
  return (
    <div className="relative min-h-[120px] min-w-[120px]">
      {!loaded && (
        <div className="absolute inset-0 flex items-center justify-center rounded-md bg-black/30">
          <Loader2 className="h-6 w-6 animate-spin text-wa-dim" />
        </div>
      )}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={alt}
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
        onClick={onClick}
        className={cn(
          "max-h-80 w-full rounded-md object-cover transition-opacity",
          loaded ? "opacity-100" : "opacity-0",
          onClick && "cursor-zoom-in"
        )}
      />
    </div>
  );
}

function MediaVideo({ src }: { src: string }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <div className="relative min-h-[140px] min-w-[160px]">
      {!loaded && (
        <div className="absolute inset-0 flex items-center justify-center rounded-md bg-black/30">
          <Loader2 className="h-6 w-6 animate-spin text-wa-dim" />
        </div>
      )}
      <video
        src={src}
        controls
        onLoadedData={() => setLoaded(true)}
        className="max-h-80 w-full rounded-md"
      />
    </div>
  );
}

// Full-screen image preview with zoom (wheel / buttons / double-click / pinch)
// and drag-to-pan once zoomed in.
function Lightbox({ src, onClose }: { src: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const btn =
    "flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-white backdrop-blur transition-colors hover:bg-white/20";

  return (
    <div className="fixed inset-0 z-50 bg-black/90">
      <TransformWrapper
        initialScale={1}
        minScale={1}
        maxScale={8}
        centerOnInit
        doubleClick={{ mode: "toggle", step: 2 }}
        wheel={{ step: 0.2 }}
      >
        {({ zoomIn, zoomOut, resetTransform }) => (
          <>
            <div className="absolute right-4 top-4 z-10 flex gap-2">
              <button type="button" onClick={() => zoomIn()} title="Zoom in" className={btn}>
                <ZoomIn className="h-5 w-5" />
              </button>
              <button type="button" onClick={() => zoomOut()} title="Zoom out" className={btn}>
                <ZoomOut className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={() => resetTransform()}
                title="Reset"
                className={btn}
              >
                <Maximize className="h-5 w-5" />
              </button>
              <button type="button" onClick={onClose} title="Close" className={btn}>
                <X className="h-5 w-5" />
              </button>
            </div>
            <TransformComponent
              wrapperClass="!h-screen !w-screen"
              contentClass="!h-screen !w-screen flex items-center justify-center"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={src}
                alt=""
                className="max-h-[92vh] max-w-[92vw] select-none object-contain"
                draggable={false}
              />
            </TransformComponent>
          </>
        )}
      </TransformWrapper>
    </div>
  );
}

function previewText(c: Conversation): string {
  if (c.lastText) return c.lastText;
  if (c.lastType === "image") return "📷 Photo";
  if (c.lastType === "video") return "🎥 Video";
  return "";
}

function MessageBubble({
  m,
  onDelete,
  onPreview,
}: {
  m: Message;
  onDelete: (id: string) => void;
  onPreview: (src: string) => void;
}) {
  const isMedia = (m.type === "image" || m.type === "video") && !!m.mediaId;
  const meta = (
    <span className="flex items-center gap-1 whitespace-nowrap text-[10px] text-wa-dim">
      {formatTime(m.timestamp)}
      {m.direction === "out" && <StatusTicks status={m.status} />}
    </span>
  );

  const bubble = isMedia ? (
    <div
      className={cn(
        "max-w-[300px] overflow-hidden rounded-lg p-1 shadow-sm",
        m.direction === "out" ? "bg-wa-bubble" : "bg-wa-panel"
      )}
    >
      {m.type === "image" ? (
        <MediaImage
          src={`/api/media/${m.mediaId}`}
          alt={m.text || "image"}
          onClick={() => onPreview(`/api/media/${m.mediaId}`)}
        />
      ) : (
        <MediaVideo src={`/api/media/${m.mediaId}`} />
      )}
      {m.text && (
        <div className="whitespace-pre-wrap break-words px-1.5 pt-1 text-sm">{m.text}</div>
      )}
      <div className="flex justify-end px-1.5 pb-0.5 pt-1">{meta}</div>
    </div>
  ) : (
    <div
      className={cn(
        "relative rounded-lg py-1.5 pl-2.5 text-sm leading-snug shadow-sm",
        m.direction === "out" ? "bg-wa-bubble pr-[4.5rem]" : "bg-wa-panel pr-12"
      )}
    >
      <span className="whitespace-pre-wrap break-words">{m.text}</span>
      <span className="absolute bottom-1 right-2">{meta}</span>
    </div>
  );

  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <div
            className={cn(
              "max-w-[65%]",
              m.direction === "out" ? "self-end" : "self-start"
            )}
          />
        }
      >
        {bubble}
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem variant="destructive" onClick={() => onDelete(m.id)}>
          <Trash2 className="h-4 w-4" />
          Delete message
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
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
