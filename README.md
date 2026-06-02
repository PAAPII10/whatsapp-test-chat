# WhatsApp Test Chat

A simple web chat client for the **WhatsApp Cloud API**, built for testing. Send
template + free-form messages, receive replies via webhook, see live chat history,
read receipts, and a typing indicator — all in a WhatsApp-style UI.

Built with **Next.js 16** (App Router), **TypeScript**, **Tailwind CSS v4**, and
**shadcn/ui**.

## Features

- 💬 Two-way chat — initiate with a template, then free-form within the 24h window
- 📥 Inbound messages via webhook, stored locally as chat history
- ⚡ Instant updates over **Server-Sent Events** (no polling lag)
- ✓✓ Delivery ticks (sent / delivered / read) + unread badges
- ⌨️ Outgoing typing indicator + read receipts (sent only when you open a chat)
- 🔁 Forward-looking handlers for **coexistence** `history` backfill and
  `smb_message_echoes` (Business-App mirrored messages)

## Setup

1. Install deps:
   ```bash
   pnpm install
   ```
2. Copy the env template and fill in your credentials from the Meta dashboard
   (**WhatsApp → API Setup**):
   ```bash
   cp .env.local.example .env.local
   ```
   | Var | Where to find it |
   |---|---|
   | `WHATSAPP_TOKEN` | API Setup → temporary token (or a permanent System User token) |
   | `WHATSAPP_PHONE_NUMBER_ID` | API Setup → Phone number ID |
   | `WHATSAPP_BUSINESS_ACCOUNT_ID` | API Setup → WhatsApp Business Account ID |
   | `WEBHOOK_VERIFY_TOKEN` | any string you choose |
   | `GRAPH_API_VERSION` | e.g. `v21.0` |
3. Run:
   ```bash
   pnpm dev
   ```

## Receiving messages (webhook)

WhatsApp must reach your server, so expose it with a tunnel:

```bash
ngrok http 3000
```

In **WhatsApp → Configuration**:

- **Callback URL:** `https://<your-ngrok>.ngrok-free.app/api/webhook`
- **Verify token:** the value of `WEBHOOK_VERIFY_TOKEN`
- Click **Manage** → subscribe to the **`messages`** field.

Also subscribe your app to the WhatsApp Business Account (one-time):

```bash
curl -X POST "https://graph.facebook.com/v21.0/<WABA_ID>/subscribed_apps?access_token=<TOKEN>"
```

> ngrok issues a new URL on each restart — update the Callback URL when it changes.

## Architecture

| Path | Role |
|---|---|
| `app/page.tsx` | Chat UI (conversation list, thread, composer, new-chat dialog) |
| `app/api/webhook/route.ts` | Receives messages, statuses, echoes, history |
| `app/api/send/route.ts` | Send text + template messages |
| `app/api/read/route.ts` | Mark a conversation read (sends WhatsApp receipt) |
| `app/api/typing/route.ts` | Show a typing indicator to the contact |
| `app/api/events/route.ts` | SSE stream for instant UI updates |
| `app/api/messages/route.ts` | Read conversations / a thread |
| `lib/store.ts` | JSON-file message store (swap for a real DB in production) |
| `lib/whatsapp.ts` | WhatsApp Cloud API wrapper |
| `lib/events.ts` | In-process pub/sub for SSE |

## Notes & limitations

- **History is stored locally** (`data/messages.json`) — WhatsApp has no API to
  fetch past chats. The list is built from messages received/sent since the
  webhook went live. For production, replace `lib/store.ts` with a real database.
- Customer **profile photos** are not available via the Cloud API (privacy); only
  the display name is provided.
- The SSE emitter is in-process — fine for a single server, but a multi-instance
  deployment needs a shared pub/sub (e.g. Redis).
- This repo intentionally **does not** commit `.env.local` or `data/`.
