---
schemaVersion: 1
slug: quest-printer
title: "Quest Printer"
tagline: "Thermal-paper party mission dispenser for tablets and PeriPage BLE printers."
why: "Secret party games are way more fun when your objective lands on a physical receipt you can pocket instead of a text message. I built Quest Printer so an Android tablet talks straight to a pocket PeriPage A6 Bluetooth thermal printer with zero bridge server, printing secret missions while keeping the screen spoiler-free."
kind: tool
tags: ["party", "bluetooth", "hardware", "pwa"]
launched: 2026-12-17
links:
  repo: https://github.com/seanperkins/quest-printer
cover: ./cover.png
coverAlt: "Quest Printer Classified Dossier tablet kiosk showing a single oversized Print Mission button, directive counter, and BLE printer status with zero spoilers on screen."
screenshots:
  - src: ./shots/themes-showcase.png
    alt: "Showcase of all seven Quest Printer host-selectable kiosk themes—Classified Dossier, Fantastical Quest, Neon Bounty, 8-Bit Arcade, Velvet Speakeasy, Starship Log, and Midnight Oracle—paired with their 58mm thermal slip layouts."
    device: desktop
  - src: ./shots/host-console.png
    alt: "Mobile Handler Console at /host showing deck telemetry, quick-add mission form with Queue Next toggle, theme tab, and filterable mission cards."
    device: phone
palette:
  source: "src/styles/theme.css (Classified Dossier obsidian and amber palette, plus manila-paper light counterpart)"
  light:
    ground: "#f5f1e6"
    surface: "#fffdf7"
    ink: "#161a21"
    muted: "#4d5666"
    rule: "#d4cbb8"
    accent: "#9a5204"
  dark:
    ground: "#0b0d10"
    surface: "#13171e"
    ink: "#e8e4d9"
    muted: "#9aa4b5"
    rule: "#2b3444"
    accent: "#f59e0b"
facts:
  platform: ["web", "Android PWA", "PeriPage A6"]
  tech: ["TypeScript", "React 19", "Web Bluetooth", "Netlify Functions", "Neon Postgres"]
  license: MIT
  builtWith: "TypeScript, React 19, Web Bluetooth, Netlify Functions, and Neon Postgres"
---

- Connects directly from Chrome on an Android tablet to a **PeriPage A6 BLE thermal printer** (`203 dpi`, 58mm paper) over GATT service `0xff00` with credit-based flow control, 384px canvas rasterization, battery keepalive, and plain-text fallback—no bridge server required.
- Switches live from `/host` across **seven animated kiosk and thermal slip themes**: *Classified Dossier*, *Fantastical Quest*, *Neon Bounty*, *8-Bit Arcade*, *Velvet Speakeasy*, *Starship Log*, and *Midnight Oracle*.
- Keeps the tablet terminal (`/`) strictly eyes-only: guests tap one oversized button, see `DIRECTIVE #014 PRINTED // TEAR & CONCEAL`, and tear off their secret paper mission with zero on-screen spoilers.
- Gives the host a PIN-protected mobile console (`/host`) and auto-relocking tablet drawer to add or prioritize missions (**Queue Next**), monitor live dealt history and printer battery, preview slips in Simulator mode, and reprint after paper jams.
- Stays party-proof offline with `localStorage` deck caching and an idempotent FIFO print outbox that reconciles automatically when Wi-Fi returns.
