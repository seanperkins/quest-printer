<div align="center">

<img src="public/icon.svg" width="128" alt="Quest Printer icon">

# Quest Printer

**A thermal-paper party mission dispenser: guests tap one button on a tablet kiosk and a PeriPage A6 Bluetooth printer prints their secret objective—never revealed on screen.**

[![License: MIT](https://img.shields.io/badge/license-MIT-2ea44f?style=for-the-badge)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?style=for-the-badge&logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-111?style=for-the-badge&logo=react&logoColor=61dafb)
![Web Bluetooth](https://img.shields.io/badge/Web_Bluetooth-BLE-0082fc?style=for-the-badge&logo=bluetooth&logoColor=white)
![Netlify Functions](https://img.shields.io/badge/Netlify-Functions-00c7b7?style=for-the-badge&logo=netlify&logoColor=white)
![Neon Postgres](https://img.shields.io/badge/Neon-Postgres-00e599?style=for-the-badge&logo=postgresql&logoColor=111)

<img src="docs/themes-showcase.png" width="840" alt="Quest Printer — all 7 host-selectable animated tablet kiosk themes and matching 203 DPI PeriPage A6 58mm thermal slip layouts">

</div>

## How it works

Pair an Android tablet/phone (Chrome) directly to a **PeriPage A6 BLE thermal printer** (`203 dpi`, 384 dots / 58mm paper) with no bridge server. Guests walk up and tap one oversized button; the kiosk confirms `DIRECTIVE #014 PRINTED // TEAR & CONCEAL` while the secret mission prints straight to paper. Meanwhile, the host manages missions, switches themes, and watches dealt history live from `/host`.

```
  Android Tablet (/)  ──Web Bluetooth (0xff00)──▶  PeriPage A6 Thermal Printer (58mm)
         ▲
         │  live sync (~2.5s) + offline FIFO outbox
         ▼
  Netlify Functions + Neon Postgres  ◀──  Host Phone (/host, PIN-gated)
```

## What you get

| | |
|---|---|
| Direct Web Bluetooth printing | Talks straight to PeriPage GATT service `0xff00` (`ff01` replies, `ff02` write, `ff03` credit-based flow control) with 384px canvas rendering, 48-row raster band slicing, credit-drain confirmation, 60s battery keepalive, and Plain-Text fallback. |
| 7 switchable party themes | Switch live from `/host` between **Classified Dossier**, **Fantastical Quest**, **Neon Bounty**, **8-Bit Arcade**, **Velvet Speakeasy**, **Starship Log**, and **Midnight Oracle** — each with animated kiosk visuals and matching 58mm thermal slip layouts. |
| Eyes-only kiosk terminal (`/`) | One oversized tap target, configurable cooldown, Screen Wake Lock, and zero mission spoilers on screen. |
| Real-time remote host console (`/host`) | Add missions (with **Queue Next** priority), edit, enable/disable, remove, switch themes, and inspect live dealt history plus printer battery/status from your phone. |
| PIN-locked local Host Drawer | Long-press (2s) or 5-tap the top-left emblem on the tablet to enroll the kiosk, pair Bluetooth, tune darkness/tear-bar feed, preview slips in Simulator mode, reprint after a paper jam, or scan the QR code to open `/host`. Auto-relocks on close or after 2 minutes idle. |
| Offline party resilience | Caches the mission deck in `localStorage` and queues offline prints in an idempotent FIFO outbox (`pendingDeals`) that reconciles automatically when Wi-Fi returns. |

## Setup & Deployment (Netlify + Neon Postgres)

1. **Create a Neon Postgres database** (free tier works great) and copy its connection string.
2. **Deploy to Netlify** (`netlify.toml` is configured for Node 22, Netlify Functions v2, non-forced SPA rewrite, and strict CSP headers).
3. **Set environment variables in Netlify** (scoped to **Functions**):
   - `DATABASE_URL` — Neon Postgres connection string (`postgres://...?sslmode=require`)
   - `HOST_PIN` — Secret PIN used to sign into `/host` and enroll the kiosk tablet once before the party. Use a strong PIN/passphrase (6+ digits or alphanumeric) since the enrolled tablet caches a salted PBKDF2 verifier for offline paper-jam recovery.
   - *(Note: The shared per-IP PIN rate limit is 5 failed attempts per 60s across devices on the same home Wi-Fi NAT; once enrolled, the kiosk's session cookie bypasses the global unauthenticated backoff.)*
4. **Party-night setup (30 seconds):**
   - Open the HTTPS Netlify URL in **Chrome on the Android tablet** (optional: tap *Add to Home Screen* for fullscreen PWA mode).
   - Tap **Open Handler Setup** (or 5-tap the top-left emblem), enter your `HOST_PIN` to authorize the kiosk (issues a scoped kiosk-only cookie — never a host session), and tap **Connect BLE** to pair your PeriPage A6 printer.
   - Scan the QR code in the **Remote Host** tab with your phone to manage missions and switch themes live at `/host`.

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

## License

[MIT](LICENSE)
