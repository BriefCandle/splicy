# Splicy — Chrome Web Store Submission Kit

Everything needed to submit **Splicy v1.0.0** in the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole).

---

## 1. Upload Package
- **Package file:** `splicy-cws.zip`
- **Build command:** `npm run pack:cws`
- **Manifest version:** Manifest V3 (`version: "1.0.0"`)

---

## 2. Store Listing Copy

### Title (29 / 45 chars max)
```
Splicy — Web Pics to AI Video
```

### Summary / Short Description (122 / 132 chars max)
```
Grab any web or local pic, splice frames or references in a side panel, and generate AI video or images with your own API.
```

### Category
- Primary: **Art & Design** *(or **Tools**)*
- Language: **English**

### Detailed Description
```
Turn any image you find on the web into AI video — right from Chrome's Side Panel, powered by your own API endpoint.

Splicy is a lightweight, privacy-first, Bring-Your-Own-Endpoint (BYOE) studio extension for creators, filmmakers, and developers. Collect reference images across browser tabs or from your computer, splice them into First/Last Frame or multi-reference slots, and submit video or image generation jobs without leaving your browsing flow.

KEY FEATURES
• Grab any image from any webpage — Right-click any image → "Add image to Splicy", or use "Pick image on page" for sites with overlays, CSS backgrounds, or <canvas> elements. You can also upload, drag & drop, or paste images with Cmd/Ctrl+V.
• Splice frames & references effortlessly — Switch between Video and Image generation, assign collected tray images to First / Last Frame (FL2VA) or Ref 1–3 (Ref2VA & Image), or leave slots empty for automatic Text-to-Video.
• Bring Your Own Endpoint (BYOE) — Quick-connect one unified API (URL + token or single-paste Setup Token), or configure separate Video, Image, and Vision LLM endpoints independently. Splicy is completely provider-agnostic.
• Real-time job updates, lineage & local media cache — Watch generation progress live via WebSocket push (with gentle batched fallback), preview videos in a built-in lightbox, track image-to-video lineage, pin favorites, and export as a folder or ZIP archive.
• Optional Multimodal AI & Prompt Guides — Connect any OpenAI-compatible vision model to write detailed prompts from your frames and quick ideas (with @ slot mentions), plus customizable per-mode prompt guides.
• Optional Local Agent Bridge (MCP, Off by default) — Opt in under Settings → Local Agent to connect local AI coding agents (Antigravity, Claude Code, Codex) over 127.0.0.1 with strict Stage-only / Allow-submit safety controls.

PRIVACY & MINIMAL PERMISSIONS
• Zero broad site permissions (no host_permissions, no persistent content scripts).
• Collected tray images stay in your local browser storage (IndexedDB) until you click Generate.
• Browsing URLs are never sent to your API provider.
• Optional Session-only API key mode clears keys automatically when Chrome closes.
• Zero developer analytics or tracking.
```

---

## 3. Privacy Practices Tab (Copy-Paste Ready)

### Single Purpose Description
```
Splicy provides a Chrome Side Panel workspace to capture user-selected images from webpages or local files, assign them as video/image generation frames or references, and submit generation jobs to a user-configured API endpoint.
```

### Permission Justifications

- **`contextMenus`**
  ```
  Adds two user-initiated right-click menu actions ("Add image to Splicy" on images and "Pick image on page (Splicy)" on pages) so users can send an image from any webpage into their local Splicy tray.
  ```

- **`sidePanel`**
  ```
  Displays the Splicy workspace (Studio, Images Library, History, and Settings) in Chrome's native Side Panel alongside open browser tabs.
  ```

- **`storage`**
  ```
  Saves user configuration (BYOE endpoint URL, optional session-only API key settings, prompt enhancer settings, cache policy, and draft job state) locally in chrome.storage.local and chrome.storage.session.
  ```

- **`activeTab`**
  ```
  Grants temporary, user-invoked access strictly to the current active tab when the user clicks a Splicy context menu item, avoiding broad host_permissions.
  ```

- **`scripting`**
  ```
  Injects a one-shot, on-demand script into the active tab only after the user clicks "Add image to Splicy" or "Pick image on page (Splicy)" to read or select the chosen image without using persistent content scripts.
  ```

- **`alarms`**
  ```
  Maintains a periodic keepalive solely when the user explicitly opts in to the Local Agent Bridge (127.0.0.1) in Settings; no alarms run when the bridge is disabled (the default).
  ```

- **`clipboardRead` *(optional permission)***
  ```
  Requested on demand only if the user clicks the clipboard paste button in the Side Panel to read an image from the system clipboard into their local Media Tray.
  ```

### Remote Code
- Select: **No, I am not using remote code.**
- *(All JavaScript and CSS are statically bundled inside `dist/` at build time; no remote scripts, `eval`, or `new Function` are used.)*

### Data Usage Disclosures
- **Does the extension collect or transmit user data to the developer?** **No.** (Leave all developer data-collection checkboxes unchecked; Splicy has no developer server or analytics.)
- **Certify compliance with Chrome Web Store Developer Program Policies (Limited Use):** Check all 3 boxes.
- **Privacy Policy URL:** `https://briefcandle.github.io/splicy/privacy/` *(enable GitHub Pages from `main` → `/docs` in `BriefCandle/splicy` Settings → Pages)*.
- **Homepage / Support URL:** `https://briefcandle.github.io/splicy/` · `https://github.com/BriefCandle/splicy/issues`

---

## 4. Graphic Assets Checklist

| Asset | Required Size | Status | Path |
|---|---|---|---|
| Store Icon | `128×128` PNG | Ready | `store-assets/icon-store-128.png` |
| Small Promo Tile | `440×280` 24-bit PNG (no alpha) | Ready | `store-assets/promo-small-440x280.png` |
| Screenshots (4) | `1280×800` 24-bit PNG (no alpha) | Ready | `store-assets/screenshot-{1..4}-*.png` |

### Included 4 Screenshots (`1280×800`, 24-bit RGB PNG)
1. **Grab & Splice (Studio):** `store-assets/screenshot-1-studio.png` — Right-click `"Add image to Splicy"` + Studio tray, `1st` frame slot, Multimodal prompt, and `Generate Video`.
2. **History & Reference Cards:** `store-assets/screenshot-2-history.png` — Completed animal videos & photo with duration/storage pills, pin badge, and miniature reference cards.
3. **Built-In Video Lightbox:** `store-assets/screenshot-3-lightbox.png` — Playing a completed video clip with Download, Pinned, and Info controls.
4. **Spacious Multi-Plane Settings:** `store-assets/screenshot-4-settings.png` — Clean Settings menu (`API`, `Prompt Guides`, `Cache & Storage`, `Media Quality`, `Export & Backup`, `History Sync`, `Local Agent`, `Safety & Privacy`).

---

## 5. Pre-Submission Checklist
- [x] GitHub Pages (`main` → `/docs`) live on `BriefCandle/splicy` (`https://briefcandle.github.io/splicy/privacy/`).
- [x] 4 `1280×800` 24-bit RGB screenshots ready in `store-assets/`.
- [ ] Upload `splicy-cws.zip`.
- [ ] Upload `store-assets/icon-store-128.png`, `store-assets/promo-small-440x280.png`, and `store-assets/screenshot-{1..4}-*.png`.
