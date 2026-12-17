# Quest Printer — Design Specification

**Date:** 2026-12-17  
**Project:** `/Users/sean/sites/quest-printer`  
**Target Hardware:** Android tablet/phone (Chrome) + PeriPage A6 BLE thermal printer (`PeriPage_E04E_BLE`, firmware `V1.44_203dpi`, serial `A61948195937`, 384 dots / 58mm thermal paper)  
**Deployment:** Static HTTPS PWA + Netlify Functions (`.mts`) + Neon Postgres (`@neondatabase/serverless`)

---

## 1. Purpose & Core Experience

Quest Printer is a party mission dispenser built around a PeriPage pocket thermal printer and an Android tablet kiosk.

- **Guest flow (`/`):** Once the host enrolls the kiosk tablet one time before the party, guests walk up to the tablet next to the printer and press one oversized tactile **"PRINT MISSION"** button (zero friction, 1 tap). The printer spits out a classified secret-agent dossier slip with a unique mission. The mission text is **eyes-only on paper** — the tablet screen shows an animated dispatch confirmation (`TRANSMITTING DIRECTIVE #014...` → `PRINTED // TEAR & CONCEAL`) without revealing the mission text to people standing nearby.
- **Host remote flow (`/host`):** From their own phone anywhere at the party, the host opens `/host`, signs in once with the Host PIN (exchanged for an expiring, revocable `HttpOnly` session cookie), and adds, edits, enables/disables, removes, or queues ("Up Next") missions in real time. Changes sync live to the kiosk tablet within ~2.5 seconds (and immediately on the next button press). The host also sees remaining deck count, live dealt history, and the printer's last-reported connection and battery percentage.
- **Local tablet Host Drawer:** Long-pressing (2s) or 5-tapping the corner agency emblem on the tablet opens the local Host Drawer in a **PIN-locked state**. Unlocking verifies the Host PIN via `POST /api/kiosk/enroll` (which issues **only** the scoped `qp_kiosk_session` cookie — never a `qp_host_session` cookie) or, when offline, against a locally stored salted PBKDF2-SHA256 verifier saved during enrollment. Once unlocked, it exposes kiosk enrollment, BLE pairing, printer darkness, tear-bar paper feed length, graphic vs. plain-text fallback mode, Simulator/Demo mode (local preview-only 384px slip preview), test print, last-slip reprint, BLE diagnostics log, and a QR code linking to `<origin>/host` (never containing credentials). The drawer auto-relocks on close or after 2 minutes of inactivity and clears sensitive previews/logs from the DOM when locked.
- **Offline party resilience:** The tablet mirrors the synced mission deck in `localStorage`. If party Wi-Fi drops, guests can keep printing without interruption; dealt missions are queued in an idempotent local outbox and reconciled sequentially when Wi-Fi returns.

---

## 2. Architecture Overview

The application is a single Vite + React + TypeScript PWA deployed on Netlify alongside Netlify Functions (`.mts`) backed by Neon Postgres (`@neondatabase/serverless`, compatible with legacy Netlify accounts).

```text
┌───────────────────────────┐       Web Bluetooth (0xff00)       ┌─────────────────────────┐
│   Android Tablet Kiosk    │ ◄────────────────────────────────► │   PeriPage A6 BLE       │
│   Route: / (PWA + Canvas) │   ff02 write / ff01 reply / ff03   │   384 dots, 203 DPI     │
│   + Locked Host Drawer    │                                    └─────────────────────────┘
└─────────────┬─────────────┘
              │ Cookie: qp_kiosk_session (enrolled once by host)
              │ Poll /api/state (2.5s) + pre-print sync (1.2s combined budget)
              │ POST /api/deck/deal (after BLE drain) + /api/printer-status
              ▼
┌───────────────────────────┐       @neondatabase/serverless     ┌─────────────────────────┐
│   Netlify Functions       │ ◄────────────────────────────────► │   Neon Postgres         │
│   netlify/functions/*.mts │   WebSocket Client tx + FOR UPDATE │   party_state, missions │
└─────────────▲─────────────┘                                    │   dealt_log, sessions   │
              │ Cookie: qp_host_session (PIN exchanged once)     │   auth_attempts         │
              │ Poll /api/host/state (3s) + CRUD + Queue Next    └─────────────────────────┘
┌─────────────┴─────────────┐
│   Host Phone UI           │
│   Route: /host            │
└───────────────────────────┘
```

### Module Boundaries

1. **`shared/` (Zero-dependency TypeScript shared by `src/` and `server/`)**
   - `shared/types.ts` — Wire DTOs (`KioskMission`, `HostMission`, `KioskSnapshot`, `HostSnapshot`, `DealtEntry`, `PrinterTelemetry`, `PendingDeal`, `DealResponse`).
   - `shared/default-missions.ts` — The canonical 39 default missions with stable IDs (`default-01`..`default-39`) used for both Neon seeding/reset and local dev fallback.

2. **`src/printer/` (Pure TypeScript, zero React imports)**
   - `protocol.ts` — Pure byte encoders/decoders for PeriPage A6 commands, replies, and `ff03` credit flow control.
   - `rasterizer.ts` — 384px-wide `ImageData` → 1-bit monochrome MSB-first byte packer and 48-row horizontal band slicer.
   - `transport.ts` — `PrinterTransport` interface + `CreditPacer` flow-control state machine.
   - `ble-transport.ts` — Web Bluetooth GATT transport (`PeriPage` name prefix, `0xff00` service, unified `initGattSession()`, 5s connect timeout).
   - `mock-transport.ts` — Simulated printer transport for preview/testing without hardware; captures rendered slip data URLs.
   - `peripage-client.ts` — High-level print orchestration with single-flight async command queue/mutex (serializing queries + prints), 60s skip-if-busy battery keepalive, credit-drain confirmation, and timeout/disconnect recovery.

3. **`src/slip/` (Pure TypeScript + injectable Canvas/Measurer)**
   - `text-wrap.ts` — Deterministic word-wrapping taking an injectable `measureText(text: string): number` function (handles long words, punctuation, and font-size scaling).
   - `dossier-renderer.ts` — Renders a 384px-wide black-and-white classified dossier slip onto a canvas (injectable `CanvasFactory` for tests), using guaranteed system font stacks (zero external font loading variance).

4. **`src/missions/` (Pure TypeScript)**
   - `deck.ts` — Pure deck selection (FIFO `queueOrder` precedence → random `inDeck` draw → offline cycle wrap), `pendingDeals` overlay, and local directive counter computation.

5. **`src/sync/` (Pure TypeScript)**
   - `remote-store.ts` — Single-flight remote sync client with `localStorage` mirror, monotonic `(resetEpoch, version)` snapshot guard, 2.5s visible polling, combined 1.2s `AbortController` pre-print flush+sync budget, and strict FIFO `pendingDeals` outbox with exponential backoff.
   - `local-store.ts` — Strictly **dev-only** (`import.meta.env.DEV` only) fallback store (`localStorage` + `BroadcastChannel`) when running plain `vite dev` without Netlify Functions. Never activated in production builds.

6. **`src/components/` & `src/routes/` (React UI)**
   - `KioskPage.tsx` (`/`): Dark espionage terminal UI, printer status pill, Wake Lock hook, oversized tactile print button, eyes-only dispatch animation, cooldown countdown, hidden emblem unlock gesture.
   - `HostDrawer.tsx`: PIN-locked slide-over local tablet controls (auto-relocks on close / 2 min idle) with Printer, Remote Host (local SVG QR for `<origin>/host`), and Local/Reprint tabs.
   - `HostPage.tsx` (`/host`): Mobile-first cookie-authenticated remote host dashboard (live mission list, add mission + "Queue Next" toggle, edit/enable/disable/delete, live dealt history, reshuffle/reset, cooldown setting, live printer telemetry, logout).

7. **`server/` & `netlify/functions/` (Backend)**
   - `server/schema.ts` — Exported TypeScript DDL constant (no runtime filesystem `schema.sql` read) + idempotent schema evolution helpers.
   - `server/db.ts` — `Database` interface (`query` + `withTransaction`), Neon WebSocket `Client` per-request transaction runner (`connect`/`BEGIN`/`COMMIT`/`ROLLBACK`/`finally { end() }`), `pg_advisory_xact_lock` cold-start DDL + seed bootstrap with rejected-promise cache clearing.
   - `server/auth.ts` — Constant-time SHA-256 `HOST_PIN` check (fails closed `503` if unset), Postgres-backed `auth_attempts` rate limiting, revocable `HttpOnly; SameSite=Strict` session cookies (`qp_host_session`, `qp_kiosk_session`), and same-origin mutation guard.
   - `server/party-service.ts` — Transactional SQL operations acquiring `SELECT * FROM party_state WHERE id = 'default' FOR UPDATE` on every write, tested against real in-process Postgres (`@electric-sql/pglite`).
   - `netlify/functions/api.mts` — Modern Netlify Function v2 router mapped to `/api/*` via `config.path`.

---

## 3. PeriPage A6 BLE Protocol Specification

Verified directly against Sean's `PeriPage_E04E_BLE` (`V1.44_203dpi`, serial `A61948195937`):

### GATT Layout
- **Filter:** `{ namePrefix: "PeriPage" }` with `optionalServices: ["0000ff00-0000-1000-8000-00805f9b34fb"]`. Host Drawer also offers an "All Bluetooth Devices" fallback scan toggle in case a printer advertises a non-standard name.
- **Service:** `0000ff00-0000-1000-8000-00805f9b34fb`
- **Characteristics:**
  - `0000ff01-0000-1000-8000-00805f9b34fb` (`notify`) — Command replies (untagged, ordered strictly by request).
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
| Feed paper | `1b 4a <dots>` | None (default `0x60` = 96 dots; configurable 40–180; split into multiple `1b 4a` commands if `> 255`) |
| Finalize job | `10 ff fe 45` | None |

### Session Lifecycle, Serialization & Flow Control (`ff03`)
1. **Unified `initGattSession()` (used for BOTH initial connect and silent reconnect):**
   - Connect with a **5000ms timeout**; on timeout, call `device.gatt.disconnect()` and throw `PrinterTimeoutError` so the UI never hangs on a sleeping printer.
   - Detach any prior listeners on old characteristic/device handles, rediscover service `0xff00` and characteristics `ff01`/`ff02`/`ff03`.
   - Reset `CreditPacer` state completely (`credits = 0`, `handshakeBaseline = 0`, `maxChunkBytes = 100`, `mode = 'initializing'`).
   - Attach `characteristicvaluechanged` listeners on `ff01` and `ff03` **BEFORE** calling `startNotifications()`. Subscribe `ff01` first, then `ff03` last, so the initial `01 04` / `02 64 00` handshake burst is never missed.
   - Wait up to **500ms** for `ff03` initialization packets.
2. **Parsing `ff03` & Pacing Modes:**
   - `[0x01, n]` → add `n` credits to the bucket (initial `01 04` sets `handshakeBaseline = 4`; subsequent `01 01` returns 1 credit). If received while in fallback mode (e.g. late handshake at 501ms+), upgrade cleanly to credit mode and record `handshakeBaseline`.
   - `[0x02, lo, hi]` → set `maxChunkBytes = lo | (hi << 8)` clamped to `[20, 512]` (initial `02 64 00` = 100 bytes).
   - **Credit mode (normal):** Split outbound payloads into `<= maxChunkBytes` chunks. Decrement 1 credit before writing each chunk to `ff02` via `writeValueWithoutResponse` (falling back to `writeValueWithResponse` only if `properties.writeWithoutResponse` is false). When `credits === 0`, await the next `ff03` credit notification with a **3000ms timeout** (`PrinterTimeoutError`).
   - **Paced fallback mode (single unambiguous behavior):** If no `ff03` handshake arrives within 500ms, log `"Entered paced fallback mode (no ff03 handshake)"` in diagnostics and stream 20-byte chunks using `writeValueWithoutResponse` with a **25ms inter-chunk delay** (falling back to `writeValueWithResponse` only if `writeWithoutResponse` is unsupported).
3. **Single-Flight Async Command Queue:**
   - `PeriPageClient` funnels **every** BLE operation (device info queries, battery keepalive, concentration update, test print, mission print) through a single async mutex/queue so `ff01` replies and `ff02` raster streams can never interleave.
   - Every `ff01` query has a **2000ms timeout**; on timeout, the queue holds for a **500ms quiet window** draining and discarding any late `ff01` notifications before releasing the mutex for the next command. Replies are also shape-validated (`battery` = exactly 2 bytes with `byte[1] <= 100`; `name`/`firmware`/`serial` = printable ASCII of length `>= 3`).
   - The 60-second idle battery keepalive (`10 ff 50 f1`) **skips** (does not enqueue) if the mutex is currently held.
   - Lock ownership is released **only** inside each operation's own `finally` block (never cleared externally by `gattserverdisconnected`).
4. **Raster Band Slicing & Print Completion Proof:**
   - Split full slip bitmaps into horizontal bands of at most **48 rows** (`48 * 48 = 2304` bytes per `1d 76 30` command).
   - **Completion barrier:** Verified against `PeriPage_E04E_BLE`, the printer returns `ff03: 01 01` after every written packet (both control queries and data chunks). In credit mode, after writing `10 ff fe 45` (finalize), wait up to **3000ms** for `credits >= handshakeBaseline` (all in-flight chunks acknowledged by the printer) before resolving the print job. On any mid-job write, credit, or drain timeout, **immediately disconnect GATT (`device.gatt.disconnect()`)** so the next press runs a clean `initGattSession()` (never attempt another credit-dependent write on a stalled link).
   - **Physical paper note:** PeriPage `V1.44_203dpi` does not report paper-out or open-cover over BLE; local **Reprint Last Slip** in the Host Drawer (backed by an in-memory last-printed slip record on the kiosk, never rendered in DOM while locked, replaced on the next print or page reload) is the recovery path if thermal paper runs out or jams.
5. **Disconnect Recovery:**
   - On `gattserverdisconnected`, immediately reject all active credit/reply waiters with `PrinterDisconnectedError` and update connection state. Pressing Print while disconnected with a previously paired `BluetoothDevice` attempts one silent `initGattSession()` reconnect (5s timeout) before showing a clear 1-tap `RECONNECT PRINTER` CTA.

### Plain-Text Fallback Mode
Selectable in the Host Drawer (`Dossier Graphic` default vs. `Plain Text` fallback). Plain-text mode encodes:
- `10 ff fe 01`
- ASCII-sanitized text (em-dashes → `--`, smart quotes → `'`, non-ASCII stripped) wrapped to 32 columns:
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

Rendered onto an offscreen HTML5 `<canvas>` (injectable `CanvasFactory` in tests) of width `384px`, pure `#000000` ink on `#ffffff` background, using guaranteed local system font stacks (`ui-monospace, "Roboto Mono", monospace` and `system-ui, -apple-system, "Roboto", sans-serif` — zero external webfont dependency so wrapping is identical online and offline), rasterized with luminance threshold `< 160` (MSB-first, `1` = black dot):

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

Defined once in `shared/default-missions.ts` with stable IDs `default-01` through `default-39` (light typo cleanup: `everytime` → `every time`, `—-` → `—`, extra spaces collapsed, trailing empty bullet removed):

1. (`default-01`) Pickpocket or reverse pickpocket someone
2. (`default-02`) Try to start a conga line
3. (`default-03`) Stop a conga line from starting
4. (`default-04`) If everyone is inside, get everyone outside
5. (`default-05`) Ask everyone for a password they've been given
6. (`default-06`) Find someone who responds to Marco Polo
7. (`default-07`) Start a rumor about Nat
8. (`default-08`) Be the flirt of the party and flirt with as many people as you can—eye contact, winks, and compliments count!
9. (`default-09`) Spill a drink on someone—without fucking up their costume—and tell them they've been baptized
10. (`default-10`) Recruit people for a pyramid scheme you've created
11. (`default-11`) Read a book aloud like a librarian at story time and get 3 people to listen
12. (`default-12`) Guess people's zodiac sign until you get one right
13. (`default-13`) Hold a fake election or raffle
14. (`default-14`) Do a yoga pose
15. (`default-15`) Make some art and tell someone about it
16. (`default-16`) Start singing a well known song and get people to sing along
17. (`default-17`) Drop something and get someone else to pick it up for you
18. (`default-18`) Pretend to hear something and convince someone they hear it too
19. (`default-19`) Start talking in rhymes and get someone to follow along without telling them the mission
20. (`default-20`) Start a round of applause and get the room to go along with you
21. (`default-21`) Get someone to help you cure your hiccups
22. (`default-22`) Convince someone that something is voice activated and have them try it
23. (`default-23`) Ask 3 people to kiss you
24. (`default-24`) Convince a player to remove an article of clothing
25. (`default-25`) Fall over and get someone to help you up
26. (`default-26`) Get someone to show you a scar on their body
27. (`default-27`) Wink and get someone to wink back
28. (`default-28`) Get someone to take a sip of your drink
29. (`default-29`) Turn off all the lights for at least 10 seconds
30. (`default-30`) Get someone to pick you up
31. (`default-31`) Convince someone to sit on your lap or give you their seat—extra points for interrupting a conversation to do it
32. (`default-32`) Get someone to lie down on the floor with you
33. (`default-33`) Get someone to start dancing
34. (`default-34`) Start with something small like a button or coin and get people to trade you for something
35. (`default-35`) Slip the word penetrate into the same conversation 3 times
36. (`default-36`) Speak only through a sock puppet who introduces you as its son
37. (`default-37`) Recruit people to help you find your keys
38. (`default-38`) Get someone to swap outfits with you
39. (`default-39`) Carry a roll of toilet paper around and give a square out every time you agree with someone

---

## 6. Real-Time Remote Host Sync, Database & Security Architecture

### Neon Postgres Transaction & Bootstrap Contract (`server/db.ts`, `server/schema.ts`)
- **Driver & runtime contract:** Netlify builds and Functions run on **Node 22** (`NODE_VERSION = "22"` in `netlify.toml`), with `ws` configured as `neonConfig.webSocketConstructor` fallback whenever `globalThis.WebSocket` is absent. All interactive multi-step mutations and cold-start bootstrap execute via `@neondatabase/serverless`'s WebSocket `Client` created and torn down per request (`try { await client.connect(); await client.query('BEGIN'); ... await client.query('COMMIT'); } catch (e) { await client.query('ROLLBACK'); throw e; } finally { await client.end(); }`). Read-only queries may use either HTTP `neon()` or the same `Database` adapter interface.
- **Write serialization:** Every mutating transaction begins with `SELECT * FROM party_state WHERE id = 'default' FOR UPDATE`, strictly serializing `version`, `next_directive_num`, `reset_epoch`, and `queue_order`.
- **Cold-start bootstrap:** DDL lives as a TypeScript constant in `server/schema.ts` (never read from disk at runtime). `ensureBootstrapped(db)` runs once per function instance via a cached promise **that clears itself on rejection** (`catch (err) { bootstrapPromise = null; throw err; }`). Inside a transaction, it acquires `SELECT pg_advisory_xact_lock(718293401)`, executes idempotent `CREATE TABLE IF NOT EXISTS` statements, inserts `party_state ('default') ON CONFLICT DO NOTHING RETURNING id`, and if newly created, inserts all 39 missions from `shared/default-missions.ts`.

### Schema (`server/schema.ts`)

```sql
CREATE TABLE IF NOT EXISTS party_state (
  id TEXT PRIMARY KEY DEFAULT 'default',
  version BIGINT NOT NULL DEFAULT 1,
  reset_epoch INT NOT NULL DEFAULT 1,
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
  reset_epoch INT NOT NULL,
  directive_num INT NOT NULL,
  printed_directive_num INT NULL,
  mission_id TEXT NULL REFERENCES missions(id) ON DELETE SET NULL,
  mission_text TEXT NOT NULL,
  dealt_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('host', 'kiosk')),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS auth_attempts (
  id BIGSERIAL PRIMARY KEY,
  ip_hash TEXT NOT NULL,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_auth_attempts_ip_time ON auth_attempts (ip_hash, attempted_at DESC);
```

### Role-Separated Auth, Cookies & Rate Limiting (`server/auth.ts`)
- **Threat model:** Public HTTPS URL (required by Web Bluetooth) used at a home party. Goals: keep guest printing 1-tap while preventing unauthenticated internet scanners or curious guests from scraping missions, draining the deck, spoofing printer telemetry, reading dealt history, or modifying missions.
- **`HOST_PIN` requirement:** Required env var for authentication. If unset or empty, all auth-gated endpoints fail closed with `503 Service Unavailable`.
- **Shared PIN Verification & Rate Limiting (`verifyHostPinWithRateLimit`):** Every PIN-checking endpoint (`POST /api/auth/verify` and `POST /api/kiosk/enroll`) runs through ONE shared Postgres-backed verifier using SHA-256 + `crypto.timingSafeEqual` and recording failures in `auth_attempts`:
  - Max **5 failures per IP per 60s** across all PIN routes combined (`429 Too Many Requests` + `Retry-After`; throttled requests never issue cookies).
  - Global backoff at **> 20 failures/min** across all IPs for unauthenticated requests, **bypassed** when the caller already presents a valid `qp_kiosk_session` or `qp_host_session` cookie (so external internet noise cannot lock the host out of an already-enrolled tablet drawer). Old `auth_attempts` rows (> 10 min) are pruned opportunistically.
- **Host Session (`qp_host_session`) — Reserved Exclusively for `/host`:** `POST /api/auth/verify` verifies `{ pin, remember?: boolean }` via `verifyHostPinWithRateLimit`. On success, issues a 32-byte random token (stored SHA-256 hashed in `sessions` with `role = 'host'`) in an `HttpOnly; SameSite=Strict; Path=/api` cookie (`Secure` whenever served over HTTPS, omitted only on `http://localhost`), valid 12h (or 7d if `remember: true`). The raw PIN is never persisted in `localStorage`/`sessionStorage`, URLs, QR codes, or logs.
- **One-Time Kiosk Enrollment & Tablet Drawer Unlock (`qp_kiosk_session`):** Opening the tablet Host Drawer calls **`POST /api/kiosk/enroll`** with `{ pin }` unconditionally (never `/api/auth/verify`, and never bypassed by an existing host session). It runs through the exact same `verifyHostPinWithRateLimit` counter, issues **ONLY** the 7-day revocable `HttpOnly; SameSite=Strict; Path=/api` cookie `qp_kiosk_session` (`role = 'kiosk'`), and **revokes and clears any existing `qp_host_session` cookie** (`Max-Age=0`) on that browser so even a previously signed-in browser is downgraded cleanly to kiosk-only scope. Thus after tablet setup and drawer relock, the tablet is authorized for kiosk operations (`GET /api/state`, `POST /api/deck/deal`, `POST /api/printer-status`) and **denied** host history and mission edits (`/api/host/*`, `/api/missions*`). For offline drawer recovery (local controls only: Reprint Last Slip, BLE pairing, darkness, feed), **only after `POST /api/kiosk/enroll` returns `200 OK`** (failed checks never touch it), the tablet derives a random-salted PBKDF2-SHA256 hash (`100,000` iterations via WebCrypto) of the submitted PIN and stores `{ salt, hash }` (never plaintext PIN) in `localStorage` under `qp_drawer_verifier`. Local offline unlock activates **strictly on network transport failure (`fetch` rejection / offline) on an already-enrolled device**; any HTTP error response (`401`, `429`, `503`, `5xx`) keeps the drawer locked. The host can revoke all kiosk sessions from `/host` (`POST /api/kiosk/revoke-all`).
- **Same-origin mutation guard:** All `POST`/`PATCH`/`DELETE` routes reject cross-origin `Origin` headers and `Sec-Fetch-Site: cross-site` requests with `403`.
- **Separate endpoint quotas:** Netlify Function `rateLimit` protects `/api/*` plus lightweight per-role/per-endpoint limits (higher ceiling for kiosk reads/deals/telemetry, strict ceiling on auth verify).

### API Endpoints (`/api/*` via `netlify/functions/api.mts`)

All JSON responses set `Cache-Control: no-store` and `Content-Type: application/json`.

| Method & Path | Required Role | Behavior |
|---|---|---|
| `POST /api/auth/verify` | Public (rate-limited) | Body `{ pin, remember? }`. Sets `qp_host_session` cookie. Returns `200 { ok: true }` or `401`/`429`/`503`. |
| `POST /api/auth/logout` | Host | Revokes current `qp_host_session` in `sessions` and clears cookie. |
| `POST /api/kiosk/enroll` | Public (PIN via shared rate limit) | Body `{ pin }` required unconditionally. Verifies PIN via shared `verifyHostPinWithRateLimit`. On success, issues **only** the revocable 7-day `qp_kiosk_session` cookie and revokes/clears any existing `qp_host_session` cookie on the browser. Returns `200 { ok: true }` or `401`/`429`/`503`. |
| `POST /api/kiosk/revoke-all` | Host | Revokes all active `role = 'kiosk'` rows in `sessions`. |
| `GET /api/state?since=<ver>` | Kiosk or Host | Allowlisted kiosk fields only: if `since === version`, returns `{ unchanged: true, version, resetEpoch }`; else `{ unchanged: false, version, resetEpoch, nextDirectiveNum, cooldownSeconds, missions }` where `missions` includes **only** `deleted_at IS NULL AND enabled = true` rows with fields `{ id, text, inDeck, queueOrder }`. Never returns disabled missions, `dealtLog`, or credentials. |
| `GET /api/host/state?since=<ver>` | Host | If `since === version`, returns `{ unchanged: true, version, resetEpoch, printerStatus }` (always refreshes live telemetry!). Else returns `{ unchanged: false, version, resetEpoch, nextDirectiveNum, cooldownSeconds, printerStatus, missions, dealtLog }` (all non-deleted missions including disabled, ordered `queue_order ASC NULLS LAST, created_at ASC, id ASC`, + latest 100 `dealtLog` newest first). |
| `POST /api/missions` | Host | Body `{ text, queueNext?: boolean }`. Sanitizes/validates 1–500 chars. Under `FOR UPDATE`: inserts `enabled = true, in_deck = true`, optional `queue_order = COALESCE(MAX(queue_order), 0) + 1`, bumps `version`, returns full host state. |
| `PATCH /api/missions/:id` | Host | Body `{ text?, enabled?, queueNext?: boolean }`. Under `FOR UPDATE`: `enabled: false` sets `in_deck = false, queue_order = NULL`; `enabled: true` sets `in_deck = true`; `queueNext: true` sets `enabled = true, in_deck = true, queue_order = next`; `queueNext: false` sets `queue_order = NULL`. Bumps `version`, returns full host state. |
| `DELETE /api/missions/:id` | Host | Under `FOR UPDATE`: soft-deletes (`deleted_at = now(), enabled = false, in_deck = false, queue_order = NULL`). Bumps `version`, returns full host state. |
| `POST /api/deck/deal` | Kiosk or Host | Body `{ missionId, idempotencyKey (UUID v4), resetEpoch, printedDirectiveNum? (1..100000) }`. Under `FOR UPDATE`: (1) if `resetEpoch < party_state.reset_epoch`, returns `200 { discarded: true, reason: "stale_epoch", state: kioskSnapshot }`; (2) if `idempotencyKey` exists in `dealt_log`, returns `200 { duplicate: true, directiveNum, state: kioskSnapshot }` (same allowlisted kiosk fields); (3) looks up `missions` by `id` **including soft-deleted rows** (so an offline print of a later-deleted mission still records faithfully!) — returns `404` only if `id` does not exist at all; (4) allocates canonical `directiveNum = party_state.next_directive_num` and increments `next_directive_num`; (5) inserts `dealt_log` copying `mission_text` server-side with server `dealt_at = now()`; (6) if mission is still active, sets `in_deck = false, queue_order = NULL`; (7) if 0 active `enabled AND in_deck` missions remain, reshuffles all active `enabled` missions to `in_deck = true`; (8) bumps `version`, returns `200 { directiveNum, state: kioskSnapshot }`. |
| `POST /api/deck/reshuffle` | Host | Under `FOR UPDATE`: sets `in_deck = true, queue_order = NULL` for all non-deleted `enabled = true` missions. Bumps `version`. |
| `POST /api/deck/reset` | Host | Under `FOR UPDATE`: upserts all 39 canonical `default-01`..`default-39` missions (restoring original `text`, `enabled = true, in_deck = true, deleted_at = NULL, queue_order = NULL`), soft-deletes custom missions, increments `reset_epoch = reset_epoch + 1`, resets `next_directive_num = 1`, clears `dealt_log`, bumps `version`. |
| `PATCH /api/settings` | Host | Body `{ cooldownSeconds }` (integer `0..30`). Under `FOR UPDATE`, updates and bumps `version`. |
| `POST /api/printer-status` | Kiosk or Host | Body `{ connected: boolean, battery: number | null (0..100), name: string | null (<=64 chars), firmware: string | null (<=64 chars) }`. Updates `party_state.printer_status` with server-stamped `updatedAt` without bumping deck `version`. |

### Sync, Ordering & Offline Resilience (`src/sync/remote-store.ts`)
1. **Single-flight sync queue with per-request timeouts:** All poll, flush, and pre-print sync calls run sequentially through one queue so an older `GET /api/state` response can never overwrite a newer `POST /api/deck/deal` response. **Every** queued request carries its own `AbortController` timeout (**5000ms** for background poll `GET /api/state`, **8000ms** for outbox `POST /api/deck/deal`, **5000ms** for `POST /api/printer-status`) so a hung Wi-Fi connection can never wedge the queue.
2. **Monotonic snapshot guard:** Remote snapshots are applied only when `(snap.resetEpoch > local.resetEpoch) || (snap.resetEpoch === local.resetEpoch && snap.version > local.version)`. Always verify `Content-Type: application/json` before parsing JSON.
3. **Strict FIFO outbox flush:** `pendingDeals` flush sequentially in chronological order.
   - `2xx` (including `{ discarded: true }` or `{ duplicate: true }`) **OR any `4xx` except `401` and `429`** is terminal and removes the entry so a poison-pill item can never wedge sync.
   - `401` pauses flushing and surfaces a `"SYNC PAUSED — RE-AUTHORIZE IN DRAWER"` banner without dropping queued offline deals.
   - Network error / `5xx` / `429` stops the flush loop and retries with exponential backoff (2s → 4s → 8s → 16s → max 30s).
4. **Combined 1200ms pre-print sync budget (measured from tap):** When a guest taps **PRINT MISSION**, the 1200ms timer starts **immediately at tap time** (including any queue wait). Any currently in-flight background poll `AbortController` is aborted immediately so pre-print never waits behind a hung 5s poll, and ONE shared `AbortController` with the remaining 1200ms budget governs `flushPendingDeals()` + `GET /api/state?since=<ver>`. On expiry/abort/offline, the kiosk immediately proceeds to print from its cached local deck.
5. **Deck selection & offline cycle wrap (`src/missions/deck.ts`):**
   - Overlay unflushed `pendingDeals` (from the current `resetEpoch`) onto the cached snapshot's `inDeck` flags.
   - Priority 1: enabled missions with `queueOrder != null`, sorted `queueOrder ASC, id ASC` (FIFO).
   - Priority 2: uniform random from enabled missions with `inDeck === true` (after pending overlay).
   - Offline cycle wrap: if enabled missions exist (`> 0`) but every mission is already marked dealt/pending locally, wrap locally by treating all enabled missions as eligible again (ignoring already-completed local cycle deals) so offline printing never stalls.
   - Local directive display number: `Math.max(snapshot.nextDirectiveNum, maxPendingPrintedNum + 1)`.
   - Zero enabled missions: kiosk disables button and displays `"NO ACTIVE DIRECTIVES — CONTACT HANDLER"`.
6. **Printer telemetry scoping:** Only a kiosk client that has connected/paired a BLE printer emits `POST /api/printer-status`. An unpaired/idle browser tab visiting `/` never sends `{ connected: false }` to avoid clobbering the real kiosk tablet's battery/online status.
7. **Dev-only `local-store.ts`:** Activated **exclusively** when `import.meta.env.DEV` is true and either `VITE_LOCAL_ONLY=1` or the initial dev probe to `/api/state` returns `404` or non-JSON (`text/html` from Vite SPA fallback). In production builds (`!import.meta.env.DEV`), `local-store.ts` is completely unreachable: backend `503`/`5xx`/network errors keep the kiosk in `"Offline Cached"` mode and leave `/host` locked with a clear `"Server unavailable / misconfigured"` banner.

---

## 7. UI & UX Specification

### Kiosk Screen (`/`)
- **Theme:** Classified dark espionage terminal (`#0b0d10` obsidian ground, `#e8e4d9` bone ink, `#f59e0b` tactical amber, `#dc2626` crimson accents).
- **Enrollment & `401` behavior:**
  - If `GET /api/state` returns `401` and **no cached snapshot exists** on the tablet (fresh setup), display the full-screen `"TERMINAL UNAUTHORIZED — HANDLER SETUP REQUIRED"` screen with a button to open the Host Drawer and enroll once with the Host PIN.
  - If `GET /api/state` or `POST /api/deck/deal` returns `401` mid-party while a **cached snapshot already exists** (e.g., expired cookie or `Revoke Kiosk Devices`), **keep guest printing active from cache**, preserve `pendingDeals`, and show a subtle top banner (`SYNC PAUSED — RE-AUTHORIZE IN DRAWER`).
- **Top Status Bar:**
  - Left: small agency emblem (`FIELD TERMINAL // QP-01`) — **2-second long-press or 5 rapid taps within 2.5 seconds** opens the Host Drawer.
  - Right: printer pill (green dot + battery `%`, `SIMULATOR` badge, or amber `CONNECT PRINTER` button) + subtle offline indicator if sync is degraded.
- **Centerpiece:**
  - `CLASSIFIED DISPATCH TERMINAL` + subtle active count (`39 DIRECTIVES LOADED`).
  - Giant tactile **`PRINT MISSION`** button (`≥ 220px × 220px`), disabled with clear message when `0` active directives exist.
- **States:** `idle`, `disconnected` (tapping tries silent reconnect or opens BLE picker), `syncing`/`printing` (`TRANSMITTING DIRECTIVE #014...`), `complete` (cooldown default 5s: **`DIRECTIVE #014 PRINTED // TEAR & CONCEAL`** — mission text NEVER shown on kiosk!), `error` (`PRINTER CONNECTION LOST — TAP TO RECONNECT & RETRY`, mission preserved undealt).
- **Wake Lock:** Acquires `navigator.wakeLock.request('screen')` on user interaction and re-acquires on `visibilitychange`.

### Locked Local Tablet Host Drawer (on `/`)
- Opening via the hidden gesture shows a **PIN unlock prompt** (skippable only in dev `local-store` mode) that calls `POST /api/kiosk/enroll` unconditionally with `{ pin }` (issuing only `qp_kiosk_session`, revoking/clearing any `qp_host_session`, and saving `qp_drawer_verifier` only on `200 OK`). On network transport failure (offline) on an already-enrolled device, falls back to verifying against `qp_drawer_verifier` for local controls only (Reprint / BLE / Darkness / Feed); any HTTP error (`401`/`429`/`503`/`5xx`) keeps the drawer locked. Auto-relocks immediately on drawer close or after **2 minutes of inactivity**, clearing slip previews and diagnostic logs from DOM/state.
- Once unlocked, 3 tabs:
  1. **Printer Tab:** Connect/Disconnect, "Scan All Devices" fallback toggle, device name/firmware/serial/battery, Darkness (`Light`/`Normal`/`Dark`), Tear-bar feed slider (`40–180 dots`, default `96`), Print mode (`Dossier Graphic` vs. `Plain Text`), **Simulator / Demo Mode** toggle (strictly local preview-only — never mutates remote deck or `pendingDeals`!) + live 384px slip preview, **Test Print** (`#000` calibration slip), BLE diagnostics log (last 50 entries).
  2. **Remote Host Tab:** "Authorize / Re-authorize This Kiosk" button (`POST /api/kiosk/enroll`), locally rendered SVG QR code for `<origin>/host` (zero external network request, never embeds PIN), sync status + pending outbox count, and manual **"Check for App Update"** button (non-disruptive PWA update).
  3. **Local / Recovery Tab:** **Reprint Last Slip** (reprints the locally cached last printed slip if paper jammed/ran out), local cooldown fallback when offline.

### Remote Host Phone Dashboard (`/host`)
- **Auth Gate:** Clean PIN input (`ENTER HANDLER PIN`) + "Keep signed in on this phone (7 days)" checkbox → `POST /api/auth/verify` (sets `HttpOnly` cookie). Shows rate-limit countdown on `429` and clear `"Server misconfigured / unavailable"` error on `503` (never falls back to local mode in prod).
- **Live Polling:** Polls `GET /api/host/state?since=<ver>` every 3 seconds while visible (always receiving fresh `printerStatus`).
- **Header Status Strip:** Remaining in deck (`27 / 39`), total dealt (`12`), printer telemetry (`PeriPage_E04E · 78% · Online 12s ago` or `Stale / Offline`), sync indicator, Logout button.
- **Quick Add Bar:** Mission text input + **"Queue Next"** checkbox + **"Add"** button. All mission & device strings rendered strictly as React text nodes (no `dangerouslySetInnerHTML`).
- **Missions Tab:** Search/filter (`All`, `Queued`, `In Deck`, `Dealt`, `Disabled`), inline edit, **Queue Next** toggle (`queueNext: true|false`), **Enable/Disable** switch, **Remove** (with 1-tap confirm).
- **History & Controls Tab:** Live dealt log (`#014 · 9:42 PM · Start a rumor about Nat`) with **Queue Again** shortcut, cooldown selector (`0s`, `3s`, `5s`, `10s`), **Reshuffle Deck**, **Reset to Default 39** (two-step confirm), and **Revoke Kiosk Devices**.

---

## 8. PWA & Deployment Configuration

- **`vite.config.ts`:** Vite + React + TypeScript + `vite-plugin-pwa`:
  - `registerType: 'prompt'` (never silently auto-reloads the page mid-party and drops Web Bluetooth!).
  - `workbox.navigateFallbackDenylist: [/^\/api\//]` so service worker navigation routing never hijacks `/api/*`.
  - Runtime caching: `/api/*` explicitly `NetworkOnly`.
- **`public/manifest.webmanifest`:** `display: "standalone"`, dark theme color `#0b0d10`, custom SVG/PNG spy-dossier icons.
- **`netlify.toml`:**
  - `build.command = "npm run build"`, `build.publish = "dist"`, `functions.directory = "netlify/functions"`.
  - Non-forced SPA fallback rewrite (`from = "/*"`, `to = "/index.html"`, `status = 200`, `force = false`) so Netlify Functions at `/api/*` always take precedence.
  - No immutable caching on `/sw.js` or `/index.html` (`Cache-Control: no-cache`).
  - Strict security headers on `/*`:
    - `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`
    - `X-Content-Type-Options: nosniff`
    - `Referrer-Policy: no-referrer`
    - `X-Frame-Options: DENY`
- **Environment variables (`.env.example` + `README.md`):**
  - `DATABASE_URL` — Neon Postgres connection string.
  - `HOST_PIN` — Secret PIN for `/host` and one-time kiosk enrollment.

---

## 9. Testing & Verification Strategy

Covered by **Vitest + `@testing-library/react` + `@electric-sql/pglite`** (fast, deterministic, real Postgres in-process, zero hardware required):

1. **PeriPage Protocol & Flow Control (`src/printer/__tests__/protocol.test.ts`, `credit-pacer.test.ts`, `peripage-client.test.ts`):**
   - Exact hex bytes for queries, concentration, reset, 48-row raster band headers (`1d 76 30 00 30 00 <hLo> <hHi>`), feed (including `> 255` split), finalize, battery parser, and plain-text ASCII wrap.
   - `CreditPacer` state machine: `01 04` + `02 64 00`, credit drain wait to `handshakeBaseline`, late handshake upgrade after 500ms, paced fallback mode (20B / 25ms), reset on reconnect, disconnect/timeout rejection.
   - `PeriPageClient`: single-flight queue serializing concurrent queries + prints, keepalive skips when busy, 2s query timeout + 500ms quiet window draining late `ff01` reply (tested by delivering a late reply after the next query is issued) + shape validation, 5s connect timeout, mid-job timeout disconnects GATT cleanly, unified reconnect rediscovery, lock released only in `finally`.
2. **Rasterizer & Slip Renderer (`src/printer/__tests__/rasterizer.test.ts`, `src/slip/__tests__/text-wrap.test.ts`, `dossier-renderer.test.ts`):**
   - 384px width enforcement, MSB-first bit packing, `< 160` threshold, exact 48-row band slicing.
   - Injectable `measureText` & mock `CanvasFactory` tests for short/long missions and oversized unbroken tokens.
3. **Mission Deck & Remote Sync (`src/missions/__tests__/deck.test.ts`, `src/sync/__tests__/remote-store.test.ts`):**
   - Full 39-mission no-repeat cycle, FIFO `queueOrder` precedence, offline cycle wrap when all missions are in `pendingDeals`, zero-enabled guard, local directive counter monotonicity.
   - Single-flight queue ordering (late-landing older poll snapshot rejected), per-request poll/flush timeouts, never-resolving background poll aborted by tap within 1200ms combined pre-print budget followed by a later successful flush, FIFO outbox dropping every `4xx` except `401`/`429` (including `403`/`404`/`413`) and backing off on `5xx`/`429`, `401` with cached snapshot continuing offline printing with banner, dev-only local fallback vs. production `503`/HTML staying in remote offline-cached mode.
4. **Backend Service, Real Postgres & Security (`server/__tests__/party-service.test.ts`, `server/__tests__/auth.test.ts`, `server/__tests__/api.test.ts`, `server/__tests__/concurrency.pg.test.ts`):**
   - **SQL semantics suite (runs on every `npm test` via `@electric-sql/pglite`):** DDL bootstrap + rejected-promise recovery, idempotency duplicate returning allowlisted kiosk fields, soft-deleted mission offline deal, `reset_epoch` discarding stale pre-reset deals, `printedDirectiveNum` bounding, queue FIFO tie-break, `queueNext: false`, and `0 enabled` guard. (Note: PGlite is single-connection and proves SQL semantics, not multi-connection lock contention.)
   - **Real two-connection concurrency test (`server/__tests__/concurrency.pg.test.ts`, gated on `TEST_DATABASE_URL`, optional in default `npm test` and runnable against Neon or local Postgres):** verifies `FOR UPDATE` serialization across parallel `dealMission` calls and `pg_advisory_xact_lock` across parallel cold-start bootstraps.
   - **Security & role separation (`server/__tests__/auth.test.ts`, `api.test.ts`):** unauthenticated `GET /api/state` / `POST /api/deck/deal` / `POST /api/printer-status` rejected `401`; tablet setup/enrollment (`POST /api/kiosk/enroll`) requires PIN unconditionally, revokes/clears any pre-existing `qp_host_session` on a previously signed-in browser, and after drawer relock leaves the tablet authorized for kiosk endpoints and **denied** `/api/host/*` history and `/api/missions*` edits (`403`); mixed PIN failures across `/api/auth/verify` and `/api/kiosk/enroll` count toward one shared 5/IP/min threshold and throttled attempts (`429`) issue zero cookies; enrolled kiosk bypasses global unauthenticated backoff; `HOST_PIN` unset fails closed `503`; cross-origin `Origin` rejected `403`.
5. **UI Integration (`src/__tests__/kiosk.test.tsx`, `src/__tests__/host.test.tsx`):**
   - Kiosk press prints via mock transport, never renders mission text on kiosk screen (eyes-only), enforces cooldown, preserves mission on print error, Simulator mode does NOT mutate remote deck/pendingDeals, unpaired tab does NOT emit `{ connected: false }` telemetry.
   - Hidden emblem opens **locked** Host Drawer; online unlock calls `/api/kiosk/enroll` unconditionally (never `/api/auth/verify`) and only updates `qp_drawer_verifier` on `200 OK` (failed attempts never modify it); HTTP `401`/`429`/`503` keep the drawer locked; network transport loss on an already-enrolled tablet unlocks local controls (Reprint/BLE) via `qp_drawer_verifier`; closing or 2m idle timer relocks and clears sensitive DOM.
   - Host page PIN gate, production 503 stays locked, real-time add/queue/unqueue/edit/disable/remove, live polling refreshes `printerStatus` even on `unchanged: true`.
6. **Build Gate:** `npm test`, `npm run typecheck`, `npm run build` must all exit 0 cleanly (`TEST_DATABASE_URL` concurrency suite runs whenever a Postgres URL is provided).
