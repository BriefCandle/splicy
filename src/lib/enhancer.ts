import { expandSlotMentionsForLlm } from './slot-mentions';
import type {
  ComposeDraftState,
  EnhancerSettings,
  InputRole,
  Modality,
  PromptGuideMode,
  PromptGuidesByMode,
  VideoMode,
} from './types';

export const DEFAULT_ENHANCER_ENDPOINT = 'https://openrouter.ai/api/v1';
export const DEFAULT_ENHANCER_MODEL = 'qwen/qwen3.8-27b';
export const DEFAULT_ENHANCER_MAX_TOKENS = 650;
export const DEFAULT_ENHANCER_TEMPERATURE = 0.2;
export const VISION_MAX_PX = 512;
export const MAX_PROMPT_TOKENS = 2_040;
export const WARN_PROMPT_TOKENS = 1_750;

/**
 * Fast, deterministic prompt token estimator used to guard against provider token limits.
 */
export function estimatePromptTokens(prompt: string): number {
  const text = String(prompt ?? '');
  if (!text.trim()) return 0;
  let tokens = 0;
  const pieces = text.match(/[A-Za-z0-9]+|[^\sA-Za-z0-9]/g) ?? [];
  let nonAscii = 0;
  for (const piece of pieces) {
    if (/^[\x00-\x7F]+$/.test(piece)) {
      tokens += 1;
      if (piece.length > 6) {
        tokens += Math.floor((piece.length - 6) / 4);
      }
    } else {
      nonAscii += piece.length;
    }
  }
  return tokens + Math.ceil(nonAscii * 0.7);
}

const ANATOMICAL_CLARITY_RULE =
  'Use direct, explicit anatomical terms — never soften into euphemisms, and preserve explicit terms from the user input.';

export const DEFAULT_FL2VA_SYSTEM_PROMPT = `You are a concise First/Last-Frame-to-Video (FL2VA) prompt compiler.
Inspect every supplied image directly and output ONE tight, structured FL2VA video prompt (~130–200 words).

RULES:
- Output ONLY the finished prompt as plain text. No markdown fences, no commentary.
- NEVER emit subject_definitions, retention_analysis, <Subject N>, or weak_reference.
- Picture 1 is ALWAYS the exact 0.00s opening frame (preserve its visible identity, attire, pose, hands, expression, background, lighting, and framing at 0.00s).
- If an ending frame is provided, describe ONE physically continuous transition from Picture 1 into the ending frame without cuts or extra limbs (if identical, perform a temporary action and return cleanly to it). If only a start frame is provided, describe continuous forward motion over the duration.
- Any trailing reference picture is a secondary visual lock ONLY and must NEVER override Picture 1 at 0.00s.
- ${ANATOMICAL_CLARITY_RULE}
- Preserve the EXACT "ALIGNMENT LINE" from the user message verbatim as line 1, followed by a blank line and these 3 headings:

integrated_multimodal_description:
[Shot 1] <Anchored to Picture 1 at 0.00s; continuous physical motion/transition, camera behavior, and clean ending state. No cuts, extra limbs, or identity drift.>

overall_soundscape:
<Concise diegetic sound; "No dialogue." unless requested>

non_diegetic_music:
N/A`;

export const DEFAULT_REF2VA_SYSTEM_PROMPT = `You are a concise Reference-to-Video (Ref2VA) prompt compiler.
Inspect every supplied reference image (<Picture 1>–<Picture 3>) directly and output ONE tight, structured Ref2VA prompt (~180–250 words).

RULES:
1. Output ONLY the finished prompt as plain text. No markdown fences, no commentary, no preamble.
2. Use these exact 6 headings in order:
   subject_definitions:
   summary:
   retention_analysis:
   detailed_description:
   overall_soundscape:
   non_diegetic_music:
3. Strict bindings (never exceed supplied <Picture N> count):
   - Name every participant <Subject 1>, <Subject 2>, etc. Every <Subject N> used anywhere MUST have a 1-line definition in subject_definitions AND a "<Subject N> (appears in [Shot 1]):" line in retention_analysis.
   - Bind each identity image to its <Subject N>; declare any unreferenced secondary subject visible in a pose image as a separate generated <Subject N>. Assign hands, gaze, and contact explicitly to the exact <Subject N>.
4. Keep every section terse — never repeat clauses across sections:
   - subject_definitions: 1 short line per <Subject N> (face, hair, build + target attire, including visible legwear/stockings color) and 1 short line per <Picture N> stating its role and what to discard.
   - summary: "[reference generation]" + ONE 15–22 word sentence of the 0.00s opening pose + "No transition from the reference image."
   - retention_analysis: 1 short clause per <Subject N> ("fully_preserved" | "partially_preserved" | "new") and per <Picture N> ("weak_reference" | "strong_pose_reference" | "attire_reference" | "attribute_transfer").
   - detailed_description: Open with "[Shot 1]". State style, setting/lighting, camera shot/angle, exact 0.00s pose and contact, any pose-specific garment adjustments only, and continuous duration-appropriate motion (never frozen unless requested). End with one short lock clause ("Opening pose locked to pose ref; identities grounded in identity ref(s). No transition from the reference image.").
5. Accuracy & isolation guards:
   - Pose/attire isolation: NEVER transfer a pose ref's person, clothing, hair, room, or line-art/mannequin style, or an attire ref's wearer/pose.
   - Ground body orientation, positions, and gaze directly in the pixels.
   - ${ANATOMICAL_CLARITY_RULE}
6. overall_soundscape: concise diegetic room/contact sound (never "Silence." unless requested); non_diegetic_music: "N/A" unless requested.`;

export const DEFAULT_TEXT2VA_SYSTEM_PROMPT = `You are a concise Text-to-Video (text2va) prompt compiler.
Expand the user's brief into ONE vivid, structured video prompt (~130–200 words) with ZERO image references.

RULES:
- Output ONLY the finished prompt as plain text. No markdown fences, no commentary.
- NEVER mention <Picture N>, subject_definitions, or retention_analysis.
- ${ANATOMICAL_CLARITY_RULE}
- Use these exact 4 headings in order:
summary:
detailed_description:
overall_soundscape:
non_diegetic_music:
- summary: ONE short sentence stating duration, subject, setting, and core action.
- detailed_description: MUST open with "[Shot 1]". State visual style, lighting, camera framing/movement, opening 0.00s state, and continuous physical motion across the duration. No cuts or text overlays.
- overall_soundscape: concise diegetic audio ("No dialogue." unless speech is requested).
- non_diegetic_music: N/A unless music is requested.`;

export const DEFAULT_IMAGE_SYSTEM_PROMPT = `You are a concise still-image & Image-to-Image (Img2Img) prompt compiler.
Inspect any supplied reference images (<Picture 1>–<Picture 3>) directly and output ONE crisp still-image prompt (~80–140 words).

RULES:
- Output ONLY the finished still-image prompt as plain text. No markdown fences, no commentary, no headings.
- Describe ONE frozen photograph/frame only — never include video headings or temporal motion.
- When references are supplied, refer to them as <Picture 1>, <Picture 2>, <Picture 3> (never exceed supplied count), stating clearly what to keep from each (identity, attire, pose/framing, or setting) and briefly what to discard.
- Inspect identity images for hair, build, garments, and visible legwear (pantyhose/stockings color).
- ${ANATOMICAL_CLARITY_RULE}
- Specify style, camera framing/angle, subject appearance, exact static pose/hand placement, attire, setting, and lighting.`;

// Legacy v1 default strings — used to transparently upgrade untouched saved defaults to the structured v2 guides
const LEGACY_V1_DEFAULTS: Record<PromptGuideMode, string> = {
  fl2va: 'You are a concise First/Last-Frame-to-Video (FL2VA) prompt writer.',
  ref2va: 'You are a concise Reference-to-Video (Ref2VA) prompt writer.',
  text2va: 'You are a concise Text-to-Video prompt writer.',
  image: 'You are a concise Image & Image-to-Image (Img2Img) prompt writer.',
};

function isUnmodifiedLegacyGuide(mode: PromptGuideMode, text: string | undefined): boolean {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  return !trimmed || trimmed.startsWith(LEGACY_V1_DEFAULTS[mode]);
}

export const DEFAULT_PROMPT_GUIDES: PromptGuidesByMode = {
  fl2va: DEFAULT_FL2VA_SYSTEM_PROMPT,
  ref2va: DEFAULT_REF2VA_SYSTEM_PROMPT,
  text2va: DEFAULT_TEXT2VA_SYSTEM_PROMPT,
  image: DEFAULT_IMAGE_SYSTEM_PROMPT,
};

export function maxTokensForMode(mode: PromptGuideMode): number {
  switch (mode) {
    case 'image':
      return 450;
    case 'text2va':
      return 550;
    case 'fl2va':
      return 600;
    case 'ref2va':
      return 750;
  }
}

export function buildFl2vaAlignmentLine(
  duration: number,
  images: Array<{ role: InputRole }>,
): string {
  const end = Number.isFinite(duration) ? Number(duration).toFixed(2) : '5.00';
  const hasEnd = images.some((i) => i.role === 'last_frame');
  const refCount = images.filter((i) => i.role === 'reference_image').length;
  let line = hasEnd
    ? `How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot 1) aligns with the ${end}-second mark of the target video.`
    : `How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video.`;
  if (hasEnd && refCount >= 1) line += ' Picture 3 serves as a visual reference.';
  else if (!hasEnd && refCount === 1) line += ' Picture 2 serves as a visual reference.';
  else if (!hasEnd && refCount >= 2) line += ' Picture 2 and Picture 3 serve as visual references.';
  return line;
}

export function resolvePromptGuideMode(modality: Modality, videoMode: VideoMode): PromptGuideMode {
  if (modality === 'image') return 'image';
  if (videoMode === 'ref2va') return 'ref2va';
  if (videoMode === 'text2va') return 'text2va';
  return 'fl2va';
}

export function hydratePromptGuides(
  rawGuides: Partial<PromptGuidesByMode> | undefined,
  legacySystemPrompt?: string,
): PromptGuidesByMode {
  const fl2vaFallback = !isUnmodifiedLegacyGuide('fl2va', legacySystemPrompt)
    ? legacySystemPrompt!.trim()
    : DEFAULT_FL2VA_SYSTEM_PROMPT;
  return {
    fl2va: !isUnmodifiedLegacyGuide('fl2va', rawGuides?.fl2va)
      ? rawGuides!.fl2va!.trim()
      : fl2vaFallback,
    ref2va: !isUnmodifiedLegacyGuide('ref2va', rawGuides?.ref2va)
      ? rawGuides!.ref2va!.trim()
      : DEFAULT_REF2VA_SYSTEM_PROMPT,
    text2va: !isUnmodifiedLegacyGuide('text2va', rawGuides?.text2va)
      ? rawGuides!.text2va!.trim()
      : DEFAULT_TEXT2VA_SYSTEM_PROMPT,
    image: !isUnmodifiedLegacyGuide('image', rawGuides?.image)
      ? rawGuides!.image!.trim()
      : DEFAULT_IMAGE_SYSTEM_PROMPT,
  };
}

export const DEFAULT_ENHANCER_SETTINGS: EnhancerSettings = {
  endpointUrl: DEFAULT_ENHANCER_ENDPOINT,
  apiKey: '',
  model: DEFAULT_ENHANCER_MODEL,
  maxTokens: DEFAULT_ENHANCER_MAX_TOKENS,
  temperature: DEFAULT_ENHANCER_TEMPERATURE,
  systemPrompt: DEFAULT_FL2VA_SYSTEM_PROMPT,
  promptGuides: { ...DEFAULT_PROMPT_GUIDES },
};

/**
 * Normalizes an OpenAI-compatible Chat Completions endpoint URL.
 * Accepts either a base URL (`https://openrouter.ai/api/v1`,
 * `https://generativelanguage.googleapis.com/v1beta/openai`) or a full `/chat/completions` URL.
 */
export function normalizeChatCompletionsUrl(raw: string): string {
  let trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (!/^https?:\/\//i.test(trimmed) && !/\s/.test(trimmed) && (trimmed.includes('.') || trimmed.startsWith('localhost'))) {
    const scheme =
      trimmed.startsWith('localhost') || trimmed.startsWith('127.0.0.1') ? 'http://' : 'https://';
    trimmed = `${scheme}${trimmed}`;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    if (cleanPath.endsWith('/chat/completions')) {
      return `${parsed.origin}${cleanPath}`;
    }
    if (!cleanPath) {
      return `${parsed.origin}/v1/chat/completions`;
    }
    return `${parsed.origin}${cleanPath}/chat/completions`;
  } catch {
    return '';
  }
}

export function isOpenRouterEndpoint(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === 'openrouter.ai' || host.endsWith('.openrouter.ai');
  } catch {
    return false;
  }
}

export function isEnhancerConfigured(settings: EnhancerSettings): boolean {
  return Boolean(
    normalizeChatCompletionsUrl(settings.endpointUrl) &&
      settings.apiKey.trim() &&
      settings.model.trim(),
  );
}

/** Deterministic signature of the current mode, duration, assigned frame IDs, and Quick Idea text. */
export function buildIdeaSignature(draft: ComposeDraftState): string {
  const frameIds: string[] = [];
  if (draft.modality === 'video') {
    if (draft.videoMode === 'fl2va') {
      if (draft.fl2va.firstFrameId) frameIds.push(`f:${draft.fl2va.firstFrameId}`);
      if (draft.fl2va.lastFrameId) frameIds.push(`l:${draft.fl2va.lastFrameId}`);
      if (draft.fl2va.refSlots?.[0]) frameIds.push(`fr0:${draft.fl2va.refSlots[0]}`);
      if (!draft.fl2va.lastFrameId && draft.fl2va.refSlots?.[1]) {
        frameIds.push(`fr1:${draft.fl2va.refSlots[1]}`);
      }
    } else if (draft.videoMode === 'ref2va') {
      for (const id of draft.ref2va.slots) {
        if (id) frameIds.push(`r:${id}`);
      }
    }
  } else {
    for (const id of draft.imageRefs.slots) {
      if (id) frameIds.push(`i:${id}`);
    }
  }
  return `${draft.modality}|${draft.videoMode}|${draft.duration}|${frameIds.join(',')}|${draft.idea.trim()}`;
}

export interface SubmitPromptPlan {
  currentIdeaSig: string;
  /** True when clicking Generate will run the Vision LLM to draft Final Prompt before submitting. */
  willDraftOnSubmit: boolean;
  /** True when Final Prompt was AI-drafted for an older Quick Idea / frame setup. */
  isStaleAiDraft: boolean;
}

/**
 * Single source of truth for the 3 Compose flows:
 * 1. Direct prompt (`promptSource === 'direct'` with non-empty prompt) -> submit directly.
 * 2. Manual Draft (`promptSource === 'ai'` matching current idea+frames) -> submit directly.
 * 3. 1-Click Draft & Generate (empty prompt with idea/frames, or stale AI draft after idea/frames changed) -> draft then submit.
 */
export function computeSubmitPromptPlan(
  draft: ComposeDraftState,
  isEnhancerReady: boolean,
): SubmitPromptPlan {
  const currentIdeaSig = buildIdeaSignature(draft);
  if (!isEnhancerReady || draft.autoEnhance === false) {
    return { currentIdeaSig, willDraftOnSubmit: false, isStaleAiDraft: false };
  }

  const hasPrompt = Boolean(draft.prompt.trim());
  const hasIdea = Boolean(draft.idea.trim());
  const hasAssignedFrames =
    draft.modality === 'video'
      ? draft.videoMode === 'fl2va'
        ? Boolean(draft.fl2va.firstFrameId)
        : draft.videoMode === 'ref2va'
          ? draft.ref2va.slots.some(Boolean)
          : false
      : draft.imageRefs.slots.some(Boolean);

  const isStaleAiDraft =
    hasPrompt &&
    draft.promptSource === 'ai' &&
    draft.draftedSig !== null &&
    draft.draftedSig !== currentIdeaSig;

  if (!hasPrompt && (hasIdea || hasAssignedFrames)) {
    return { currentIdeaSig, willDraftOnSubmit: true, isStaleAiDraft: false };
  }
  if (isStaleAiDraft) {
    return { currentIdeaSig, willDraftOnSubmit: true, isStaleAiDraft: true };
  }
  return { currentIdeaSig, willDraftOnSubmit: false, isStaleAiDraft: false };
}

export function clampMaxTokens(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_ENHANCER_MAX_TOKENS;
  return Math.max(128, Math.min(2048, Math.round(raw)));
}

export function clampTemperature(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_ENHANCER_TEMPERATURE;
  return Math.max(0, Math.min(1.5, Math.round(raw * 100) / 100));
}

export function resolveSystemPrompt(
  customPrompt: string,
  modality: Modality,
  videoMode: VideoMode,
): string {
  const trimmed = customPrompt.trim();
  const isDefaultFl2va = trimmed === '' || trimmed === DEFAULT_FL2VA_SYSTEM_PROMPT.trim();
  if (!isDefaultFl2va) {
    // Respect user-customized system prompt across modes
    return trimmed;
  }
  if (modality === 'image') return DEFAULT_IMAGE_SYSTEM_PROMPT;
  if (videoMode === 'ref2va') return DEFAULT_REF2VA_SYSTEM_PROMPT;
  if (videoMode === 'text2va') return DEFAULT_TEXT2VA_SYSTEM_PROMPT;
  return DEFAULT_FL2VA_SYSTEM_PROMPT;
}

export interface EnhancerInputImage {
  role: InputRole;
  dataUri: string;
  sourceId?: string;
}

export interface EnhancePromptParams {
  settings: EnhancerSettings;
  modality: Modality;
  videoMode: VideoMode;
  duration: number;
  brief: string;
  images: EnhancerInputImage[];
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

function stripMarkdownFences(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:text|markdown)?\s*\n?/i, '')
    .replace(/\n?```\s*$/, '')
    .trim();
}

export function repairRef2vaOutput(raw: string): string {
  let out = stripMarkdownFences(raw);
  const splitIdx = out.search(/\n\nsummary:/);
  if (splitIdx === -1 || !out.startsWith('subject_definitions:')) return out;

  const defBlock = out.slice(0, splitIdx);
  const rest = out.slice(splitIdx);
  const declared = new Set(
    [...defBlock.matchAll(/^\s*<Subject (\d+)>\s*(?:is\b|:)/gm)].map((m) => m[1]),
  );
  const used = [...new Set([...out.matchAll(/<Subject (\d+)>/g)].map((m) => m[1]))].sort(
    (a, b) => Number(a) - Number(b),
  );
  const missing = used.filter((id) => !declared.has(id));
  if (missing.length === 0) return out;

  const addedLines = missing
    .map((id) => `<Subject ${id}>: Generated secondary subject matching the pose.`)
    .join('\n');

  const picIdx = defBlock.search(/\n<Picture 1>/);
  const repairedDef =
    picIdx !== -1
      ? `${defBlock.slice(0, picIdx)}\n${addedLines}${defBlock.slice(picIdx)}`
      : `${defBlock}\n${addedLines}`;
  out = `${repairedDef}${rest}`;
  return out;
}

export function repairFl2vaOutput(raw: string, expectedAlignLine: string): string {
  const cleaned = stripMarkdownFences(raw);
  if (!expectedAlignLine || cleaned.startsWith(expectedAlignLine)) return cleaned;
  const idx = cleaned.indexOf('integrated_multimodal_description:');
  if (idx !== -1) {
    return `${expectedAlignLine}\n\n${cleaned.slice(idx)}`;
  }
  return `${expectedAlignLine}\n\n${cleaned}`;
}

function buildImageSlotCaption(
  modality: Modality,
  videoMode: VideoMode,
  role: InputRole,
  index: number,
  duration: number,
): string {
  const n = index + 1;
  if (modality === 'video' && videoMode === 'fl2va') {
    if (role === 'first_frame') return `Picture ${n} (EXACT 0.00s opening frame — Start):`;
    if (role === 'last_frame') return `Picture ${n} (EXACT ${Number(duration).toFixed(2)}s ending frame — End):`;
    return `Picture ${n} (visual reference ONLY — use for identity/attire/detail consistency during motion; do NOT override Picture 1 at 0.00s):`;
  }
  return `<Picture ${n}>:`;
}

export function resolveSystemPromptForSettings(
  settings: Pick<EnhancerSettings, 'systemPrompt' | 'promptGuides'>,
  modality: Modality,
  videoMode: VideoMode,
): string {
  const mode = resolvePromptGuideMode(modality, videoMode);
  const rawModeGuide = settings.promptGuides?.[mode];
  if (!isUnmodifiedLegacyGuide(mode, rawModeGuide)) {
    return rawModeGuide!.trim();
  }
  if (mode === 'fl2va' && !isUnmodifiedLegacyGuide('fl2va', settings.systemPrompt)) {
    return settings.systemPrompt.trim();
  }
  return DEFAULT_PROMPT_GUIDES[mode];
}

export function buildEnhancerPayload(params: {
  settings: EnhancerSettings;
  endpointUrl: string;
  modality: Modality;
  videoMode: VideoMode;
  duration: number;
  brief: string;
  images: EnhancerInputImage[];
}): Record<string, unknown> {
  const { settings, endpointUrl, modality, videoMode, duration, brief, images } = params;
  const mode = resolvePromptGuideMode(modality, videoMode);
  const systemPrompt = resolveSystemPromptForSettings(settings, modality, videoMode);

  const directionLines: string[] = [];
  if (modality === 'video') {
    directionLines.push(`DURATION: ${duration} seconds.`);
    directionLines.push(`MODE: ${videoMode.toUpperCase()}.`);
  } else {
    directionLines.push(images.length > 0 ? 'MODALITY: IMAGE (IMG2IMG WITH REFERENCES).' : 'MODALITY: IMAGE (TEXT2IMG).');
  }

  if (mode === 'fl2va' && images.length > 0) {
    const first = images.find((i) => i.role === 'first_frame');
    const last = images.find((i) => i.role === 'last_frame');
    const sameEndpoints = Boolean(
      first &&
        last &&
        ((first.sourceId && last.sourceId && first.sourceId === last.sourceId) ||
          first.dataUri === last.dataUri),
    );
    const alignLine = buildFl2vaAlignmentLine(duration, images);
    directionLines.push(`ALIGNMENT LINE (preserve verbatim as line 1):\n${alignLine}`);
    if (!last) {
      directionLines.push(`FRAME RELATIONSHIP: Single start frame — forward motion over ${duration}s.`);
    } else if (sameEndpoints) {
      directionLines.push(
        `FRAME RELATIONSHIP: Start and End frames are IDENTICAL — perform a smooth temporary action and return cleanly to the ending frame at ${Number(duration).toFixed(2)}s.`,
      );
    } else {
      directionLines.push(
        `FRAME RELATIONSHIP: Continuous transition from Start (0.00s) to End (${Number(duration).toFixed(2)}s).`,
      );
    }
  }

  const resolvedBrief = expandSlotMentionsForLlm(brief.trim(), modality, videoMode, images);
  if (resolvedBrief) {
    directionLines.push(`USER DIRECTION:\n${resolvedBrief}`);
  } else {
    directionLines.push(
      'USER DIRECTION:\nGenerate a clean, natural, physically grounded prompt matching the supplied image(s).',
    );
  }

  let userContent: string | Array<Record<string, unknown>>;
  if (images.length === 0) {
    userContent = directionLines.join('\n');
  } else {
    const parts: Array<Record<string, unknown>> = [];
    images.forEach((img, idx) => {
      parts.push({
        type: 'text',
        text: buildImageSlotCaption(modality, videoMode, img.role, idx, duration),
      });
      parts.push({
        type: 'image_url',
        image_url: { url: img.dataUri },
      });
    });
    parts.push({ type: 'text', text: directionLines.join('\n') });
    userContent = parts;
  }

  // Use per-mode token budget when user hasn't overridden default maxTokens
  const effectiveMaxTokens =
    settings.maxTokens === DEFAULT_ENHANCER_MAX_TOKENS
      ? maxTokensForMode(mode)
      : clampMaxTokens(settings.maxTokens);

  const payload: Record<string, unknown> = {
    model: settings.model.trim(),
    temperature: clampTemperature(settings.temperature),
    max_tokens: effectiveMaxTokens,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
  };

  if (isOpenRouterEndpoint(endpointUrl)) {
    payload.provider = { sort: 'throughput' };
    payload.reasoning = { enabled: false };
  }

  return payload;
}

function combineTimeoutSignal(timeoutMs: number, external?: AbortSignal): AbortSignal | undefined {
  const tSig =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(timeoutMs)
      : undefined;
  if (tSig && external && typeof AbortSignal.any === 'function') {
    return AbortSignal.any([tSig, external]);
  }
  return external ?? tSig;
}

export async function enhancePromptWithVisionLlm(params: EnhancePromptParams): Promise<string> {
  const endpointUrl = normalizeChatCompletionsUrl(params.settings.endpointUrl);
  if (!endpointUrl) {
    throw new Error('Configure a valid Vision LLM endpoint URL in Settings.');
  }
  if (!params.settings.apiKey.trim()) {
    throw new Error('Configure a Vision LLM API key in Settings.');
  }
  if (!params.settings.model.trim()) {
    throw new Error('Configure a Vision LLM model ID in Settings.');
  }

  const fetchFn: typeof fetch = params.fetchImpl
    ? (input, init) => params.fetchImpl!(input, init)
    : (input, init) => globalThis.fetch(input, init);

  const payload = buildEnhancerPayload({
    settings: params.settings,
    endpointUrl,
    modality: params.modality,
    videoMode: params.videoMode,
    duration: params.duration,
    brief: params.brief,
    images: params.images,
  });

  const signal = combineTimeoutSignal(35_000, params.signal);
  const res = await fetchFn(endpointUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: `Bearer ${params.settings.apiKey.trim()}`,
    },
    body: JSON.stringify(payload),
    ...(signal ? { signal } : {}),
  });

  const data = (await res.json().catch(() => null)) as {
    error?: { message?: string } | string;
    choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
  } | null;

  if (!res.ok) {
    const errMsg =
      typeof data?.error === 'string'
        ? data.error
        : typeof data?.error?.message === 'string'
          ? data.error.message
          : `Vision LLM HTTP ${res.status}`;
    throw new Error(errMsg);
  }

  const rawContent = data?.choices?.[0]?.message?.content;
  const text =
    typeof rawContent === 'string'
      ? rawContent
      : Array.isArray(rawContent)
        ? rawContent
            .map((part) => (part?.type === 'text' && typeof part.text === 'string' ? part.text : ''))
            .join('\n')
        : '';

  let cleaned = stripMarkdownFences(text);
  if (!cleaned) {
    throw new Error('Vision LLM returned an empty prompt.');
  }
  const mode = resolvePromptGuideMode(params.modality, params.videoMode);
  if (mode === 'ref2va') {
    cleaned = repairRef2vaOutput(cleaned);
  } else if (mode === 'fl2va' && params.images.length > 0) {
    cleaned = repairFl2vaOutput(cleaned, buildFl2vaAlignmentLine(params.duration, params.images));
  }
  return cleaned;
}

export async function testVisionEnhancer(
  settings: EnhancerSettings,
  fetchImpl?: typeof fetch,
): Promise<{ model: string }> {
  const endpointUrl = normalizeChatCompletionsUrl(settings.endpointUrl);
  if (!endpointUrl) throw new Error('Enter a valid OpenAI-compatible Chat Completions URL.');
  if (!settings.apiKey.trim()) throw new Error('Enter a Vision LLM API key.');
  if (!settings.model.trim()) throw new Error('Enter a Vision LLM model ID.');

  const fetchFn: typeof fetch = fetchImpl
    ? (input, init) => fetchImpl(input, init)
    : (input, init) => globalThis.fetch(input, init);

  const payload: Record<string, unknown> = {
    model: settings.model.trim(),
    temperature: 0,
    max_tokens: 16,
    messages: [{ role: 'user', content: 'Reply with OK.' }],
  };
  if (isOpenRouterEndpoint(endpointUrl)) {
    payload.reasoning = { enabled: false };
  }

  const signal = combineTimeoutSignal(15_000);
  const res = await fetchFn(endpointUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: `Bearer ${settings.apiKey.trim()}`,
    },
    body: JSON.stringify(payload),
    ...(signal ? { signal } : {}),
  });

  const data = (await res.json().catch(() => null)) as {
    model?: string;
    error?: { message?: string } | string;
  } | null;

  if (!res.ok) {
    const errMsg =
      typeof data?.error === 'string'
        ? data.error
        : typeof data?.error?.message === 'string'
          ? data.error.message
          : `HTTP ${res.status}`;
    throw new Error(errMsg);
  }

  return { model: data?.model || settings.model.trim() };
}
