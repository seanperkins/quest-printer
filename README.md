# Quest Printer

A secret-agent party mission dispenser built for an **Android tablet/phone (Chrome)** paired with a **PeriPage A6 BLE thermal printer** (`PeriPage_E04E_BLE`, `V1.44_203dpi`, 384 dots / 58mm thermal paper), plus real-time remote mission management from the host's phone (`/host`).

## Features

- **Direct Web Bluetooth printing (no bridge server):** Talks directly to PeriPage GATT service `0xff00` (`ff01` replies, `ff02` write, `ff03` credit-based flow control), with 384px classified dossier canvas rendering, 48-row raster band slicing, credit-drain completion confirmation, 60s battery keepalive, and a Plain-Text fallback mode.
- **Eyes-only kiosk terminal (`/`):** Guests tap one oversized **PRINT MISSION** button; the tablet shows `DIRECTIVE #014 PRINTED // TEAR & CONCEAL` without revealing the mission text on screen. Enforces a configurable cooldown and acquires Screen Wake Lock.
- **Real-time remote host console (`/host`):** Open on your phone to add new missions (with optional **Queue Next** priority), edit, enable/disable, or remove missions live — synced to the tablet within ~2.5s and immediately on the next button press. Shows live dealt history and printer battery/status.
- **PIN-locked local Host Drawer:** Long-press (2s) or 5-tap the top-left `FIELD TERMINAL // QP-01` emblem on the tablet to enroll the kiosk, pair Bluetooth, tune darkness/tear-bar feed, preview slips in Simulator mode, reprint the last slip after a paper jam, or scan the QR code to open `/host`. Auto-relocks on close or after 2 minutes idle.
- **Offline party resilience:** The tablet caches the mission deck in `localStorage` and queues offline prints in an idempotent FIFO outbox (`pendingDeals`) that reconciles automatically when Wi-Fi returns.

## Setup & Deployment (Netlify + Neon Postgres)

1. **Create a Neon Postgres database** (free tier works great) and copy its connection string.
2. **Deploy to Netlify** (this repo includes `netlify.toml` configured for Node 22, Netlify Functions v2, non-forced SPA rewrite, and strict CSP headers).
3. **Set environment variables in Netlify** (scoped to **Functions**):
   - `DATABASE_URL` — Neon Postgres connection string (`postgres://...?sslmode=require`)
   - `HOST_PIN` — Secret PIN used to sign into `/host` and enroll the kiosk tablet once before the party. Use a strong PIN/passphrase (6+ digits or alphanumeric) since the enrolled tablet caches a salted PBKDF2 verifier for offline paper-jam recovery.
   - *(Note: The shared per-IP PIN rate limit is 5 failed attempts per 60s across devices on the same home Wi-Fi NAT; once enrolled, the kiosk's session cookie bypasses the global unauthenticated backoff.)*
4. **Party-night setup (30 seconds):**
   - Open the HTTPS Netlify URL in **Chrome on the Android tablet** (optional: tap *Add to Home Screen* for fullscreen PWA mode).
   - Tap **Open Handler Setup** (or 5-tap the top-left emblem), enter your `HOST_PIN` to authorize the kiosk (issues a scoped kiosk-only cookie — never a host session), and tap **Connect BLE** to pair `PeriPage_E04E_BLE`.
   - Scan the QR code in the **Remote Host** tab with your phone to manage missions live at `/host`.

## Local Development

```bash
npm install
npm run dev
```

In plain `npm run dev` (without `netlify dev` / `DATABASE_URL`), the app automatically uses a dev-only local store (`localStorage` + `BroadcastChannel`) so `/` and `/host` sync live across tabs on your machine. To test the full Netlify Functions + Neon Postgres stack locally, create `.env` from `.env.example` and run `netlify dev`.

## Verification

```bash
npm test              # Vitest unit, PGlite real-Postgres SQL, auth/API, and UI integration suites
npm run typecheck     # Strict TypeScript check across shared/, src/, server/, netlify/
npm run build         # Production Vite + PWA bundle
```

To run the two-connection real-Postgres lock concurrency suite (`server/__tests__/concurrency.pg.test.ts`), pass a disposable Neon branch or local Postgres URL:

```bash
TEST_DATABASE_URL="postgres://..." npx vitest run server/__tests__/concurrency.pg.test.ts
```
