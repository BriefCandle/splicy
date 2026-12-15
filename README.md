# Splicy — Turn Any Web Image into AI Video (BYOE Extension, Manifest V3)

**Splicy** is a lightweight, provider-agnostic Chrome Side Panel & Firefox Sidebar extension for grabbing images across browser tabs or your local computer, splicing generation roles (`First / Last Frame` for `FL2VA`, or `Ref 1–3` for `Ref2VA` and `Image`), and generating AI video or images with any Bring-Your-Own-Endpoint (BYOE) API.

## Security & Minimal Permission Design

- **Minimal permissions only:** `contextMenus`, `sidePanel` *(Chrome)* / `sidebar_action` *(Firefox)*, `storage`, `activeTab`, `scripting`, `alarms`.
- **Zero install-time site warnings:** No `host_permissions`, no `optional_host_permissions`, no `nativeMessaging`, no `declarativeNetRequest`, and no persistent content scripts.
- **Local-first privacy:** Collected Media Tray images are stored locally in IndexedDB until you click **Generate**. Browsing URLs (`tab.url`) are never transmitted to your API provider.
- **Session-only API key option:** Optionally keep your API key in `storage.session` so it clears automatically when your browser closes.

## Optional Local Agent Bridge (MCP, Default OFF)

Splicy includes a thin, opt-in local bridge (**disabled by default**, zero localhost traffic until enabled) so local agents such as Antigravity, Codex, Claude Code, or local scripts can manage your Splicy tray, Studio drafts, job history, pins, and exports while you watch visually in the side panel.

1. Open Splicy → **Settings → Local Agent** and turn on **Local Agent Bridge (MCP)**.
2. Choose **Stage only** (safe default — agent stages drafts, pins, and exports while you click Generate) or **Allow submit** (lets the agent also submit jobs).
3. Copy the ready-to-paste MCP configuration snippet (or run `node bridge/splicy-mcp.mjs --print-config`) and add it to your agent's MCP config.
4. For plain shell/Python scripts, run `node bridge/splicy-mcp.mjs --serve` and `POST http://127.0.0.1:<port>/rpc` with `Authorization: Bearer <token>`.

The bridge binds strictly to `127.0.0.1`, blocks browser webpage `Origin` headers, verifies a pairing token on every connection, and never exposes your stored API keys or arbitrary browser control.

## Core User Flow

1. **Configure an endpoint:** On first launch (or in **Settings → API**), paste your API domain/URL + Bearer token (or a single-paste Setup Token) and click **Connect**. Unified endpoints that expose `/v1/models` + `/v1/chat/completions` auto-configure the Vision LLM too; open **Configs** in **Settings → API** to customize Video, Image, and LLM endpoints independently.
2. **Collect & manage images:**
   - Right-click any web image → **Add image to Splicy**.
   - On pages that block image right-click (overlays, CSS backgrounds, `<canvas>`), right-click anywhere → **Pick image on page (Splicy)**.
   - Or click **Upload**, drag & drop files, or press `Cmd/Ctrl+V` inside the Side Panel. View saved images and their generation lineage anytime in the **Images** tab.
3. **Assign roles & submit:**
   - Toggle between **Video** (`1st` / `Last` frames for `FL2VA`, `R1`–`R3` for `Ref2VA`, or leave slots empty for automatic `Text2VA`) and **Image**.
   - Use **Multimodal AI** mode for quick idea-to-video generation (with `@` mentions to reference image slots), or switch it off to craft or enhance prompts directly.
4. **Live push updates:** Splicy uses push-first WebSocket tickets (`POST /v1/events/ticket` → `GET /v1/events?ticket=...`) for zero-polling real-time job updates, gracefully falling back to gentle 15s batched `GET /v1/jobs?ids=...` sync for providers that don't expose push events.

## Build & Load Unpacked

### Chrome
```bash
npm run build
```

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select `dist/`.

### Firefox
```bash
npm run build:firefox
```

1. Open `about:debugging#/runtime/this-firefox` in Firefox (142+).
2. Click **Load Temporary Add-on…** and select `dist-firefox/manifest.json`.
3. To package for Mozilla Add-ons (AMO), run `npm run pack:firefox` and `npm run pack:firefox:source` (see [FIREFOX_AMO.md](FIREFOX_AMO.md)).

## Local End-to-End Test Server

```bash
node mock-server.mjs
```

Copy the printed **Setup Token** into Splicy's **Settings** tab to test capture, submission, live WebSocket push updates, playback, and download locally.

## Expected Neutral BYOE API Contract

All authenticated calls send `Authorization: Bearer <api_key>` over standard CORS (`Access-Control-Allow-Origin: *`).

| Endpoint | Purpose | Required |
|---|---|---|
| `POST /v1/jobs` | Submit video (`fl2va` / `ref2va` / `text2va`) or `image` job with inline `data:image/...;base64,...` inputs | Required |
| `GET /v1/jobs` | List jobs & batched status lookup (`?ids=id1,id2,...`) | Required |
| `GET /v1/jobs/:jobId/file` | Download completed video/image binary (Bearer-authenticated) | Required |
| `DELETE /v1/jobs/:jobId` | Delete a job | Optional |
| `POST /v1/events/ticket` & `GET /v1/events?ticket=...` | Short-lived single-use ticket for real-time WebSocket `job_update` push | Optional (falls back to 15s batched sync) |
| `GET /v1/credits/balance` | Display credit balance badge (`balanceMicro` or `credits` / `credits_remaining`) | Optional |
| `POST /v1/quote` | Display pre-submit cost estimate | Optional |
| `GET /v1/runtimes` | Endpoint health / runtime discovery | Optional |
| `GET /v1/models` & `POST /v1/chat/completions` | OpenAI-compatible Vision LLM prompt enhancement | Optional |
