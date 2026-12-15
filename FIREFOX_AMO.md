# Splicy — Firefox Add-ons (AMO) Submission Kit

Everything needed to submit **Splicy v1.0.0** on the [Mozilla Add-ons Developer Hub](https://addons.mozilla.org/developers/).

---

## 1. Upload Packages

Because Splicy is compiled with Vite, TypeScript, React, and Tailwind CSS, Mozilla AMO requires **two** uploads for each version:

1. **Built extension package:** `splicy-firefox.zip`
   - Build command: `npm run pack:firefox`
   - Output directory: `dist-firefox/` (uses `manifest.firefox.json` → `manifest.json`)
   - Manifest version: **Manifest V3** (`version: "1.0.0"`)
   - Gecko Add-on ID: `splicy@briefcandle.github.io`
   - Minimum Firefox version: `142.0`
   - Data collection declaration: `browser_specific_settings.gecko.data_collection_permissions.required = ["none"]`

2. **Source code archive:** `splicy-firefox-source.zip`
   - Build command: `npm run pack:firefox:source`
   - Contains raw source (`src/`, `public/`, `bridge/`, `test/`, `manifest.firefox.json`, `package.json`, `package-lock.json`, `vite.config.ts`, `tsconfig.json`, `sidepanel.html`) with `node_modules/`, `dist/`, `dist-firefox/`, and `*.zip` excluded.
   - When AMO asks **"Do you need to submit source code?"**, select **Yes** and upload `splicy-firefox-source.zip`.

---

## 2. Notes to Reviewers (Copy-Paste Ready)

```
Splicy is a Manifest V3 Firefox Sidebar extension built with Vite, TypeScript, React, and Tailwind CSS.

Build instructions from the uploaded source archive (Node.js 20+ LTS / npm 10+):
1. Unzip the source archive into an empty directory.
2. Run: npm ci
3. Run: npm run pack:firefox
   - Built files are output to dist-firefox/
   - Packaged extension archive is written to splicy-firefox.zip

Optional verification commands:
- npm run typecheck
- npm test

Architecture & Permissions Summary:
- Zero host_permissions and zero persistent content scripts.
- contextMenus + activeTab + scripting: injects a one-shot helper only after the user clicks "Add image to Splicy" or "Pick image on page (Splicy)" in the right-click menu.
- storage: stores user-configured BYOE endpoint settings, drafts, and job metadata in storage.local (and optional session-only API tokens in storage.session).
- alarms: used solely as a keepalive when the user explicitly opts in to the Local Agent Bridge (127.0.0.1, OFF by default).
- clipboardRead (optional_permissions): requested on demand only if the user clicks the Paste button inside the sidebar.
- No developer data collection, analytics, telemetry, or remote code execution. Network requests go only to endpoints explicitly configured by the user.
- Note on addons-linter warnings: Splicy's own source code uses zero innerHTML / dangerouslySetInnerHTML calls (all DOM updates use React JSX and native DOM methods like replaceChildren). The 2 remaining innerHTML warnings in assets/sidepanel-*.js come strictly from unmodified react-dom internals.
```

---

## 3. AMO Store Listing Copy

### Add-on Name (29 / 50 chars max)
```
Splicy — Web Pics to AI Video
```

### Add-on URL Slug
```
splicy
```

### Summary (120 / 250 chars max)
```
Grab any web or local pic, splice frames or references in a sidebar, and generate AI video or images with your own API.
```

### Categories (choose up to 2)
- Primary: **Photos, Music & Videos**
- Secondary: **Web Development** *(or **Other**)*

### License
- Match your repository license (or **All Rights Reserved** / **MIT** — keep consistent with `BriefCandle/splicy`).

### Description
```
Turn any image you find on the web into AI video — right from Firefox's Sidebar, powered by your own API endpoint.

Splicy is a lightweight, privacy-first, Bring-Your-Own-Endpoint (BYOE) studio extension for creators, filmmakers, and developers. Collect reference images across browser tabs or from your computer, splice them into First/Last Frame or multi-reference slots, and submit video or image generation jobs without leaving your browsing flow.

KEY FEATURES
• Grab any image from any webpage — Right-click any image → "Add image to Splicy", or use "Pick image on page (Splicy)" for sites with overlays, CSS backgrounds, or <canvas> elements. You can also upload, drag & drop, or paste images with Cmd/Ctrl+V.
• Splice frames & references effortlessly — Switch between Video and Image generation, assign collected tray images to First / Last Frame (FL2VA) or Ref 1–3 (Ref2VA & Image), or leave slots empty for automatic Text-to-Video.
• Bring Your Own Endpoint (BYOE) — Quick-connect one unified API (URL + token or single-paste Setup Token), or configure separate Video, Image, and Vision LLM endpoints independently. Splicy is completely provider-agnostic.
• Real-time job updates, lineage & local media cache — Watch generation progress live via WebSocket push (with gentle batched fallback), preview videos in a built-in lightbox, track image-to-video lineage, pin favorites, and export as a ZIP archive.
• Optional Multimodal AI & Prompt Guides — Connect any OpenAI-compatible vision model to write detailed prompts from your frames and quick ideas (with @ slot mentions), plus customizable per-mode prompt guides.
• Optional Local Agent Bridge (MCP, Off by default) — Opt in under Settings → Local Agent to connect local AI coding agents (Antigravity, Claude Code, Codex) over 127.0.0.1 with strict Stage-only / Allow-submit safety controls.

PRIVACY & MINIMAL PERMISSIONS
• Zero broad site permissions (no host_permissions, no persistent content scripts).
• Collected tray images stay in your local browser storage (IndexedDB) until you click Generate.
• Browsing URLs are never sent to your API provider.
• Optional Session-only API key mode clears keys automatically when Firefox closes.
• Zero developer analytics or tracking (data_collection_permissions: none).
```

### URLs & Support
- **Homepage:** `https://briefcandle.github.io/splicy/`
- **Support Site:** `https://github.com/BriefCandle/splicy/issues`
- **Privacy Policy:** Paste contents of `PRIVACY.md` into AMO's Privacy Policy field (and link `https://briefcandle.github.io/splicy/privacy/`).

---

## 4. Graphic Assets Checklist

AMO does not require a promo tile — reuse your existing icon and 4 screenshots:

| Asset | AMO Recommendation | Status | Path |
|---|---|---|---|
| Add-on Icon | `128×128` PNG (auto-scaled) | Ready | `store-assets/icon-store-128.png` *(or `store-assets/icon-master-512.png`)* |
| Screenshots (4) | `1280×800` PNG | Ready | `store-assets/screenshot-{1..4}-*.png` |

### Included 4 Screenshots (`1280×800`, 24-bit RGB PNG)
1. **Grab & Splice (Studio):** `store-assets/screenshot-1-studio.png`
2. **History & Reference Cards:** `store-assets/screenshot-2-history.png`
3. **Built-In Video Lightbox:** `store-assets/screenshot-3-lightbox.png`
4. **Spacious Multi-Plane Settings:** `store-assets/screenshot-4-settings.png`

---

## 5. Local Testing in Firefox Before Upload

1. Build Firefox target: `npm run build:firefox`
2. Open `about:debugging#/runtime/this-firefox` in Firefox 142+.
3. Click **Load Temporary Add-on…** and pick `dist-firefox/manifest.json`.
4. Verify:
   - Clicking the Splicy toolbar button toggles the Firefox Sidebar.
   - Right-clicking an image → **Add image to Splicy** opens the sidebar and adds the image to the Media Tray.
   - Right-clicking a page → **Pick image on page (Splicy)** highlights and captures an element.
   - Settings UI shows `Firefox` wording (e.g., "cleared automatically when Firefox closes"), and ZIP export works cleanly.

---

## 6. Pre-Submission Checklist
- [x] `manifest.firefox.json` includes `browser_specific_settings.gecko.id` (`splicy@briefcandle.github.io`), `strict_min_version: "142.0"`, and `data_collection_permissions.required: ["none"]`.
- [x] `addons-linter` passes with **0 errors** (only 2 expected `UNSAFE_VAR_ASSIGNMENT` warnings from unmodified `react-dom` internals; zero `innerHTML` in Splicy's own `src/`).
- [x] Built `splicy-firefox.zip` and `splicy-firefox-source.zip` verified with clean `npm ci && npm run pack:firefox` rebuild + full test suite.
- [ ] Sync updated `docs/` (`docs/index.html` and `docs/privacy/index.html`) to `BriefCandle/splicy` if you want GitHub Pages to reflect Firefox support immediately.
- [ ] Sign in at [addons.mozilla.org/developers](https://addons.mozilla.org/developers/) → **Submit a New Add-on** → choose **On this site** (Listed).
- [ ] Upload `splicy-firefox.zip`, select **Yes** for source code, upload `splicy-firefox-source.zip`, and paste **Notes to Reviewers**.
- [ ] Fill listing copy, privacy policy, and upload `store-assets/icon-store-128.png` + `store-assets/screenshot-{1..4}-*.png`.
