# Quest Printer — Design Specification

**Date:** 2026-12-17  
**Project:** `/Users/sean/sites/quest-printer`  
**Target Hardware:** Android tablet/phone (Chrome) + PeriPage A6 BLE thermal printer (`PeriPage_E04E_BLE`, firmware `V1.44_203dpi`, serial `A61948195937`, 384 dots / 58mm thermal paper)  
**Deployment:** Static HTTPS PWA + Netlify Functions (`.mts`) + Neon Postgres (`@neondatabase/serverless`)

---

## 1. Purpose & Core Experience

Quest Printer is a party mission dispenser built around a PeriPage pocket thermal printer and an Android tablet kiosk.

- **Guest flow (`/`):** A guest walks up to the tablet next to the printer and presses one oversized tactile **"PRINT MISSION"** button. The printer spits out a classified secret-agent dossier slip with a unique mission. The mission text is **eyes-only on paper** — the tablet screen shows an animated dispatch confirmation (`TRANSMITTING DIRECTIVE #14...` → `PRINTED // TEAR & CONCEAL`) without revealing the mission text to people standing nearby.
- **Host remote flow (`/host`):** From their own phone anywhere at the party, the host opens `/host`, authenticates with a Host PIN, and adds, edits, enables/disables, removes, or queues ("Up Next") missions in real time. Changes sync live to the kiosk tablet within ~2.5 seconds (and immediately on the next button press). The host also sees remaining deck count, live dealt history, and the printer's last-reported connection and battery percentage.
- **Local tablet Host Drawer:** Long-pressing (2s) or 5-tapping the corner agency emblem on the tablet opens the local Host Drawer for BLE pairing, printer darkness, tear-bar paper feed length, graphic vs. plain-text fallback mode, Simulator/Demo mode (384px live slip preview), test print, BLE diagnostics log, and a QR code linking to `/host`.
- **Offline party resilience:** The tablet mirrors the synced mission deck in `localStorage`. If party Wi-Fi drops, guests can keep printing without interruption; dealt missions are queued in an idempotent local outbox and reconciled automatically when Wi-Fi returns.

---

## 2. Architecture Overview

The application is a single Vite + React + TypeScript PWA deployed on Netlify alongside Netlify Functions (`.mts`) backed by Neon Postgres (`@neondatabase/serverless`, compatible with legacy Netlify accounts).

```text
┌───────────────────────────┐       Web Bluetooth (0xff00)       ┌─────────────────────────┐
│   Android Tablet Kiosk    │ ◄────────────────────────────────► │   PeriPage A6 BLE       │
│   Route: / (PWA + Canvas) │   ff02 write / ff01 reply / ff03   │   384 dots, 203 DPI     │
│   + Local Host Drawer     │                                    └─────────────────────────┘
└─────────────┬─────────────┘
              │ Poll /api/state (2.5s) + pre-print sync (1.2s timeout)
              │ POST /api/deck/deal (after BLE success) + /api/printer-status
              ▼
┌───────────────────────────┐       @neondatabase/serverless     ┌─────────────────────────┐
│   Netlify Functions       │ ◄────────────────────────────────► │   Neon Postgres         │
│   netlify/functions/*.mts │                                    │   party_state, missions │
└─────────────▲─────────────┘                                    │   dealt_log             │
              │ Host CRUD + Queue Next + Reshuffle (X-Host-Pin)  └─────────────────────────┘
┌─────────────┴─────────────┐
│   Host Phone UI           │
│   Route: /host            │
└───────────────────────────┘
```

### Module Boundaries

1. **`src/printer/` (Pure TypeScript, zero React imports)**
   - `protocol.ts` — Pure byte encoders/decoders for PeriPage A6 commands, replies, and `ff03` credit flow control.
   - `rasterizer.ts` — 384px-wide `ImageData` → 1-bit monochrome MSB-first byte packer and horizontal band slicer.
   - `transport.ts` — `PrinterTransport` interface + `CreditPacer` flow-control state machine.
   - `ble-transport.ts` — Web Bluetooth GATT transport (`PeriPage` name prefix, `0xff00` service).
   - `mock-transport.ts` — Simulated printer transport for desktop/demo testing without hardware; captures rendered slip data URLs.
   - `peripage-client.ts` — High-level print orchestration (info queries, darkness, raster print job, plain-text fallback, 60s battery/keepalive timer, single-flight lock, disconnect recovery).

2. **`src/slip/` (Pure TypeScript + HTML5 Canvas)**
   - `dossier-renderer.ts` — Renders a 384px-wide black-and-white classified dossier slip onto an offscreen canvas, returning `ImageData` and preview data URL.
   - `text-wrap.ts` — Deterministic canvas word-wrapping (handles long words, punctuation, and font-size scaling for long missions).

3. **`src/missions/` (Pure TypeScript)**
   - `default-missions.ts` — The canonical 39 default missions (with light typo cleanup).
   - `deck.ts` — Pure deck selection, Fisher-Yates shuffle, queue-next precedence, cycle reshuffle, and failure-safe commit helpers.

4. **`src/sync/` (Pure TypeScript)**
   - `types.ts` — Shared API & store types (`PartySnapshot`, `HostSnapshot`, `Mission`, `DealtEntry`, `PrinterTelemetry`, `PendingDeal`).
   - `remote-store.ts` — Remote sync client with `localStorage` mirror, 2.5s polling, 1.2s pre-print sync, and idempotent `pendingDeals` outbox.
   - `local-store.ts` — Local-only fallback store (`localStorage` + `BroadcastChannel`) used automatically in local dev when `/api/state` is unavailable (404/503).

5. **`src/components/` & `src/routes/` (React UI)**
   - `KioskPage.tsx` (`/`): Dark espionage terminal UI, printer status pill, Wake Lock hook, oversized tactile print button, eyes-only dispatch animation, cooldown countdown, hidden emblem unlock gesture.
   - `HostDrawer.tsx`: Slide-over local tablet controls (Printer BLE tab, Missions quick tab, Deck/Log tab, QR code to `/host`, Simulator slip preview).
   - `HostPage.tsx` (`/host`): Mobile-first PIN-protected remote host dashboard (live mission list, add mission + "Queue Next" toggle, edit/enable/disable/delete, live dealt history, reshuffle/reset, cooldown setting, live printer telemetry).

6. **`netlify/functions/` & `server/` (Backend)**
   - `server/db.ts` — Neon Postgres connection helper (`@neondatabase/serverless`) + idempotent schema bootstrap & default-39 seed.
   - `server/auth.ts` — Constant-time `X-Host-Pin` verification against `HOST_PIN` env var (fails closed with 503 if `HOST_PIN` unset).
   - `server/party-service.ts` — Transactional SQL operations (`getState`, `getHostState`, `addMission`, `updateMission`, `deleteMission`, `dealMission`, `reshuffleDeck`, `resetParty`, `updateSettings`, `updatePrinterStatus`), cleanly unit-testable with an injectable SQL client.
   - `netlify/functions/api.mts` — Modern Netlify Function v2 router mapped to `/api/*` via `config.path`.

---

## 3. PeriPage A6 BLE Protocol Specification

Verified directly against Sean's `PeriPage_E04E_BLE` (`V1.44_203dpi`, serial `A61948195937`):

### GATT Layout
- **Filter:** `{ namePrefix: "PeriPage" }` with `optionalServices: ["0000ff00-0000-1000-8000-00805f9b34fb"]`. Host Drawer also offers an "All Bluetooth Devices" fallback scan toggle in case a printer advertises a non-standard name.
- **Service:** `0000ff00-0000-1000-8000-00805f9b34fb`
- **Characteristics:**
  - `0000ff01-0000-1000-8000-00805f9b34fb` (`notify`) — Command replies.
  - `0000ff02-0000-1000-8000-00805f9b34fb` (`write-without-response`, `write`) — Outbound commands and raster data.
  - `0000ff03-0000-1000-8000-00805f9b34fb` (`notify`) — Credit-based flow control.

### Commands & Responses
| Operation | Outbound Hex | Reply on `ff01` |
|---|---|---|
| Query device name | `10 ff 30 11` | UTF-8 string (e.g. `PeriPage_E04E`) |
| Query firmware | `10 ff 20 f1` | UTF-8 string (e.g. `V1.44_203dpi`) |
| Query serial | `10 ff 20 f2` | UTF-8 string (e.g. `A61948195937`) |
| Query battery | `10 ff 50 f1` | 2 bytes; `byte[1]` = 0..100% (e.g. `00 1b` = 27%) |
| Set concentration | `10 ff 10 00 <lvl>` | None (`00`=light, `01`=normal, `02`=dark) |
| Init / reset job | `10 ff fe 01` | None |
| Print raster band | `1d 76 30 00 30 00 <hLo> <hHi> <48*h bytes>` | None (`0x30 0x00` = 48 bytes = 384 dots; `h` little-endian) |
| Feed paper | `1b 4a <dots>` | None (default `0x60` = 96 dots; configurable 40–180) |
| Finalize job | `10 ff fe 45` | None |

### Flow Control (`ff03`) & Pacing
1. Upon connecting, subscribe to `ff01` and `ff03` notifications before writing anything.
2. Parse `ff03` notifications:
   - `[0x01, n]` → add `n` credits to the credit bucket (initial handshake sends `01 04` = 4 credits; each processed packet returns `01 01`).
   - `[0x02, lo, hi]` → set `maxChunkBytes = lo | (hi << 8)` clamped to `[20, 512]` (initial handshake sends `02 64 00` = 100 bytes).
3. Wait up to 500ms after subscribing for initial `ff03` credits.
   - **Credit mode (normal):** Split every outbound payload into `<= maxChunkBytes` chunks. Before writing each chunk to `ff02` (`writeValueWithoutResponse`, falling back to `writeValueWithResponse` if unsupported), decrement 1 credit; if `credits === 0`, await the next `ff03` credit notification with a 3000ms timeout (throws `PrinterTimeoutError` on stall so UI never hangs).
   - **Fallback paced mode:** If no `ff03` handshake arrives within 500ms, write 20-byte chunks with `writeValueWithResponse` (or 25ms inter-chunk delay) so alternate PeriPage revisions still work.
4. **Raster band slicing:** Split full slip bitmaps into horizontal bands of at most **48 rows** (`48 * 48 = 2304` bytes per `1d 76 30` command) to stay comfortably within the printer's internal buffer.
5. **Keepalive & Battery:** Every 60 seconds while connected and idle (never during an active print), query `10 ff 50 f1` to refresh the battery badge and help prevent printer auto-sleep.
6. **Disconnect handling:** On `gattserverdisconnected`, immediately reject any in-flight waiters with `PrinterDisconnectedError`, clear active locks, and mark disconnected. Pressing Print while disconnected with a previously paired `BluetoothDevice` attempts one silent `device.gatt.connect()` before falling back to a clear 1-tap "RECONNECT PRINTER" CTA.

### Plain-Text Fallback Mode
Selectable in Host Drawer (`Dossier Graphic` default vs. `Plain Text` fallback). Plain-text mode encodes:
- `10 ff fe 01`
- ASCII-sanitized text wrapped to 32 columns:
  ```text
  ================================
   TOP SECRET // DIRECTIVE #014
  ================================

  <wrapped mission text>

  [ ] COMPLETE  [ ] BURN AFTER
  --------------------------------
  ```
- `1b 4a <feedDots>` + `10 ff fe 45`.

---

## 4. Classified Dossier Slip Layout (384px Canvas)

Rendered onto an offscreen HTML5 `<canvas>` of width `384px`, pure `#000000` foreground on `#ffffff` background, rasterized with luminance threshold `< 160` (MSB-first, `1` = black dot):

1. **Top margin:** 12px white.
2. **Classified Banner:** 384px × 44px solid black bar with centered white bold monospace text: `TOP SECRET // EYES ONLY`.
3. **Header Metadata:** 10px padding below banner; monospace bold row: `DIRECTIVE #014` (left-aligned) and `CLEARANCE: PARTY` (right-aligned), followed by a 2px solid black rule.
4. **Dossier Box:** Inset 8px from left/right edges, 3px outer border + 1px inner border (3px gap), 16px internal padding.
   - Label inside top of box: `YOUR ASSIGNMENT:` in crisp 14px bold uppercase monospace with thin underline.
   - Mission body: bold sans-serif (`26px` line-height `34px` for missions ≤ 110 chars; `22px` line-height `30px` for missions > 110 chars). Deterministic word-wrap breaks oversized tokens gracefully so no text is ever clipped horizontally.
5. **Footer Status:** Below box: `[ ] COMPLETE` (left) and `[ ] BURN AFTER` (right) in 16px bold monospace.
6. **Tear Line:** 16px below footer, dashed horizontal line (`- - - - - - - - - -`) + 12px bottom white padding.
7. **Paper Feed:** Printer feeds `feedDots` (default 96 dots) after the slip so the tear line clears the metal tear bar.

---

## 5. Canonical 39 Default Missions

Preloaded in `src/missions/default-missions.ts` (and seeded into Neon Postgres on first boot), with light typo cleanup (`everytime` → `every time`, `—-` → `—`, extra spaces collapsed, trailing empty bullet removed):

1. Pickpocket or reverse pickpocket someone
2. Try to start a conga line
3. Stop a conga line from starting
4. If everyone is inside, get everyone outside
5. Ask everyone for a password they've been given
6. Find someone who responds to Marco Polo
7. Start a rumor about Nat
8. Be the flirt of the party and flirt with as many people as you can—eye contact, winks, and compliments count!
9. Spill a drink on someone—without fucking up their costume—and tell them they've been baptized
10. Recruit people for a pyramid scheme you've created
11. Read a book aloud like a librarian at story time and get 3 people to listen
12. Guess people's zodiac sign until you get one right
13. Hold a fake election or raffle
14. Do a yoga pose
15. Make some art and tell someone about it
16. Start singing a well known song and get people to sing along
17. Drop something and get someone else to pick it up for you
18. Pretend to hear something and convince someone they hear it too
19. Start talking in rhymes and get someone to follow along without telling them the mission
20. Start a round of applause and get the room to go along with you
21. Get someone to help you cure your hiccups
22. Convince someone that something is voice activated and have them try it
23. Ask 3 people to kiss you
24. Convince a player to remove an article of clothing
25. Fall over and get someone to help you up
26. Get someone to show you a scar on their body
27. Wink and get someone to wink back
28. Get someone to take a sip of your drink
29. Turn off all the lights for at least 10 seconds
30. Get someone to pick you up
31. Convince someone to sit on your lap or give you their seat—extra points for interrupting a conversation to do it
32. Get someone to lie down on the floor with you
33. Get someone to start dancing
34. Start with something small like a button or coin and get people to trade you for something
35. Slip the word penetrate into the same conversation 3 times
36. Speak only through a sock puppet who introduces you as its son
37. Recruit people to help you find your keys
38. Get someone to swap outfits with you
39. Carry a roll of toilet paper around and give a square out every time you agree with someone

---

## 6. Real-Time Remote Host Sync & Database Schema

### Neon Postgres Schema (`server/schema.sql`)

```sql
CREATE TABLE IF NOT EXISTS party_state (
  id TEXT PRIMARY KEY DEFAULT 'default',
  version BIGINT NOT NULL DEFAULT 1,
  next_directive_num INT NOT NULL DEFAULT 1,
  cooldown_seconds INT NOT NULL DEFAULT 5 CHECK (cooldown_seconds BETWEEN 0 AND 30),
  printer_status JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS missions (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL CHECK (char_length(btrim(text)) BETWEEN 1 AND 500),
  enabled BOOLEAN NOT NULL DEFAULT true,
  in_deck BOOLEAN NOT NULL DEFAULT true,
  queue_order INT NULL,
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ NULL
);

CREATE TABLE IF NOT EXISTS dealt_log (
  id BIGSERIAL PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  directive_num INT NOT NULL,
  mission_id TEXT NULL REFERENCES missions(id) ON DELETE SET NULL,
  mission_text TEXT NOT NULL,
  dealt_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### API Endpoints (`/api/*` via `netlify/functions/api.mts`)

All JSON responses set `Cache-Control: no-store`.

| Method & Path | Auth | Behavior |
|---|---|---|
| `GET /api/state?since=<ver>` | Kiosk (public) | Returns `{ unchanged: true, version }` if `since` matches current `version`, else `{ unchanged: false, version, nextDirectiveNum, cooldownSeconds, missions }` (only non-deleted missions; does NOT expose `dealtLog`). |
| `GET /api/host/state` | `X-Host-Pin` | Returns full host snapshot: `{ version, nextDirectiveNum, cooldownSeconds, printerStatus, missions, dealtLog }` (latest 100 dealt entries, newest first). |
| `POST /api/auth/verify` | `X-Host-Pin` | Validates PIN via constant-time SHA-256 digest compare (`crypto.timingSafeEqual`). Returns `200 { ok: true }` or `401`. |
| `POST /api/missions` | `X-Host-Pin` | Body `{ text, queueNext?: boolean }`. Sanitizes/validates 1–500 chars. Inserts with `enabled = true, in_deck = true` and optional `queue_order = COALESCE(MAX(queue_order), 0) + 1`. Bumps `version`. |
| `PATCH /api/missions/:id` | `X-Host-Pin` | Body `{ text?, enabled?, queueNext? }`. Updating `enabled: false` also sets `in_deck = false, queue_order = NULL`; re-enabling sets `in_deck = true`. Toggling `queueNext: true` assigns next `queue_order` (and sets `enabled = true, in_deck = true`); `false` clears `queue_order`. Bumps `version`. |
| `DELETE /api/missions/:id` | `X-Host-Pin` | Soft-deletes (`deleted_at = now(), enabled = false, in_deck = false, queue_order = NULL`). Bumps `version`. |
| `POST /api/deck/deal` | Kiosk | Body `{ missionId, clientDirectiveNum?, idempotencyKey, dealtAt? }`. Transactional: if `idempotencyKey` already exists in `dealt_log`, returns existing record + current state. Otherwise looks up `missions` row (`deleted_at IS NULL`), copies `mission_text` server-side (never trusts client text), allocates `directiveNum = GREATEST(next_directive_num, COALESCE(clientDirectiveNum, next_directive_num))`, updates `next_directive_num = directiveNum + 1`, marks `in_deck = false, queue_order = NULL`, inserts `dealt_log`, and if zero active `enabled = true AND in_deck = true` missions remain, automatically reshuffles all active `enabled = true` missions back to `in_deck = true`. Bumps `version`. |
| `POST /api/deck/reshuffle` | `X-Host-Pin` | Sets `in_deck = true, queue_order = NULL` for all non-deleted `enabled = true` missions. Bumps `version`. |
| `POST /api/deck/reset` | `X-Host-Pin` | Restores all 39 canonical default missions (restoring original `text`, `enabled = true, in_deck = true, deleted_at = NULL, queue_order = NULL` via upsert), soft-deletes custom missions, resets `next_directive_num = 1`, clears `dealt_log`. Bumps `version`. |
| `PATCH /api/settings` | `X-Host-Pin` | Body `{ cooldownSeconds }`, validated integer `0..30`. Bumps `version`. |
| `POST /api/printer-status` | Kiosk | Body `{ connected, battery, name, firmware }` (strictly validated/clamped). Updates `party_state.printer_status` with server `updatedAt` without bumping deck `version`. |

### Security & Auth Rules
- **Threat model:** Home party deployment on a public HTTPS URL (required by Web Bluetooth). Primary goal is preventing curious guests from tampering with the mission list or reading the dealt history while keeping the tablet kiosk zero-friction to open.
- `HOST_PIN` environment variable is required for all `X-Host-Pin`-protected routes (`/api/auth/verify`, `/api/host/state`, `/api/missions*`, `/api/deck/reshuffle`, `/api/deck/reset`, `/api/settings`). If `HOST_PIN` is missing or empty, protected endpoints fail closed with `503 Service Unavailable`.
- PIN comparison hashes both inputs with SHA-256 and compares with `crypto.timingSafeEqual` (no timing or length leak).
- **Never embed the PIN in URLs or QR codes.** The tablet's Host Drawer QR code encodes only `<origin>/host`; the host enters the PIN on their phone once (stored in `sessionStorage`, or `localStorage` only if they check "Keep signed in on this phone").
- **Cold-start schema bootstrap:** `server/db.ts` runs DDL (`CREATE TABLE IF NOT EXISTS ...`) once per function instance (cached promise) and seeds the 39 defaults inside a transaction gated by `INSERT INTO party_state (id) VALUES ('default') ON CONFLICT (id) DO NOTHING RETURNING id` — so concurrent cold starts never race and deleted defaults are never resurrected.
- **Kiosk endpoints (`POST /api/deck/deal`, `POST /api/printer-status`):** Strictly validated inputs (`missionId` must match a live `missions` row; `mission_text` is copied server-side from Postgres; `printer_status` fields are type/length/range clamped), plus Netlify Function `rateLimit` protection on `/api/*`.
- All SQL uses parameterized `@neondatabase/serverless` tagged templates (`sql\`...\``); no string interpolation.
- Request bodies are capped at 8 KB; strings are trimmed and stripped of ASCII control characters (except spaces).
- `netlify.toml` adds `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `X-Frame-Options: DENY`.

### Sync & Offline Mechanics
1. **Kiosk polling:** Polls `GET /api/state?since=<version>` every 2.5 seconds while visible (`document.visibilityState === 'visible'`). Always flushes any queued `pendingDeals` **before** applying a remote snapshot, and overlays any still-unflushed `pendingDeals` onto the local `in_deck` view so offline prints are never re-dealt before reconciliation.
2. **Pre-print fresh check:** When a guest presses **PRINT MISSION**, the kiosk first flushes any `pendingDeals` (if online) and runs a quick `GET /api/state?since=<version>` with a **1200ms timeout** before selecting the mission. If the host added, queued, or deleted a mission a second ago, the tablet immediately reflects it. If offline or slow, it falls back seamlessly to its cached deck.
3. **Deck selection rule:**
   - First check enabled, non-deleted missions with `queue_order != null`, sorted by `queue_order ASC` (FIFO "Queue Next" priority).
   - Otherwise pick uniformly at random from enabled, non-deleted missions with `in_deck === true`.
   - If zero `in_deck` missions remain locally (e.g. offline cycle wrap), refill `in_deck = true` on all enabled missions and pick randomly.
   - If zero enabled missions exist at all, show a clear `"NO ACTIVE DIRECTIVES — CONTACT HANDLER"` message without printing.
4. **Failure-safe print commit:**
   - The mission is **not** marked dealt until the BLE print job resolves cleanly.
   - On success, the kiosk immediately marks it dealt locally (with a `crypto.randomUUID()` `idempotencyKey`), persists to `pendingDeals` in `localStorage`, and fires `POST /api/deck/deal`. On HTTP 200, removes it from `pendingDeals` and adopts the server snapshot. Any queued `pendingDeals` flush automatically on reconnect or next poll.
5. **Local-only dev fallback:** If `/api/state` returns `404` or `503` (e.g., running `npm run dev` without `netlify dev` / `DATABASE_URL`), `PartyStore` cleanly detects local mode and uses `localStorage` + `BroadcastChannel('quest-printer-sync')` so `/` and `/host` still sync in real time across tabs on the same browser.

---

## 7. UI & UX Specification

### Kiosk Screen (`/`)
- **Theme:** Classified dark espionage terminal — deep charcoal/obsidian background (`#0b0d10`), crisp off-white/bone ink (`#e8e4d9`), tactical amber (`#f59e0b`) and dossier crimson (`#dc2626`) accents, monospace headers + high-contrast sans body. Designed to look awesome in a dimly lit party room.
- **Responsive:** Works cleanly in both portrait and landscape on Android phones and tablets without scrolling.
- **Top Status Bar:**
  - Left: small agency emblem (`FIELD TERMINAL // QP-01`) — **long-press 2 seconds or 5 rapid taps within 2.5 seconds** opens the local Host Drawer.
  - Right: compact printer pill — green dot + battery `%` (when connected), `SIMULATOR` badge (in demo mode), or a prominent amber **`CONNECT PRINTER`** button (when disconnected), plus a subtle offline indicator if Wi-Fi is unreachable.
- **Centerpiece:**
  - Framing header: `CLASSIFIED DISPATCH TERMINAL` and subtle active count (`39 DIRECTIVES LOADED`).
  - One giant, tactile, illuminated physical-style button: **`PRINT MISSION`** (high touch target ≥ 220px × 220px circular or hefty rectangular dossier switch with pressed depression animation).
- **Button States:**
  - `idle` (connected or simulator): Ready to press.
  - `disconnected`: Tapping either attempts silent reconnect (if previously paired) or prompts the browser BLE picker directly.
  - `syncing` / `printing`: Animated terminal readout (`TRANSMITTING DIRECTIVE #14...`, pulsing progress bar). Button locked.
  - `complete` (cooldown, default 5s): Bold **`DIRECTIVE #14 PRINTED`** + **`TEAR & CONCEAL`** + countdown bar (`NEXT AGENT IN 4s...`). **Mission text is NEVER shown on the kiosk screen.**
  - `error`: Clear, non-scary retry message (`PRINTER CONNECTION LOST — TAP TO RECONNECT & RETRY`), preserving the undealt mission.
- **Wake Lock:** Acquires `navigator.wakeLock.request('screen')` on first user interaction and re-acquires on `visibilitychange`.

### Local Tablet Host Drawer (on `/`)
Slide-over panel with close button and 3 tabs:
1. **Printer Tab:**
   - Connect / Disconnect button, "Scan All Devices" fallback checkbox, live device name, firmware, serial, and battery %.
   - Darkness selector: `Light` / `Normal` / `Dark`.
   - Tear-bar feed length slider: `40–180 dots` (default `96`).
   - Print mode toggle: `Dossier Graphic (384px)` vs. `Plain Text Fallback`.
   - Simulator / Demo Mode toggle + **Live 384px Slip Preview** (shows exact rendered monochrome bitmap of the last simulated or test slip!).
   - **Test Print** button (prints a calibration slip with directive `#000` without consuming a real mission).
   - Collapsible BLE diagnostics log (last 50 events/hex transitions).
2. **Remote Host Tab:**
   - Scannable **QR code** pointing to `<origin>/host` (rendered locally via a tiny SVG/Canvas QR generator — zero external network image dependency!) + copyable URL.
   - Sync status (`Live Cloud Sync` vs. `Offline Cached` vs. `Local-Only Dev Mode`) + pending outbox count.
3. **Deck / Emergency Local Tab:**
   - Remaining count, quick Reprint button for last printed slip (in case of paper jam; replays local cached slip or host log), local cooldown override when offline.

### Remote Host Phone Dashboard (`/host`)
- **Auth Gate:** Clean PIN keypad / input (`ENTER HANDLER PIN`) verified via `POST /api/auth/verify`. (In local-only dev mode, shows a clear `"Local Dev Mode — No PIN Required"` banner.)
- **Header Status Strip:**
  - Remaining in deck (`27 / 39`), total dealt (`12`), printer telemetry (`PeriPage_E04E · 78% · Online 12s ago` or `Printer Offline`), and sync indicator.
- **Quick Add Bar (always pinned near top):**
  - Text input for new mission + **"Queue Next"** checkbox + **"Add"** button. Submitting immediately inserts into Neon Postgres and updates the tablet within ~2.5s (or immediately on next press).
- **Missions List:**
  - Search/filter (`All`, `In Deck`, `Dealt`, `Disabled`, `Queued`).
  - Each mission row shows:
    - Status badge (`QUEUED #1`, `IN DECK`, `DEALT`, `DISABLED`).
    - Mission text (tap to inline edit).
    - Quick actions: **Queue Next** star/arrow toggle, **Enable/Disable** switch, **Remove** (with 1-tap confirm or undo toast so you don't fat-finger delete at a party).
- **History & Controls Tab:**
  - Live dealt log (`#14 · 9:42 PM · Start a rumor about Nat`) with **Re-add to Deck** or **Queue Again** button.
  - Cooldown duration selector (`0s`, `3s`, `5s`, `10s`).
  - **Reshuffle Deck** button (returns all enabled missions to undealt without clearing history).
  - **Reset to Default 39** button (two-step confirmation).

---

## 8. PWA & Deployment Configuration

- **`vite.config.ts`:** Vite + React + TypeScript + `vite-plugin-pwa` (or clean versioned service worker) caching the app shell and fonts for offline party operation, explicitly excluding `/api/*` from precache/stale cache (`NetworkOnly` for `/api/*`).
- **`public/manifest.webmanifest`:** `display: "standalone"`, dark theme color `#0b0d10`, custom SVG/PNG spy-dossier icons.
- **`netlify.toml`:**
  - `build.command = "npm run build"`, `build.publish = "dist"`, `functions.directory = "netlify/functions"`.
  - SPA fallback rewrite (`/* -> /index.html` status 200) while `/api/*` routes cleanly to `netlify/functions/api.mts`.
  - Security headers (`X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`).
- **Environment variables (documented in `.env.example` and `README.md`):**
  - `DATABASE_URL` — Neon Postgres connection string.
  - `HOST_PIN` — Secret PIN for `/host` remote management.

---

## 9. Testing & Verification Strategy

All core modules are pure TypeScript and covered by **Vitest + `@testing-library/react`** (fast, deterministic, zero hardware needed):

1. **PeriPage Protocol & Flow Control (`src/printer/__tests__/protocol.test.ts`, `credit-pacer.test.ts`):**
   - Exact hex bytes for queries (`10 ff 30 11`, `10 ff 20 f1`, `10 ff 20 f2`, `10 ff 50 f1`), concentration (`10 ff 10 00 xx`), reset (`10 ff fe 01`), raster band headers (`1d 76 30 00 30 00 <hLo> <hHi>` little-endian height), feed (`1b 4a <dots>`, including multi-command split when `dots > 255`), finalize (`10 ff fe 45`).
   - Battery reply parser (`00 1b` → `27%`, bounds clamping, short/malformed packet handling).
   - `ff03` credit state machine: `01 04` + `02 64 00` chunking, credit depletion & resumption on `01 01`, timeout rejection, fallback paced mode when no `ff03` handshake arrives, immediate rejection on disconnect.
   - Plain-text fallback wrapping & non-ASCII sanitization (em-dashes, smart quotes → clean ASCII).
2. **Rasterizer & Slip Renderer (`src/printer/__tests__/rasterizer.test.ts`, `src/slip/__tests__/text-wrap.test.ts`):**
   - 384px width enforcement, MSB-first bit packing, threshold accuracy, exact 48-row band slicing for arbitrary heights (including non-multiples of 48).
   - Word wrapping for short missions, longest mission (#31 / #39), and unbroken 60-character tokens.
3. **Mission Deck & Offline Sync (`src/missions/__tests__/deck.test.ts`, `src/sync/__tests__/remote-store.test.ts`):**
   - Full 39-mission cycle with zero repeats, automatic reshuffle on exhaustion, `queue_order` FIFO precedence over random draw, disabled/deleted exclusion, zero-enabled guard.
   - Offline fallback to cached deck, `pendingDeals` outbox idempotent flush on reconnect, failed print rollback (mission stays in deck).
4. **Backend Service & Auth (`server/__tests__/party-service.test.ts`, `server/__tests__/auth.test.ts`):**
   - Constant-time PIN verification, missing `HOST_PIN` fails closed (503).
   - Transactional deal copies `mission_text` server-side, deduplicates `idempotencyKey`, increments `directive_num`, auto-reshuffles on empty deck.
   - Add / Queue Next / Edit / Disable / Soft-Delete / Reshuffle / Reset bump `version` monotonically.
5. **UI Integration (`src/__tests__/kiosk.test.tsx`, `src/__tests__/host.test.tsx`):**
   - Kiosk button press prints via mock transport, hides mission text on kiosk screen (eyes-only assertion!), enforces cooldown, blocks concurrent presses, preserves mission on print error.
   - Hidden emblem unlock opens Host Drawer; Simulator mode previews rendered slip.
   - Host page PIN gate, real-time add/queue/remove actions, live state updates.
6. **Build Gate:** `npm test`, `npm run typecheck`, `npm run build` must all exit 0 cleanly.
