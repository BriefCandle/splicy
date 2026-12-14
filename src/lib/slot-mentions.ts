import type { InputRole, Modality, VideoMode } from './types';

export type SlotMentionKey = '1st' | 'Last' | 'R1' | 'R2' | 'Ref1' | 'Ref2' | 'Ref3';

export interface ActiveSlotOption {
  key: SlotMentionKey;
  label: string;
  role: InputRole;
  colorHex: string;
  imageUrl?: string;
  assigned: boolean;
}

export type PromptSegment =
  | { type: 'text'; text: string }
  | { type: 'mention'; key: SlotMentionKey };

const MENTION_TOKEN_RE = /@(1st|Last|Ref[1-3]|R[12])\b/gi;

const CANONICAL_KEY_BY_LOWER: Record<string, SlotMentionKey> = {
  '1st': '1st',
  last: 'Last',
  r1: 'R1',
  r2: 'R2',
  ref1: 'Ref1',
  ref2: 'Ref2',
  ref3: 'Ref3',
};

export function normalizeSlotMentionKey(raw: string): SlotMentionKey | null {
  return CANONICAL_KEY_BY_LOWER[raw.trim().toLowerCase()] ?? null;
}

/**
 * Splits a raw prompt string containing `@1st`, `@Last`, `@R1`, `@R2`, `@Ref1`..`@Ref3`
 * into ordered text and inline mention-chip segments.
 */
export function parseSlotMentionSegments(raw: string): PromptSegment[] {
  const text = String(raw ?? '');
  if (!text) return [];
  const out: PromptSegment[] = [];
  let cursor = 0;

  for (const match of text.matchAll(MENTION_TOKEN_RE)) {
    const idx = match.index ?? 0;
    const prevChar = idx > 0 ? text[idx - 1] : '';
    // Avoid matching email addresses like user@1st.com
    if (prevChar && /[A-Za-z0-9_]/.test(prevChar)) continue;
    const key = normalizeSlotMentionKey(match[1]);
    if (!key) continue;
    if (idx > cursor) {
      out.push({ type: 'text', text: text.slice(cursor, idx) });
    }
    out.push({ type: 'mention', key });
    cursor = idx + match[0].length;
  }

  if (cursor < text.length) {
    out.push({ type: 'text', text: text.slice(cursor) });
  }
  return out;
}

/**
 * Serializes segments back to canonical plain text with `@<Key>` tokens.
 */
export function serializeSlotMentionSegments(segments: PromptSegment[]): string {
  return segments
    .map((seg) => (seg.type === 'text' ? seg.text : `@${seg.key}`))
    .join('');
}

/**
 * Filters active slot options against the text typed right after `@` (e.g. `@`, `@1`, `@r`, `@la`).
 */
export function filterSlotMentionOptions(
  options: ActiveSlotOption[],
  query: string,
): ActiveSlotOption[] {
  const q = query.trim().toLowerCase();
  const assignedFirst = [...options].sort((a, b) => Number(b.assigned) - Number(a.assigned));
  if (!q) return assignedFirst;
  return assignedFirst.filter(
    (opt) =>
      opt.key.toLowerCase().includes(q) ||
      opt.label.toLowerCase().includes(q) ||
      (opt.key === '1st' && ('start'.startsWith(q) || 'first'.startsWith(q))) ||
      (opt.key === 'Last' && 'end'.startsWith(q)),
  );
}

/**
 * Translates `@1st`, `@Last`, `@R1`, `@R2`, `@Ref1`..`@Ref3`, and `@1`..`@3` tokens
 * into canonical `Picture N` (FL2VA) or `<Picture N>` (Ref2VA & Image) markers
 * matching the image captions sent to the Vision LLM and downstream APIs.
 */
export function expandSlotMentionsForLlm(
  rawBrief: string,
  modality: Modality,
  videoMode: VideoMode,
  images: Array<{ role: InputRole }>,
  options?: { includeRoleHint?: boolean },
): string {
  const text = String(rawBrief ?? '');
  if (!text.includes('@')) return text;

  const includeHint = options?.includeRoleHint !== false;
  const labelByKey = new Map<SlotMentionKey, string>();
  let refIdx = 0;

  if (modality === 'video' && videoMode === 'fl2va') {
    images.forEach((img, idx) => {
      const n = idx + 1;
      if (img.role === 'first_frame') {
        labelByKey.set('1st', includeHint ? `Picture ${n} (Start)` : `Picture ${n}`);
      } else if (img.role === 'last_frame') {
        labelByKey.set('Last', includeHint ? `Picture ${n} (End)` : `Picture ${n}`);
      } else {
        refIdx += 1;
        const key: SlotMentionKey = refIdx === 1 ? 'R1' : 'R2';
        labelByKey.set(key, `Picture ${n}`);
      }
    });
    const out = text
      .replace(/(^|[^\w@])@([1-3])\b/g, '$1Picture $2')
      .replace(MENTION_TOKEN_RE, (full, rawKey: string, offset: number) => {
        const prevChar = offset > 0 ? text[offset - 1] : '';
        if (prevChar && /[A-Za-z0-9_]/.test(prevChar)) return full;
        const key = normalizeSlotMentionKey(rawKey);
        if (!key) return full;
        return labelByKey.get(key) ?? full;
      });
    return out;
  }

  images.forEach((_, idx) => {
    const n = idx + 1;
    const key = (`Ref${n}`) as SlotMentionKey;
    labelByKey.set(key, `<Picture ${n}>`);
    if (n <= 2) {
      labelByKey.set((`R${n}`) as SlotMentionKey, `<Picture ${n}>`);
    }
  });

  return text
    .replace(/(^|[^\w@])@([1-3])\b/g, '$1<Picture $2>')
    .replace(MENTION_TOKEN_RE, (full, rawKey: string, offset: number) => {
      const prevChar = offset > 0 ? text[offset - 1] : '';
      if (prevChar && /[A-Za-z0-9_]/.test(prevChar)) return full;
      const key = normalizeSlotMentionKey(rawKey);
      if (!key) return full;
      return labelByKey.get(key) ?? full;
    });
}
