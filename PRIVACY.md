# Privacy Policy — Splicy Browser Extension

**Effective Date:** December 14, 2026

Splicy ("the Extension") is a local-first, Bring-Your-Own-Endpoint (BYOE) browser extension for Chrome and Firefox that lets you collect images from webpages or your local device, assign generation roles in a browser Side Panel / Sidebar, and submit video or image generation jobs to an API endpoint that **you** configure.

## 1. Developer Data Collection
**Splicy's developer does not collect, track, sell, or receive any of your personal data, browsing history, images, prompts, outputs, or API keys.**
- No analytics, telemetry, crash reporting, or advertising SDKs are bundled in Splicy.
- Splicy does not operate a central developer backend that proxies your requests.

## 2. Data Stored Locally on Your Device
All extension state stays locally inside your browser profile until you delete it or uninstall Splicy:
- **Media Tray images & cached outputs:** Stored locally in your browser's `IndexedDB` (`splicy-media-db`).
- **Settings, drafts, and job metadata:** Stored locally in extension local storage (`storage.local`).
- **API keys (Video, Image, and optional Vision LLM):** Stored locally in `storage.local`, or — when you enable **Session-only API keys** in **Settings → Safety & Privacy** — stored in `storage.session` so keys are cleared automatically when your browser closes.

## 3. Data Sent to User-Configured Endpoints
Splicy sends network requests **only** when you explicitly configure an endpoint and trigger an action (such as testing a connection, enhancing a prompt, or clicking **Generate**):
- **Your Generation API Endpoint(s) (BYOE):** Receive only the images you explicitly assign to a job, your prompt/generation settings, and your Bearer API token. Video and Image generation can share one endpoint or use separate endpoints configured in **Settings → API**. Page URLs (`tab.url`) and browsing history are **never** attached or transmitted.
- **Optional Vision LLM / Prompt Enhancer:** If you configure an OpenAI-compatible vision endpoint (or use an endpoint that auto-exposes `/v1/chat/completions`) and enable Multimodal AI or click **Enhance**, Splicy sends the currently assigned frame/reference images and prompt text directly to that endpoint.
- **Optional Local Agent Bridge (Default OFF):** Disabled by default with zero localhost traffic. If you explicitly turn it on in **Settings → Local Agent**, the extension connects only to `127.0.0.1` (your own computer) using a pairing token you configure, so local developer agents (MCP) can stage drafts or inspect job status. API keys are never exposed over the bridge.

Any data sent to your chosen third-party or self-hosted API provider is governed by that provider's own privacy policy.

## 4. Browser Permissions Usage
Splicy requests only minimal Manifest V3 permissions and **no broad `host_permissions`**:
- `contextMenus`: Adds right-click options to send an image or pick an image on the current page.
- `sidePanel` *(Chrome)* / `sidebar_action` *(Firefox)*: Displays the Splicy workspace alongside your browser tabs.
- `storage`: Saves your settings, drafts, and local job metadata in your browser.
- `activeTab` & `scripting`: Runs an on-demand image capture helper **only** after you click a Splicy right-click menu item on the current tab (no persistent content scripts).
- `alarms`: Keeps the opt-in Local Agent Bridge alive when explicitly enabled.
- `clipboardRead` *(optional, requested only on demand)*: Allows one-click clipboard image paste when you choose to grant it.

## 5. Your Controls & Data Deletion
You can clear cached outputs, delete individual tray images, clear local job history, or switch to session-only API key storage at any time inside **Splicy → Settings**. Uninstalling Splicy removes all locally stored extension data from your browser.

## 6. Contact
For privacy questions or security reports, contact the publisher via the support link listed on Splicy's Chrome Web Store or Firefox Add-ons page.
