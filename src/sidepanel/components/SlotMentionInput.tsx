import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  filterSlotMentionOptions,
  normalizeSlotMentionKey,
  parseSlotMentionSegments,
  serializeSlotMentionSegments,
  type ActiveSlotOption,
  type PromptSegment,
  type SlotMentionKey,
} from '../../lib/slot-mentions';

interface SlotMentionInputProps {
  value: string;
  onChange: (next: string) => void;
  slots: ActiveSlotOption[];
  placeholder?: string;
  className?: string;
  wrapperClassName?: string;
  minHeightPx?: number;
  maxHeightPx?: number;
  height?: number | string;
  minHeight?: number | string;
  maxHeight?: number | string;
}

interface ActiveMentionQuery {
  query: string;
  range: Range;
}

function readSegmentsFromEditor(editor: HTMLElement): PromptSegment[] {
  const out: PromptSegment[] = [];
  const pushText = (chunk: string) => {
    if (!chunk) return;
    const last = out[out.length - 1];
    if (last && last.type === 'text') last.text += chunk;
    else out.push({ type: 'text', text: chunk });
  };

  const walk = (parent: Node) => {
    const children = Array.from(parent.childNodes);
    children.forEach((node, idx) => {
      if (node.nodeType === Node.TEXT_NODE) {
        pushText((node.textContent ?? '').replace(/\u00a0/g, ' '));
        return;
      }
      if (!(node instanceof HTMLElement)) return;
      const rawKey = node.dataset.slotMention;
      if (rawKey) {
        const key = normalizeSlotMentionKey(rawKey);
        if (key) out.push({ type: 'mention', key });
        return;
      }
      if (node.tagName === 'BR') {
        if (idx < children.length - 1) pushText('\n');
        return;
      }
      const isBlock = node.tagName === 'DIV' || node.tagName === 'P';
      if (
        isBlock &&
        idx > 0 &&
        children[idx - 1].nodeName !== 'DIV' &&
        children[idx - 1].nodeName !== 'P'
      ) {
        pushText('\n');
      }
      walk(node);
      if (isBlock && idx < children.length - 1) {
        pushText('\n');
      }
    });
  };

  walk(editor);
  return out;
}

function createChipElement(key: SlotMentionKey, opt: ActiveSlotOption | undefined): HTMLSpanElement {
  const chip = document.createElement('span');
  chip.contentEditable = 'false';
  chip.dataset.slotMention = key;
  chip.className = [
    'inline-flex items-center gap-1 align-middle mx-0.5 my-[1px] rounded-md px-1.5 py-[1px] text-[11.5px] font-semibold leading-tight select-none transition',
    opt?.assigned
      ? 'bg-[#f1eefc] text-[#4c2fe0] ring-1 ring-[#6d4aff]/30'
      : 'bg-[#f0efed] text-[#7c7277] ring-1 ring-dashed ring-[#c9c3c0]',
  ].join(' ');

  if (opt?.imageUrl) {
    const img = document.createElement('img');
    img.src = opt.imageUrl;
    img.alt = '';
    img.draggable = false;
    img.className = 'h-3.5 w-3.5 shrink-0 rounded-[3px] object-cover';
    chip.appendChild(img);
  } else {
    const dot = document.createElement('span');
    dot.className = 'h-2 w-2 shrink-0 rounded-full';
    dot.style.backgroundColor = opt?.colorHex ?? '#8c8488';
    chip.appendChild(dot);
  }

  const label = document.createElement('span');
  label.textContent = `@${opt?.label ?? key}`;
  chip.appendChild(label);
  return chip;
}

function detectMentionAtCaret(editor: HTMLElement): ActiveMentionQuery | null {
  const sel = editor.ownerDocument.getSelection();
  if (!sel || !sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0).cloneRange();
  const node = range.startContainer;
  if (node.nodeType !== Node.TEXT_NODE || !editor.contains(node)) return null;
  const before = (node.textContent ?? '').slice(0, range.startOffset);
  const match = before.match(/(?:^|[\s([{"'])@([a-z0-9 ]{0,8})$/i);
  if (!match) return null;
  const atOffset = before.lastIndexOf('@');
  if (atOffset < 0) return null;
  range.setStart(node, atOffset);
  return { query: match[1], range };
}

export function SlotMentionInput({
  value,
  onChange,
  slots,
  placeholder = '',
  className = '',
  wrapperClassName = '',
  minHeightPx = 44,
  maxHeightPx = 120,
  height,
  minHeight,
  maxHeight,
}: SlotMentionInputProps) {
  const editorRef = useRef<HTMLDivElement | null>(null);
  const lastEmittedRef = useRef<string>(value);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const slotMap = useMemo(() => {
    const map = new Map<SlotMentionKey, ActiveSlotOption>();
    for (const s of slots) map.set(s.key, s);
    return map;
  }, [slots]);

  const filteredOptions = useMemo(
    () => (mentionQuery === null ? [] : filterSlotMentionOptions(slots, mentionQuery)),
    [slots, mentionQuery],
  );

  // Sync external value changes (or slot thumbnail updates) into contentEditable DOM
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;

    const currentSerialized = serializeSlotMentionSegments(readSegmentsFromEditor(editor));
    if (currentSerialized === value) {
      // Just refresh thumbnails/assigned styles on existing chips without moving caret
      for (const chip of editor.querySelectorAll<HTMLElement>('[data-slot-mention]')) {
        const key = normalizeSlotMentionKey(chip.dataset.slotMention ?? '');
        if (!key) continue;
        const opt = slotMap.get(key);
        const replacement = createChipElement(key, opt);
        if (chip.innerHTML !== replacement.innerHTML || chip.className !== replacement.className) {
          chip.className = replacement.className;
          chip.innerHTML = replacement.innerHTML;
        }
      }
      return;
    }

    const segments = parseSlotMentionSegments(value);
    const nodes: Node[] = segments.map((seg) =>
      seg.type === 'text'
        ? document.createTextNode(seg.text)
        : createChipElement(seg.key, slotMap.get(seg.key)),
    );
    editor.replaceChildren(...nodes);
    lastEmittedRef.current = value;
  }, [value, slotMap]);

  useEffect(() => {
    setActiveIndex(0);
  }, [mentionQuery, filteredOptions.length]);

  const syncValueFromDom = () => {
    const editor = editorRef.current;
    if (!editor) return;
    const next = serializeSlotMentionSegments(readSegmentsFromEditor(editor));
    lastEmittedRef.current = next;
    onChange(next);
  };

  const refreshMentionState = () => {
    const editor = editorRef.current;
    if (!editor || slots.length === 0) {
      setMentionQuery(null);
      return;
    }
    const found = detectMentionAtCaret(editor);
    setMentionQuery(found ? found.query : null);
  };

  const insertSlotChip = (opt: ActiveSlotOption) => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    const found = detectMentionAtCaret(editor);
    const sel = editor.ownerDocument.getSelection();
    const chip = createChipElement(opt.key, opt);
    const trailingSpace = document.createTextNode(' ');

    if (found && sel) {
      const { range } = found;
      range.deleteContents();
      range.insertNode(trailingSpace);
      range.insertNode(chip);
      range.setStartAfter(trailingSpace);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    } else if (sel && sel.rangeCount > 0 && editor.contains(sel.anchorNode)) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      range.insertNode(trailingSpace);
      range.insertNode(chip);
      range.setStartAfter(trailingSpace);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    } else {
      editor.append(chip, trailingSpace);
    }

    setMentionQuery(null);
    syncValueFromDom();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (mentionQuery !== null && filteredOptions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((i) => (i + 1) % filteredOptions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((i) => (i - 1 + filteredOptions.length) % filteredOptions.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const picked = filteredOptions[activeIndex] ?? filteredOptions[0];
        if (picked) insertSlotChip(picked);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMentionQuery(null);
        return;
      }
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    // Strip rich HTML formatting so pastes stay clean plain text (and convert any @tokens on sync)
    const plain = e.clipboardData.getData('text/plain');
    if (plain) {
      e.preventDefault();
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;
      const range = sel.getRangeAt(0);
      range.deleteContents();
      const textNode = document.createTextNode(plain);
      range.insertNode(textNode);
      range.setStartAfter(textNode);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
      syncValueFromDom();
      refreshMentionState();
    }
  };

  const isEmpty = !value;

  const editorStyle: React.CSSProperties = {
    height: typeof height === 'number' ? `${height}px` : height,
    minHeight:
      minHeight !== undefined
        ? typeof minHeight === 'number'
          ? `${minHeight}px`
          : minHeight
        : `${minHeightPx}px`,
    maxHeight:
      maxHeight !== undefined
        ? typeof maxHeight === 'number'
          ? `${maxHeight}px`
          : maxHeight
        : `${maxHeightPx}px`,
  };

  return (
    <div className={`relative w-full ${wrapperClassName}`}>
      {/* Floating @ Slot Mention Picker */}
      {mentionQuery !== null && filteredOptions.length > 0 && (
        <div className="absolute right-0 bottom-[calc(100%+8px)] left-0 z-40 overflow-hidden rounded-2xl border border-[#e6e2dd] bg-white p-1.5 shadow-[0_12px_32px_rgba(20,16,24,0.18)]">
          <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#8c8488]">
            Reference slot image
          </div>
          <div className="flex flex-col gap-0.5">
            {filteredOptions.map((opt, idx) => {
              const active = idx === activeIndex;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    insertSlotChip(opt);
                  }}
                  onMouseEnter={() => setActiveIndex(idx)}
                  className={`flex w-full items-center justify-between gap-2 rounded-xl px-2 py-1.5 text-left transition ${
                    active ? 'bg-[#f4f1ff] text-[#222120]' : 'text-[#3a3336] hover:bg-[#f7f5f2]'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {opt.imageUrl ? (
                      <img
                        src={opt.imageUrl}
                        alt={opt.label}
                        className="h-6 w-6 shrink-0 rounded-md object-cover ring-1 ring-black/10"
                      />
                    ) : (
                      <span
                        className="grid h-6 w-6 shrink-0 place-items-center rounded-md border border-dashed border-[#d4cdca] bg-[#faf9f7]"
                      >
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: opt.colorHex }}
                        />
                      </span>
                    )}
                    <span className="text-xs font-semibold">@{opt.label}</span>
                  </div>
                  <span
                    className={`text-[10.5px] font-medium ${
                      opt.assigned ? 'text-[#6d4aff]' : 'text-[#9c9598]'
                    }`}
                  >
                    {opt.assigned ? 'Loaded' : 'Empty'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Placeholder overlay */}
      {isEmpty && placeholder && (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 select-none overflow-hidden text-ellipsis whitespace-pre-wrap text-sm leading-snug text-[#968f92] ${className}`}
          style={{ borderColor: 'transparent', backgroundColor: 'transparent' }}
        >
          {placeholder}
        </div>
      )}

      {/* ContentEditable Input */}
      <div
        ref={editorRef}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label={placeholder || 'Prompt input'}
        onInput={() => {
          syncValueFromDom();
          refreshMentionState();
        }}
        onKeyUp={refreshMentionState}
        onClick={refreshMentionState}
        onBlur={() => {
          window.setTimeout(() => setMentionQuery(null), 120);
        }}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        style={editorStyle}
        className={`w-full overflow-y-auto whitespace-pre-wrap break-words text-sm leading-snug text-[#222120] focus:outline-none ${className}`}
      />
    </div>
  );
}
