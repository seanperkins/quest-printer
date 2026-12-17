# Quest Printer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use ml:executing-plans to implement this plan task-by-task; it runs the plan through swarm when `## Tracks` lists several sizeable tracks. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build Quest Printer, a classified-dossier party mission dispenser PWA for Android Chrome + PeriPage A6 BLE (`PeriPage_E04E_BLE`, `V1.44_203dpi`, 384 dots) with real-time remote host management (`/host`) backed by Netlify Functions (`.mts`) and Neon Postgres (`@neondatabase/serverless`).

**Architecture:** Shared zero-dependency contracts (`shared/`) anchor four clean subsystems: (1) pure-TS PeriPage BLE driver + 384px canvas slip renderer (`src/printer/`, `src/slip/`), (2) transactional Neon Postgres backend + cookie/PIN auth (`server/`, `netlify/functions/api.mts`), (3) offline-resilient single-flight deck & sync client (`src/missions/`, `src/sync/`), and (4) dark espionage Kiosk (`/`), PIN-locked Host Drawer, and Remote Host phone UI (`/host`).

**Tech Stack:** Vite, React 19, TypeScript, `vite-plugin-pwa`, `@netlify/functions`, `@neondatabase/serverless`, `ws`, Vitest, `@testing-library/react`, `jsdom`, `@electric-sql/pglite`.

**Spec:** `docs/superpowers/specs/2026-12-17-quest-printer-design.md` (locked at commit `61b9c18`, unanimously passed by architect, skeptic, pentester).

## Global Constraints

- Target printer: PeriPage A6 BLE (`namePrefix: "PeriPage"`, service `0000ff00-0000-1000-8000-00805f9b34fb`, `ff01` notify, `ff02` write, `ff03` flow-control notify), 384 dots wide (48 bytes/row, `0x30 0x00` little-endian), max 48 rows per `1d 76 30` band.
- Neon Postgres directly via `@neondatabase/serverless` (legacy Netlify account — never `@netlify/database`). Netlify runtime Node 22 (`NODE_VERSION = "22"`), `ws` fallback for `neonConfig.webSocketConstructor`.
- Every write transaction runs on a per-request WebSocket `Client` (`BEGIN` / `COMMIT` / `ROLLBACK` / `finally { client.end() }`) acquiring `SELECT * FROM party_state WHERE id = 'default' FOR UPDATE`.
- Cold-start DDL lives as a TypeScript constant in `server/schema.ts` (never runtime `fs.readFileSync`), runs under `SELECT pg_advisory_xact_lock(718293401)`, and clears the cached bootstrap promise on failure.
- `HOST_PIN` is never persisted in `localStorage`/`sessionStorage`, URLs, QR codes, or logs; missing `HOST_PIN` fails closed with `503`.
- Tablet Host Drawer unlock uses `POST /api/kiosk/enroll` unconditionally with `{ pin }` (shared `auth_attempts` counter), issues ONLY `qp_kiosk_session`, revokes/clears any existing `qp_host_session`, updates `qp_drawer_verifier` (salted PBKDF2-SHA256 100k iterations) ONLY on `200 OK`, and falls back to offline verifier STRICTLY on network transport loss (never HTTP errors like `401`/`429`/`503`).
- `local-store.ts` is strictly `import.meta.env.DEV`-only; production builds never fall back to local-only mode.
- Mission text is NEVER displayed on the kiosk screen (`/`) during or after printing (eyes-only on paper).
- All mission and device strings are rendered as plain React text nodes (no `dangerouslySetInnerHTML`); `netlify.toml` serves strict CSP and non-forced SPA rewrite (`force = false`).
- Single-function `config.rateLimit` on `api.mts` sized for shared residential NAT (`>= 180 req / 60s`), while Postgres `auth_attempts` enforces strict `5 failures / IP / 60s` + global backoff (bypassed for already-valid sessions).
- PWA uses `registerType: 'prompt'` and `workbox.navigateFallbackDenylist: [/^\/api\//]` so deploys never kill active BLE sessions mid-party.
- Build gate: `npm test && npm run typecheck && npm run build` all exit 0 cleanly.

## Review Focus

1. **Late `ff03` upgrade + credit drain barrier:** If a late `01 04` handshake arrives after 500ms following a fallback write, tracking credit-mode `inFlight` writes (not raw `credits >= handshakeBaseline`) ensures finalize never resolves before all credit-mode chunks are acknowledged. (Pinned in Task 2.)
2. **Hung background poll vs. guest button tap:** On dead Wi-Fi (`navigator.onLine === true`), a never-resolving background poll must be aborted immediately when the guest taps Print so the combined 1200ms pre-print budget starts at tap and printing proceeds from cache. (Pinned in Task 6.)
3. **Previously signed-in browser enrolling as kiosk:** If a host previously signed into `/host` on the tablet and then runs tablet setup (`POST /api/kiosk/enroll`), the server must revoke and clear `qp_host_session` (`Max-Age=0`) so the tablet is strictly kiosk-scoped and denied `/api/host/*` (`403`). (Pinned in Task 5.)
4. **Offline printed mission soft-deleted on host before reconnect:** Flushing a `PendingDeal` for a mission that `/host` soft-deleted while the tablet was offline must succeed (recording the physical slip in `dealt_log`) instead of returning `404` and wedging the FIFO outbox. (Pinned in Task 4.)
5. **Kiosk-cookie visitor opening `/host`:** Navigating to `/host` from an enrolled kiosk tablet receives `403` from `GET /api/host/state` and must cleanly render the Host PIN gate rather than a broken error screen. (Pinned in Task 8.)

## Tracks

- `foundation`: Task 1 — `package.json`, `tsconfig.json`, `tsconfig.server.json`, `vite.config.ts`, `vitest.config.ts`, `netlify.toml`, `.env.example`, `index.html`, `public/manifest.webmanifest`, `public/icon.svg`, `shared/types.ts`, `shared/default-missions.ts`, `shared/__tests__/default-missions.test.ts`
- `printer-slip` (after: `foundation`): Tasks 2, 3 — `src/printer/**`, `src/slip/**`
- `backend-api` (after: `foundation`): Tasks 4, 5 — `server/**`, `netlify/functions/api.mts`
- `deck-sync` (after: `foundation`): Task 6 — `src/missions/**`, `src/sync/**`
- `ui-pwa` (after: `printer-slip`, `backend-api`, `deck-sync`): Tasks 7, 8 — `src/styles/**`, `src/components/**`, `src/routes/**`, `src/App.tsx`, `src/main.tsx`, `src/__tests__/**`, `README.md`

---

### Task 1: Project Scaffold, PWA/Netlify Config & Shared Contracts

**Files:**
- Create: `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `netlify.toml`, `.env.example`, `index.html`, `public/manifest.webmanifest`, `public/icon.svg`
- Create: `shared/types.ts`, `shared/default-missions.ts`
- Test: `shared/__tests__/default-missions.test.ts`

**Interfaces:**
- Consumes: none
- Produces:
  - `shared/types.ts`: `KioskMission`, `HostMission`, `PrinterTelemetry`, `DealtEntry`, `KioskSnapshot`, `KioskStateResponse`, `HostSnapshot`, `HostStateResponse`, `PendingDeal`, `DealRequest`, `DealResponse`, `DarknessLevel`, `PrintMode`, `PrinterSettings`
  - `shared/default-missions.ts`: `DEFAULT_MISSIONS: readonly { id: string; text: string }[]` (exact 39 canonical missions `default-01`..`default-39`)

- [ ] **Step 1: Initialize `package.json` and install dependencies**
  - Scripts: `dev`, `build`, `preview`, `typecheck` (`tsc --noEmit`), `test` (`vitest run`), `test:watch` (`vitest`).
  - Dependencies: `react`, `react-dom`, `@neondatabase/serverless`, `ws`.
  - DevDependencies: `vite`, `@vitejs/plugin-react`, `vite-plugin-pwa`, `typescript`, `@types/react`, `@types/react-dom`, `@types/node`, `@types/ws`, `@netlify/functions`, `vitest`, `jsdom`, `@testing-library/react`, `@testing-library/jest-dom`, `@testing-library/user-event`, `@electric-sql/pglite`.
- [ ] **Step 2: Create `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `netlify.toml`, `.env.example`, `index.html`, `public/manifest.webmanifest`, `public/icon.svg`**
  - `vite.config.ts`: `VitePWA({ registerType: 'prompt', manifest: false, workbox: { navigateFallback: '/index.html', navigateFallbackDenylist: [/^\/api\//], runtimeCaching: [{ urlPattern: /^\/api\//, handler: 'NetworkOnly' }] } })`.
  - `netlify.toml`: `NODE_VERSION = "22"`, `build.command = "npm run build"`, `build.publish = "dist"`, `functions.directory = "netlify/functions"`, non-forced SPA rewrite (`from = "/*"`, `to = "/index.html"`, `status = 200`, `force = false`), `no-cache` headers on `/index.html` and `/sw.js`, strict CSP + `X-Content-Type-Options` + `Referrer-Policy` + `X-Frame-Options` headers on `/*`.
- [ ] **Step 3: Write failing test `shared/__tests__/default-missions.test.ts`**
  - Asserts exactly 39 missions, unique IDs `default-01`..`default-39`, non-empty trimmed text `<= 500` chars, no `everytime` or `—-` typos, includes key canonical entries (#1, #7, #8, #9, #31, #39).
- [ ] **Step 4: Run test to verify failure**
  - Run: `npx vitest run shared/__tests__/default-missions.test.ts` → Expected: FAIL (module missing).
- [ ] **Step 5: Implement `shared/types.ts` and `shared/default-missions.ts`**
- [ ] **Step 6: Run tests and typecheck**
  - Run: `npx vitest run shared/__tests__/default-missions.test.ts && npm run typecheck` → Expected: PASS.
- [ ] **Step 7: Commit**
  - `git add -A && git commit -m "chore: scaffold Vite PWA, Netlify config, and shared contracts"`

---

### Task 2: PeriPage A6 BLE Protocol, Rasterizer, CreditPacer & Client (`Track: printer-slip`)

**Files:**
- Create: `src/printer/protocol.ts`, `src/printer/rasterizer.ts`, `src/printer/transport.ts`, `src/printer/ble-transport.ts`, `src/printer/mock-transport.ts`, `src/printer/peripage-client.ts`, `src/printer/index.ts`
- Test: `src/printer/__tests__/protocol.test.ts`, `src/printer/__tests__/rasterizer.test.ts`, `src/printer/__tests__/credit-pacer.test.ts`, `src/printer/__tests__/peripage-client.test.ts`

**Interfaces:**
- Consumes: `DarknessLevel`, `PrintMode` from `shared/types.ts`
- Produces:
  - `src/printer/protocol.ts`: `PERIPAGE_SERVICE_UUID`, `PERIPAGE_NOTIFY_UUID`, `PERIPAGE_WRITE_UUID`, `PERIPAGE_FLOW_UUID`, `PRINTER_WIDTH_DOTS = 384`, `PRINTER_WIDTH_BYTES = 48`, `MAX_BAND_ROWS = 48`, `CMD_QUERY_NAME`, `CMD_QUERY_FIRMWARE`, `CMD_QUERY_SERIAL`, `CMD_QUERY_BATTERY`, `CMD_INIT_JOB`, `CMD_FINALIZE_JOB`, `encodeConcentration(level: DarknessLevel): Uint8Array`, `encodeRasterBand(rows: number, data: Uint8Array): Uint8Array`, `encodeFeed(dots: number): Uint8Array[]`, `parseBatteryReply(bytes: Uint8Array): number | null`, `parseAsciiReply(bytes: Uint8Array): string | null`, `parseFlowControl(bytes: Uint8Array): FlowEvent | null`, `encodePlainTextSlip(directiveNum: number, missionText: string, feedDots: number): Uint8Array[]`
  - `src/printer/rasterizer.ts`: `rasterizeImageData(img: { width: number; height: number; data: Uint8ClampedArray }, threshold?: number): Uint8Array`, `sliceRasterBands(packed: Uint8Array, height: number, maxBandRows?: number): { rows: number; data: Uint8Array }[]`
  - `src/printer/transport.ts`: `PrinterTransport`, `CreditPacer`, `PrinterDisconnectedError`, `PrinterTimeoutError`
  - `src/printer/ble-transport.ts`: `BlePeriPageTransport`
  - `src/printer/mock-transport.ts`: `MockPeriPageTransport`
  - `src/printer/peripage-client.ts`: `PeriPageClient`, `PrinterState`, `PrinterLogEntry`

- [ ] **Step 1: Write failing tests for `protocol.ts` and `rasterizer.ts`**
  - Verify all exact hex command bytes, little-endian `1d 76 30 00 30 00 <hLo> <hHi>`, `encodeFeed(300)` splitting into `[1b 4a ff, 1b 4a 2d]`, battery `00 1b -> 27`, malformed battery rejection, ASCII reply validation (`len >= 3`, printable only), `ff03` `01 04` / `02 64 00` / `01 01` parsing, plain-text 32-col wrap + em-dash/smart-quote sanitization.
  - Verify 384px width enforcement, MSB-first bit packing, `< 160` threshold, and 48-row slicing for non-multiple heights (e.g., 100 rows -> bands of 48, 48, 4).
- [ ] **Step 2: Run tests to verify failure**
  - Run: `npx vitest run src/printer/__tests__/protocol.test.ts src/printer/__tests__/rasterizer.test.ts` → Expected: FAIL.
- [ ] **Step 3: Implement `src/printer/protocol.ts` and `src/printer/rasterizer.ts`**
- [ ] **Step 4: Run tests to verify pass**
  - Run: `npx vitest run src/printer/__tests__/protocol.test.ts src/printer/__tests__/rasterizer.test.ts` → Expected: PASS.
- [ ] **Step 5: Write failing tests for `CreditPacer` and `PeriPageClient`**
  - `credit-pacer.test.ts`: `01 04` + `02 64 00` chunking, blocking at 0 credits & resuming on `01 01`, credit-mode `inFlight` drain barrier (including late handshake upgrade after 500ms following a fallback write — Review Focus #1!), fallback paced mode (20B / 25ms) when no handshake arrives within 500ms, reset on reconnect, disconnect & 3000ms timeout rejections.
  - `peripage-client.test.ts`: single-flight mutex serializing concurrent query + print, 60s keepalive skips when busy, 2000ms query timeout + 500ms quiet window draining a late `ff01` reply delivered after the next query is issued + shape validation, 5000ms connect timeout calling `disconnect()`, mid-job timeout strictly disconnecting GATT, unified reconnect rediscovery (listeners before `startNotifications()`, `ff03` last), lock released only in `finally`.
- [ ] **Step 6: Run tests to verify failure**
  - Run: `npx vitest run src/printer/__tests__/credit-pacer.test.ts src/printer/__tests__/peripage-client.test.ts` → Expected: FAIL.
- [ ] **Step 7: Implement `transport.ts`, `ble-transport.ts`, `mock-transport.ts`, `peripage-client.ts`, `index.ts`**
- [ ] **Step 8: Run full printer test suite and typecheck**
  - Run: `npx vitest run src/printer && npm run typecheck` → Expected: PASS.
- [ ] **Step 9: Commit**
  - `git add src/printer && git commit -m "feat(printer): add PeriPage A6 BLE protocol, rasterizer, CreditPacer, and client"`

---

### Task 3: Classified Dossier Slip Renderer (`Track: printer-slip`)

**Files:**
- Create: `src/slip/text-wrap.ts`, `src/slip/dossier-renderer.ts`, `src/slip/index.ts`
- Test: `src/slip/__tests__/text-wrap.test.ts`, `src/slip/__tests__/dossier-renderer.test.ts`

**Interfaces:**
- Consumes: `PRINTER_WIDTH_DOTS` from `src/printer/protocol.ts`
- Produces:
  - `src/slip/text-wrap.ts`: `TextMeasurer`, `wrapLines(text: string, maxWidth: number, measure: TextMeasurer): string[]`
  - `src/slip/dossier-renderer.ts`: `SlipRenderResult { width: number; height: number; imageData: { width: number; height: number; data: Uint8ClampedArray }; previewDataUrl: string | null }`, `CanvasFactory`, `renderDossierSlip(options: { directiveNum: number; missionText: string; isTestPrint?: boolean; canvasFactory?: CanvasFactory }): SlipRenderResult`

- [ ] **Step 1: Write failing tests for `text-wrap.ts` and `dossier-renderer.ts`**
  - `text-wrap.test.ts`: short mission (1 line), long missions (#31, #39), unbroken 60-char token splitting cleanly inside `maxWidth`, empty/whitespace handling.
  - `dossier-renderer.test.ts`: mock `CanvasFactory` asserts 384px width, dynamic height scaling (longer mission produces taller canvas), exact banner (`TOP SECRET // EYES ONLY`), formatted directive (`DIRECTIVE #014`), system font stacks (no external webfont), font step-down (`26px` <= 110 chars vs `22px` > 110 chars), checkboxes (`[ ] COMPLETE`, `[ ] BURN AFTER`), tear line, and `#000` test-print banner.
- [ ] **Step 2: Run tests to verify failure**
  - Run: `npx vitest run src/slip` → Expected: FAIL.
- [ ] **Step 3: Implement `src/slip/text-wrap.ts`, `src/slip/dossier-renderer.ts`, `src/slip/index.ts`**
- [ ] **Step 4: Run tests and typecheck**
  - Run: `npx vitest run src/slip && npm run typecheck` → Expected: PASS.
- [ ] **Step 5: Commit**
  - `git add src/slip && git commit -m "feat(slip): add 384px classified dossier canvas renderer and deterministic word wrap"`

---

### Task 4: Neon Postgres Schema, Bootstrap & Party Service (`Track: backend-api`)

**Files:**
- Create: `server/schema.ts`, `server/db.ts`, `server/party-service.ts`
- Test: `server/__tests__/pglite-adapter.ts`, `server/__tests__/party-service.test.ts`, `server/__tests__/concurrency.pg.test.ts`

**Interfaces:**
- Consumes: `shared/types.ts`, `shared/default-missions.ts`
- Produces:
  - `server/schema.ts`: `SCHEMA_DDL: string`, `BOOTSTRAP_LOCK_KEY = 718293401`
  - `server/db.ts`: `QueryResult`, `TxClient`, `Database`, `createNeonDatabase(connectionString: string): Database`, `ensureBootstrapped(db: Database): Promise<void>`, `resetBootstrapCacheForTests(): void`
  - `server/party-service.ts`: `PartyService` methods: `getKioskState(since?)`, `getHostState(since?)`, `addMission(text, queueNext?)`, `updateMission(id, patch)`, `deleteMission(id)`, `dealMission(req)`, `reshuffleDeck()`, `resetParty()`, `updateSettings(cooldownSeconds)`, `updatePrinterStatus(telemetry)`

- [ ] **Step 1: Write failing tests `server/__tests__/party-service.test.ts` (backed by real in-process Postgres via `@electric-sql/pglite`)**
  - Bootstrap idempotency (seeds exact 39 `default-01`..`default-39` once; rejected bootstrap clears cached promise so retry succeeds).
  - `getKioskState`: returns allowlisted enabled-only `KioskMission` fields (omits disabled, deleted, `dealtLog`), returns `{ unchanged: true, version, resetEpoch }` on version match.
  - `getHostState`: includes disabled missions, `dealtLog`, `printerStatus`, and still returns fresh `printerStatus` when `since === version` (`unchanged: true`).
  - `addMission`, `updateMission` (text, `enabled`, `queueNext: true`, `queueNext: false`), `deleteMission` (soft-delete) each bump `version` monotonically; queue tie-break `queue_order ASC NULLS LAST, created_at ASC, id ASC`.
  - `dealMission`: canonical server-side `directiveNum` + `dealt_at`, copies `mission_text` server-side, bounds `printedDirectiveNum` (`1..100000`), deduplicates `idempotencyKey` returning allowlisted kiosk shape, succeeds on soft-deleted mission (Review Focus #4!), returns `404` on unknown mission ID, auto-reshuffles when 0 active `in_deck` remain, discards stale `resetEpoch < party_state.reset_epoch` (`200 { discarded: true }`), returns `409` if 0 enabled missions exist when attempting non-soft-deleted active check (Wait: soft-deleted offline deal still logs; only unknown ID is 404).
  - `reshuffleDeck` restores `in_deck = true, queue_order = NULL` without clearing history.
  - `resetParty` upserts all 39 canonical default texts/flags, soft-deletes custom missions, increments `reset_epoch`, resets `next_directive_num = 1`, clears `dealt_log`.
- [ ] **Step 2: Write `server/__tests__/concurrency.pg.test.ts` (gated on `TEST_DATABASE_URL`, skips cleanly if unset)**
  - Spawns 2 real parallel Postgres connections to verify `FOR UPDATE` serialization across simultaneous `dealMission` calls (zero duplicate `directive_num`) and `pg_advisory_xact_lock` across simultaneous cold-start bootstraps.
- [ ] **Step 3: Run tests to verify failure**
  - Run: `npx vitest run server/__tests__/party-service.test.ts` → Expected: FAIL.
- [ ] **Step 4: Implement `server/schema.ts`, `server/db.ts`, `server/party-service.ts`**
- [ ] **Step 5: Run tests and typecheck**
  - Run: `npx vitest run server/__tests__/party-service.test.ts server/__tests__/concurrency.pg.test.ts && npm run typecheck` → Expected: PASS.
- [ ] **Step 6: Commit**
  - `git add server && git commit -m "feat(server): add Neon Postgres schema, advisory-locked bootstrap, and transactional party service"`

---

### Task 5: Cookie/PIN Auth, Rate Limiting & Netlify Functions Router (`Track: backend-api`)

**Files:**
- Create: `server/auth.ts`, `server/api-handler.ts`, `netlify/functions/api.mts`
- Test: `server/__tests__/auth.test.ts`, `server/__tests__/api.test.ts`

**Interfaces:**
- Consumes: `Database`, `ensureBootstrapped` from `server/db.ts`; `PartyService` from `server/party-service.ts`
- Produces:
  - `server/auth.ts`: `HOST_COOKIE = 'qp_host_session'`, `KIOSK_COOKIE = 'qp_kiosk_session'`, `verifyHostPinWithRateLimit(...)`, `createSession(...)`, `authenticateRequest(...)`, `revokeSession(...)`, `revokeAllKioskSessions(...)`, `assertSameOrigin(...)`
  - `server/api-handler.ts`: `createApiHandler(deps: { db: Database; hostPin: string | undefined; isHttps?: (req: Request) => boolean }): (req: Request, clientIp: string) => Promise<Response>`
  - `netlify/functions/api.mts`: Netlify Functions v2 default export + `config: { path: '/api/*', rateLimit: { action: 'rate_limit', aggregateBy: ['ip'], windowSize: 60, windowLimit: 240 } }`

- [ ] **Step 1: Write failing tests `server/__tests__/auth.test.ts` and `server/__tests__/api.test.ts` (using PGlite)**
  - Missing/empty `HOST_PIN` fails closed with `503` on auth endpoints.
  - Constant-time SHA-256 PIN verification; `POST /api/auth/verify` sets `qp_host_session` with `HttpOnly; SameSite=Strict; Path=/api` (`Secure` on HTTPS).
  - `POST /api/kiosk/enroll` requires `{ pin }` unconditionally, issues ONLY `qp_kiosk_session`, AND revokes + clears (`Max-Age=0`) any existing `qp_host_session` on a previously signed-in browser (Review Focus #3!).
  - Mixed wrong PIN failures across `/api/auth/verify` and `/api/kiosk/enroll` count toward one shared `5 / IP / 60s` limit; 6th attempt returns `429` + `Retry-After` and sets ZERO cookies.
  - Global backoff (>20 failures/min across IPs) throttles unauthenticated callers while allowing an already-enrolled `qp_kiosk_session` to verify PIN cleanly.
  - Role separation: unauthenticated `GET /api/state`, `POST /api/deck/deal`, `POST /api/printer-status` return `401`; `qp_kiosk_session` succeeds on kiosk routes and gets `403` on `/api/host/state`, `/api/missions`, `/api/deck/reshuffle`, `/api/deck/reset`, `/api/settings`, `/api/kiosk/revoke-all`.
  - Cross-origin `Origin` header or `Sec-Fetch-Site: cross-site` on mutations returns `403`.
  - Body cap `> 8192` bytes returns `413`; all responses carry `Cache-Control: no-store`; duplicate `POST /api/deck/deal` returns identical allowlisted kiosk fields.
- [ ] **Step 2: Run tests to verify failure**
  - Run: `npx vitest run server/__tests__/auth.test.ts server/__tests__/api.test.ts` → Expected: FAIL.
- [ ] **Step 3: Implement `server/auth.ts`, `server/api-handler.ts`, `netlify/functions/api.mts`**
- [ ] **Step 4: Run all server tests and typecheck**
  - Run: `npx vitest run server && npm run typecheck` → Expected: PASS.
- [ ] **Step 5: Commit**
  - `git add server netlify && git commit -m "feat(api): add cookie/PIN auth, shared Postgres rate limiting, and Netlify Functions router"`

---

### Task 6: Mission Deck Engine, Offline Drawer Verifier & Sync Stores (`Track: deck-sync`)

**Files:**
- Create: `src/missions/deck.ts`, `src/sync/drawer-verifier.ts`, `src/sync/remote-store.ts`, `src/sync/local-store.ts`, `src/sync/index.ts`
- Test: `src/missions/__tests__/deck.test.ts`, `src/sync/__tests__/drawer-verifier.test.ts`, `src/sync/__tests__/remote-store.test.ts`

**Interfaces:**
- Consumes: `shared/types.ts`, `shared/default-missions.ts`
- Produces:
  - `src/missions/deck.ts`: `selectNextMission(missions: KioskMission[], pendingDeals: PendingDeal[], resetEpoch: number, rng?: () => number): { mission: KioskMission; wrappedLocally: boolean } | null`, `computeLocalNextDirectiveNum(snapshot: KioskSnapshot, pendingDeals: PendingDeal[]): number`, `countRemainingInDeck(missions: KioskMission[], pendingDeals: PendingDeal[], resetEpoch: number): number`
  - `src/sync/drawer-verifier.ts`: `saveDrawerVerifier(pin: string, storage?: Storage): Promise<void>`, `verifyDrawerPinOffline(pin: string, storage?: Storage): Promise<boolean>`, `hasDrawerVerifier(storage?: Storage): boolean` (salted PBKDF2-SHA256 100k iterations via WebCrypto)
  - `src/sync/remote-store.ts`: `RemotePartyStore` (single-flight queue, 5s poll timeout, 8s flush timeout, 5s telemetry timeout, 1200ms combined pre-print AbortController aborting any in-flight poll immediately, monotonic `(resetEpoch, version)` guard, strict FIFO outbox dropping every `4xx` except `401`/`429`, exponential backoff on `5xx`/`429`/network, `Content-Type: application/json` validation, `401` cached-vs-fresh handling)
  - `src/sync/local-store.ts`: `LocalPartyStore` (strictly DEV-only fallback with `localStorage` + `BroadcastChannel('quest-printer-sync')`)
  - `src/sync/index.ts`: `PartyStore` interface + `createPartyStore(...)` factory enforcing `!import.meta.env.DEV` production guard.

- [ ] **Step 1: Write failing tests for `deck.ts`, `drawer-verifier.ts`, and `remote-store.ts`**
  - `deck.test.ts`: full 39-mission no-repeat cycle, FIFO `queueOrder` precedence + ID tie-break, offline cycle wrap when all enabled missions are already in `pendingDeals`, zero-enabled returns `null`, `computeLocalNextDirectiveNum` monotonicity.
  - `drawer-verifier.test.ts`: salted PBKDF2 round-trip (correct PIN true, wrong PIN false, never stores plaintext PIN).
  - `remote-store.test.ts`:
    - Late-landing older `GET /api/state` rejected by monotonic `(resetEpoch, version)` guard.
    - Never-resolving background poll aborted immediately on `prepareForPrint()` tap within 1200ms combined budget, printing from cache, followed by a later successful flush (Review Focus #2!).
    - Outbox FIFO drops every `4xx` except `401`/`429` (`400`, `403`, `404`, `413`, `422`), preserves on `401` with re-auth banner, backs off on `5xx`/`429`.
    - `401` with cached snapshot keeps cached deck printable + sets `authStatus = 'reauth_required'`; `401` without cache sets `authStatus = 'unauthorized'`.
    - Production mode (`isDev: false`) NEVER activates `LocalPartyStore` on `503` or `text/html`; dev mode (`isDev: true`) falls back cleanly on `404` or `text/html`.
- [ ] **Step 2: Run tests to verify failure**
  - Run: `npx vitest run src/missions src/sync` → Expected: FAIL.
- [ ] **Step 3: Implement `src/missions/deck.ts`, `src/sync/drawer-verifier.ts`, `src/sync/remote-store.ts`, `src/sync/local-store.ts`, `src/sync/index.ts`**
- [ ] **Step 4: Run tests and typecheck**
  - Run: `npx vitest run src/missions src/sync && npm run typecheck` → Expected: PASS.
- [ ] **Step 5: Commit**
  - `git add src/missions src/sync && git commit -m "feat(sync): add mission deck engine, PBKDF2 drawer verifier, and offline-resilient sync store"`

---

### Task 7: Local SVG QR Code, Dark Espionage Styling & Locked Host Drawer (`Track: ui-pwa`)

**Files:**
- Create: `src/styles/theme.css`, `src/components/QrCode.tsx`, `src/components/HostDrawer.tsx`
- Test: included with Task 8 (`src/__tests__/kiosk.test.tsx`)

**Interfaces:**
- Consumes: `PeriPageClient`, `MockPeriPageTransport`, `PrinterSettings`, `renderDossierSlip`, `PartyStore`, `saveDrawerVerifier`, `verifyDrawerPinOffline`, `hasDrawerVerifier`
- Produces:
  - `src/components/QrCode.tsx`: Pure zero-dependency local SVG QR encoder (`<QrCode value={url} size={180} />`) — zero external image/network calls, works under strict `img-src 'self'`.
  - `src/components/HostDrawer.tsx`: PIN-locked slide-over drawer:
    - Calls `POST /api/kiosk/enroll` unconditionally on unlock, updates `qp_drawer_verifier` ONLY on `200 OK`, keeps drawer locked on HTTP `401`/`429`/`503`/`5xx`, falls back to `verifyDrawerPinOffline` STRICTLY on network transport error (`TypeError`/offline) on an enrolled device exposing local controls only (Reprint / BLE / Darkness / Feed).
    - Auto-relocks on close or 2 minutes idle, clearing rendered slip previews and BLE log DOM nodes.
    - Tabs: Printer (BLE connect/disconnect, Scan All fallback, device info/battery, Darkness, Feed slider, Graphic/Plain-Text mode, Simulator preview-only toggle + live 384px slip preview, Test Print `#000`, BLE log), Remote Host (enroll status, `<QrCode value={`${origin}/host`} />`, sync/outbox status, manual PWA update check), Local/Recovery (Reprint Last Slip from in-memory record, local offline cooldown).

- [ ] **Step 1: Implement `src/styles/theme.css`, `src/components/QrCode.tsx`, and `src/components/HostDrawer.tsx`**
- [ ] **Step 2: Run typecheck**
  - Run: `npm run typecheck` → Expected: PASS.
- [ ] **Step 3: Commit**
  - `git add src/styles src/components && git commit -m "feat(ui): add dark espionage theme, local SVG QR code, and PIN-locked Host Drawer"`

---

### Task 8: Kiosk Page (`/`), Remote Host Phone Dashboard (`/host`), Routing, PWA Wiring, Integration Tests & README (`Track: ui-pwa`)

**Files:**
- Create: `src/routes/KioskPage.tsx`, `src/routes/HostPage.tsx`, `src/App.tsx`, `src/main.tsx`, `README.md`
- Test: `src/__tests__/setup.ts`, `src/__tests__/kiosk.test.tsx`, `src/__tests__/host.test.tsx`

**Interfaces:**
- Consumes: `src/printer/*`, `src/slip/*`, `src/missions/*`, `src/sync/*`, `src/components/*`
- Produces: Complete SPA routing `/` → `KioskPage` and `/host` → `HostPage`, Wake Lock hook, PWA prompt registration (`virtual:pwa-register`), and full end-to-end UI test suite.

- [ ] **Step 1: Write failing UI integration tests `src/__tests__/kiosk.test.tsx` and `src/__tests__/host.test.tsx`**
  - `kiosk.test.tsx`:
    - Pressing `PRINT MISSION` prints via mock transport, displays `DIRECTIVE #001 PRINTED` + `TEAR & CONCEAL`, **never renders the mission text anywhere on the kiosk screen** (eyes-only assertion!), enforces cooldown, blocks concurrent presses, and preserves the mission undealt when the printer throws.
    - Simulator mode previews rendered slip without calling `POST /api/deck/deal` or mutating `pendingDeals`.
    - An unpaired kiosk tab NEVER emits `{ connected: false }` to `POST /api/printer-status`.
    - Hidden emblem 5-tap (or 2s long-press) opens locked Host Drawer; online unlock calls `/api/kiosk/enroll` (never `/api/auth/verify`) and only saves `qp_drawer_verifier` on `200 OK`; `401`/`429`/`503` keep drawer locked; transport loss on enrolled device unlocks local controls (Reprint) via `qp_drawer_verifier`; closing or 2m idle timer relocks and clears sensitive DOM.
  - `host.test.tsx`:
    - PIN gate authenticates via `POST /api/auth/verify`; `403` from a kiosk-only cookie renders the Host PIN gate cleanly (Review Focus #5!); production `503` stays locked with clear error.
    - Real-time add mission (+ Queue Next toggle), inline edit, queue/unqueue, enable/disable, confirm-remove, reshuffle, two-step reset, cooldown change, and 3s polling refreshing `printerStatus` even on `unchanged: true`.
- [ ] **Step 2: Run tests to verify failure**
  - Run: `npx vitest run src/__tests__` → Expected: FAIL.
- [ ] **Step 3: Implement `src/routes/KioskPage.tsx`, `src/routes/HostPage.tsx`, `src/App.tsx`, `src/main.tsx`, `README.md`**
- [ ] **Step 4: Run full verification gate**
  - Run: `npm test && npm run typecheck && npm run build` → Expected: PASS (all green, zero warnings/errors).
- [ ] **Step 5: Commit**
  - `git add src README.md && git commit -m "feat(app): add Kiosk terminal, Remote Host dashboard, integration tests, and README"`
