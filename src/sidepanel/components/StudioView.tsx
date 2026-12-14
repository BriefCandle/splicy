import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ChevronUp,
  ClipboardPaste,
  Eye,
  EyeOff,
  Image as ImageIcon,
  ImagePlus,
  KeyRound,
  Loader2,
  Maximize2,
  Minimize2,
  Minus,
  Pin,
  RotateCw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import {
  parseMultiSetupToken,
  resolveEffectiveVideoMode,
  type ParsedMultiSetupToken,
} from '../../lib/api';
import {
  estimatePromptTokens,
  MAX_PROMPT_TOKENS,
  WARN_PROMPT_TOKENS,
} from '../../lib/enhancer';
import {
  allowSafeDropEffect,
  readDropPayloadSync,
  type DroppedMediaPayload,
} from '../../lib/image-prep';
import type { ActiveSlotOption } from '../../lib/slot-mentions';
import { SlotMentionInput } from './SlotMentionInput';
import {
  CANVAS_BY_ASPECT,
  VIDEO_DURATIONS,
  type AspectPreset,
  type ComposeDraftState,
  type MediaTrayItem,
  type ProviderQuote,
  type VideoMode,
} from '../../lib/types';

export type ActiveSlotFocus =
  | { kind: 'fl_first' }
  | { kind: 'fl_last' }
  | { kind: 'fl_ref'; index: 0 | 1 }
  | { kind: 'ref'; index: 0 | 1 | 2 };

interface SlotColorTheme {
  hex: string;
  badgeBg: string;
  ringClass: string;
  softBg: string;
  textClass: string;
}

const SLOT_COLORS: Record<'violet' | 'emerald' | 'amber' | 'rose', SlotColorTheme> = {
  violet: {
    hex: '#6d4aff',
    badgeBg: 'bg-[#6d4aff] text-white',
    ringClass: 'ring-[3px] ring-[#6d4aff] ring-offset-1 ring-offset-white',
    softBg: 'bg-[#6d4aff]/10 border-[#6d4aff] text-[#6d4aff]',
    textClass: 'text-[#6d4aff]',
  },
  emerald: {
    hex: '#10b981',
    badgeBg: 'bg-[#10b981] text-white',
    ringClass: 'ring-[3px] ring-[#10b981] ring-offset-1 ring-offset-white',
    softBg: 'bg-[#10b981]/10 border-[#10b981] text-[#059669]',
    textClass: 'text-[#059669]',
  },
  amber: {
    hex: '#f59e0b',
    badgeBg: 'bg-[#f59e0b] text-white',
    ringClass: 'ring-[3px] ring-[#f59e0b] ring-offset-1 ring-offset-white',
    softBg: 'bg-[#f59e0b]/10 border-[#f59e0b] text-[#d97706]',
    textClass: 'text-[#d97706]',
  },
  rose: {
    hex: '#f43f5e',
    badgeBg: 'bg-[#f43f5e] text-white',
    ringClass: 'ring-[3px] ring-[#f43f5e] ring-offset-1 ring-offset-white',
    softBg: 'bg-[#f43f5e]/10 border-[#f43f5e] text-[#e11d48]',
    textClass: 'text-[#e11d48]',
  },
};

interface AssignedSlotBadge {
  label: string;
  color: SlotColorTheme;
}

interface StudioViewProps {
  items: MediaTrayItem[];
  recentlyAddedIds?: Set<string>;
  draft: ComposeDraftState;
  isConfigured: boolean;
  anyGenerationConfigured: boolean;
  isEnhancerReady: boolean;
  enhancerModel?: string;
  submitting: boolean;
  submittingStage: 'idle' | 'enhancing' | 'submitting';
  enhancing: boolean;
  quote: ProviderQuote | null;
  errorMessage: string | null;
  onUpdateDraft: (updater: (prev: ComposeDraftState) => ComposeDraftState) => void;
  onUploadFiles: (files: FileList | File[]) => Promise<void>;
  onDropMedia: (payload: DroppedMediaPayload) => Promise<void>;
  onPasteFromClipboard: () => Promise<void>;
  pasting?: boolean;
  onTogglePinItem: (id: string, nextPinned: boolean) => Promise<void>;
  onDeleteItem: (id: string) => Promise<void>;
  onOpenLightbox: (item: MediaTrayItem) => void;
  onEnhancePrompt: () => Promise<void>;
  onSubmit: () => Promise<void>;
  onQuickConnect: (input: {
    url: string;
    key: string;
    bundle?: ParsedMultiSetupToken | null;
  }) => Promise<{ ok: boolean; message: string; llmDetected?: boolean }>;
  onOpenSettings: (target?: 'vid' | 'pic' | 'llm' | 'prompts') => void;
}

export function StudioView({
  items,
  recentlyAddedIds,
  draft,
  isConfigured,
  anyGenerationConfigured,
  isEnhancerReady,
  enhancerModel,
  submitting,
  submittingStage,
  enhancing,
  quote,
  errorMessage,
  onUpdateDraft,
  onUploadFiles,
  onDropMedia,
  onPasteFromClipboard,
  pasting = false,
  onTogglePinItem,
  onDeleteItem,
  onOpenLightbox,
  onEnhancePrompt,
  onSubmit,
  onQuickConnect,
  onOpenSettings,
}: StudioViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const wallScrollRef = useRef<HTMLDivElement | null>(null);
  const floatingDockRef = useRef<HTMLDivElement | null>(null);
  const aiMenuRef = useRef<HTMLDivElement | null>(null);
  const paramsMenuRef = useRef<HTMLDivElement | null>(null);
  const tileRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const highlightTimerRef = useRef<number | null>(null);

  const [onboardingSkipped, setOnboardingSkipped] = useState(false);
  const [onboardUrl, setOnboardUrl] = useState('');
  const [onboardKey, setOnboardKey] = useState('');
  const [onboardShowKey, setOnboardShowKey] = useState(false);
  const [onboardBundle, setOnboardBundle] = useState<ParsedMultiSetupToken | null>(null);
  const [onboardConnecting, setOnboardConnecting] = useState(false);
  const [onboardError, setOnboardError] = useState<string | null>(null);
  const [onboardTokenNote, setOnboardTokenNote] = useState<string | null>(null);
  const [showOnboardTokenBox, setShowOnboardTokenBox] = useState(false);
  const [onboardTokenInput, setOnboardTokenInput] = useState('');

  const [filterMode, setFilterMode] = useState<'all' | 'pinned'>('all');
  const [draggingOver, setDraggingOver] = useState(false);
  const [promptSize, setPromptSize] = useState<'minimized' | 'normal' | 'expanded'>('normal');
  const [promptAnimating, setPromptAnimating] = useState(false);
  const promptAnimTimerRef = useRef<number | null>(null);
  const [directViewTab, setDirectViewTab] = useState<'enhanced' | 'original'>('enhanced');

  const changePromptSize = (next: 'minimized' | 'normal' | 'expanded') => {
    setPromptSize((prev) => {
      if (prev === next) return prev;
      setPromptAnimating(true);
      if (promptAnimTimerRef.current !== null) {
        window.clearTimeout(promptAnimTimerRef.current);
      }
      promptAnimTimerRef.current = window.setTimeout(() => {
        setPromptAnimating(false);
        promptAnimTimerRef.current = null;
      }, 250);
      return next;
    });
  };
  const [aiMenuOpen, setAiMenuOpen] = useState(false);
  const [paramsMenuOpen, setParamsMenuOpen] = useState(false);
  const [focusedSlot, setFocusedSlot] = useState<ActiveSlotFocus | null>(null);
  const [highlightedItemId, setHighlightedItemId] = useState<string | null>(null);
  const [dockHeight, setDockHeight] = useState(280);

  // Measure the floating Slot + Command dock so the last grid row always scrolls cleanly above it
  useEffect(() => {
    const el = floatingDockRef.current;
    if (!el) return;
    const measure = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      if (h > 0) setDockHeight(h);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Scroll smoothly to top when a new image arrives so the pop-in animation is visible
  useEffect(() => {
    if (!recentlyAddedIds || recentlyAddedIds.size === 0) return;
    if (wallScrollRef.current && wallScrollRef.current.scrollTop > 12) {
      wallScrollRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [recentlyAddedIds]);

  // Close popovers on outside click
  useEffect(() => {
    if (!aiMenuOpen && !paramsMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (aiMenuOpen && aiMenuRef.current && !aiMenuRef.current.contains(e.target as Node)) {
        setAiMenuOpen(false);
      }
      if (
        paramsMenuOpen &&
        paramsMenuRef.current &&
        !paramsMenuRef.current.contains(e.target as Node)
      ) {
        setParamsMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [aiMenuOpen, paramsMenuOpen]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
      if (promptAnimTimerRef.current !== null) {
        window.clearTimeout(promptAnimTimerRef.current);
      }
    };
  }, []);

  const previewUrls = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of items) {
      map.set(item.id, URL.createObjectURL(item.blob));
    }
    return map;
  }, [items]);

  useEffect(() => {
    return () => {
      for (const u of previewUrls.values()) URL.revokeObjectURL(u);
    };
  }, [previewUrls]);

  const isVideo = draft.modality === 'video';
  const isRef2va = isVideo && draft.videoMode === 'ref2va';
  const isFl2va = isVideo && !isRef2va;
  const effectiveVideoMode = useMemo(() => resolveEffectiveVideoMode(draft), [draft]);
  const isText2va = isVideo && effectiveVideoMode === 'text2va';
  const activeRefSlots = isVideo ? draft.ref2va.slots : draft.imageRefs.slots;
  const hasFlLast = Boolean(draft.fl2va.lastFrameId);
  const flRef1 = draft.fl2va.refSlots?.[0] ?? null;
  // Strict max 3 total images in FL2VA: R2 only exists when Last Frame is NOT set
  const flRef2 = hasFlLast ? null : (draft.fl2va.refSlots?.[1] ?? null);
  const hasAnyFlSlot = Boolean(draft.fl2va.firstFrameId || hasFlLast || flRef1 || flRef2);

  const pinnedCount = useMemo(() => items.filter((i) => i.pinned).length, [items]);
  const visibleItems = useMemo(
    () => (filterMode === 'pinned' ? items.filter((i) => i.pinned) : items),
    [items, filterMode],
  );

  // Scroll to and highlight the corresponding reference image in the Image Wall
  const spotlightImageInWall = (itemId: string) => {
    const targetItem = items.find((i) => i.id === itemId);
    if (!targetItem) return;

    if (filterMode === 'pinned' && !targetItem.pinned) {
      setFilterMode('all');
    }

    setHighlightedItemId(itemId);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedItemId((curr) => (curr === itemId ? null : curr));
    }, 1600);

    // Wait a tick in case filterMode switched from 'pinned' -> 'all'
    window.requestAnimationFrame(() => {
      const el = tileRefs.current.get(itemId);
      el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  };

  // Slot mutators enforcing strict <= 3 total images for FL2VA
  const assignFlFrame = (slot: 'first' | 'last', itemId: string | null) => {
    onUpdateDraft((prev) => {
      const prevRefs: [string | null, string | null] = [
        prev.fl2va.refSlots?.[0] ?? null,
        prev.fl2va.refSlots?.[1] ?? null,
      ];
      if (slot === 'last' && itemId) {
        // Setting Last Frame caps refs to R1 only (1st + Last + R1 = 3 total max)
        prevRefs[1] = null;
      }
      return {
        ...prev,
        fl2va: {
          firstFrameId: slot === 'first' ? itemId : prev.fl2va.firstFrameId,
          lastFrameId: slot === 'last' ? itemId : prev.fl2va.lastFrameId,
          refSlots: prevRefs,
        },
      };
    });
  };

  const assignFlRef = (idx: 0 | 1, itemId: string | null) => {
    onUpdateDraft((prev) => {
      const nextRefs: [string | null, string | null] = [
        prev.fl2va.refSlots?.[0] ?? null,
        prev.fl2va.refSlots?.[1] ?? null,
      ];
      if (itemId) {
        if (nextRefs[0] === itemId) nextRefs[0] = null;
        if (nextRefs[1] === itemId) nextRefs[1] = null;
      }
      nextRefs[idx] = itemId;
      // Setting R2 clears Last Frame so total inputs never exceed 3 (1st + R1 + R2)
      const nextLast = idx === 1 && itemId ? null : prev.fl2va.lastFrameId;
      return {
        ...prev,
        fl2va: {
          firstFrameId: prev.fl2va.firstFrameId,
          lastFrameId: nextLast,
          refSlots: nextRefs,
        },
      };
    });
  };

  const swapFlFrames = () => {
    onUpdateDraft((prev) => {
      const nextLast = prev.fl2va.firstFrameId;
      const nextRefs: [string | null, string | null] = [
        prev.fl2va.refSlots?.[0] ?? null,
        nextLast ? null : (prev.fl2va.refSlots?.[1] ?? null),
      ];
      return {
        ...prev,
        fl2va: {
          firstFrameId: prev.fl2va.lastFrameId,
          lastFrameId: nextLast,
          refSlots: nextRefs,
        },
      };
    });
  };

  const assignRefSlot = (slotIndex: 0 | 1 | 2, itemId: string | null) => {
    onUpdateDraft((prev) => {
      const key = prev.modality === 'image' ? 'imageRefs' : 'ref2va';
      const next: [string | null, string | null, string | null] = [...prev[key].slots];
      if (itemId) {
        for (let i = 0; i < 3; i++) {
          if (next[i] === itemId) next[i] = null;
        }
      }
      next[slotIndex] = itemId;
      return { ...prev, [key]: { slots: next } };
    });
  };

  const handleTapWallImage = (itemId: string) => {
    if (isText2va) {
      onUpdateDraft((prev) => ({
        ...prev,
        videoMode: 'fl2va',
        fl2va: {
          firstFrameId: itemId,
          lastFrameId: prev.fl2va.lastFrameId,
          refSlots: prev.fl2va.refSlots ?? [null, null],
        },
      }));
      return;
    }

    if (isFl2va) {
      if (focusedSlot?.kind === 'fl_first') {
        assignFlFrame('first', draft.fl2va.firstFrameId === itemId ? null : itemId);
        setFocusedSlot(null);
        return;
      }
      if (focusedSlot?.kind === 'fl_last') {
        assignFlFrame('last', draft.fl2va.lastFrameId === itemId ? null : itemId);
        setFocusedSlot(null);
        return;
      }
      if (focusedSlot?.kind === 'fl_ref') {
        const currVal = focusedSlot.index === 0 ? flRef1 : flRef2;
        assignFlRef(focusedSlot.index, currVal === itemId ? null : itemId);
        setFocusedSlot(null);
        return;
      }

      // Toggle off if already assigned
      if (draft.fl2va.firstFrameId === itemId) {
        assignFlFrame('first', null);
        return;
      }
      if (draft.fl2va.lastFrameId === itemId) {
        assignFlFrame('last', null);
        return;
      }
      if (flRef1 === itemId) {
        assignFlRef(0, null);
        return;
      }
      if (flRef2 === itemId) {
        assignFlRef(1, null);
        return;
      }

      // Assign to next open slot (max 3 total): 1st -> Last (if no R2) -> R1 -> R2 (only if no Last)
      if (!draft.fl2va.firstFrameId) {
        assignFlFrame('first', itemId);
      } else if (!draft.fl2va.lastFrameId && !flRef2) {
        assignFlFrame('last', itemId);
      } else if (!flRef1) {
        assignFlRef(0, itemId);
      } else if (!draft.fl2va.lastFrameId && !flRef2) {
        assignFlRef(1, itemId);
      } else {
        assignFlRef(0, itemId);
      }
      return;
    }

    // Ref2VA or Image mode (3 ref slots)
    if (focusedSlot?.kind === 'ref') {
      assignRefSlot(
        focusedSlot.index,
        activeRefSlots[focusedSlot.index] === itemId ? null : itemId,
      );
      setFocusedSlot(null);
      return;
    }
    const existingIdx = activeRefSlots.findIndex((id) => id === itemId);
    if (existingIdx >= 0) {
      assignRefSlot(existingIdx as 0 | 1 | 2, null);
      return;
    }
    const emptyIdx = activeRefSlots.findIndex((id) => !id);
    assignRefSlot((emptyIdx >= 0 ? emptyIdx : 2) as 0 | 1 | 2, itemId);
  };

  // Distinct color badges per assigned slot
  const getAssignedBadges = (id: string): AssignedSlotBadge[] => {
    const badges: AssignedSlotBadge[] = [];
    if (isFl2va) {
      if (draft.fl2va.firstFrameId === id) {
        badges.push({ label: '1st', color: SLOT_COLORS.violet });
      }
      if (draft.fl2va.lastFrameId === id) {
        badges.push({ label: 'Last', color: SLOT_COLORS.emerald });
      }
      if (flRef1 === id) {
        badges.push({ label: 'R1', color: SLOT_COLORS.amber });
      }
      if (flRef2 === id) {
        badges.push({ label: 'R2', color: SLOT_COLORS.rose });
      }
    } else {
      const refThemes = [SLOT_COLORS.violet, SLOT_COLORS.emerald, SLOT_COLORS.amber] as const;
      activeRefSlots.forEach((slotId, idx) => {
        if (slotId === id) {
          badges.push({ label: `R${idx + 1}`, color: refThemes[idx] });
        }
      });
    }
    return badges;
  };

  const isMultimodalOn = isEnhancerReady && draft.autoEnhance !== false;
  const isPromptMinimized = promptSize === 'minimized';
  const isPromptExpanded = !isMultimodalOn && promptSize === 'expanded';
  const hasEnhancedPrompt =
    !isMultimodalOn && draft.promptSource === 'ai' && Boolean(draft.prompt.trim());
  const promptTokenCount = useMemo(
    () => estimatePromptTokens(isMultimodalOn ? draft.idea : draft.prompt),
    [draft.idea, draft.prompt, isMultimodalOn],
  );
  const isOverTokenLimit = !isMultimodalOn && promptTokenCount > MAX_PROMPT_TOKENS;
  const isNearTokenLimit =
    !isMultimodalOn && !isOverTokenLimit && promptTokenCount >= WARN_PROMPT_TOKENS;
  // In Video mode, leaving all slots empty automatically runs prompt-only (Text2VA).
  // Only block if the user placed Last/R1/R2 in Frames mode without a 1st frame.
  const missingRequiredInput = isFl2va && hasAnyFlSlot && !draft.fl2va.firstFrameId;
  const missingTextForMode =
    (isText2va || !isVideo) &&
    (isMultimodalOn ? !draft.idea.trim() : !draft.prompt.trim());
  const canSubmit =
    isConfigured &&
    !submitting &&
    !enhancing &&
    !missingRequiredInput &&
    !missingTextForMode &&
    !isOverTokenLimit;
  const hasAnyDirectInput = Boolean(
    (hasEnhancedPrompt ? draft.idea.trim() : draft.prompt.trim()) || draft.idea.trim(),
  );
  const canDraft =
    isEnhancerReady &&
    !enhancing &&
    !submitting &&
    (!missingRequiredInput || hasAnyDirectInput);

  const toggleMultimodalMode = (nextOn: boolean) => {
    onUpdateDraft((prev) => {
      if (nextOn) {
        // Carry typed direct text into idea if idea is empty so user never loses text
        const carriedIdea =
          !prev.idea.trim() && prev.promptSource !== 'ai' && prev.prompt.trim()
            ? prev.prompt
            : prev.idea;
        return {
          ...prev,
          autoEnhance: true,
          idea: carriedIdea,
        };
      }
      // Turning Multimodal OFF -> enter Direct Prompt craft mode
      const carriedPrompt = !prev.prompt.trim() && prev.idea.trim() ? prev.idea : prev.prompt;
      return {
        ...prev,
        autoEnhance: false,
        prompt: carriedPrompt,
        promptSource: prev.prompt.trim() ? prev.promptSource : 'direct',
      };
    });
    if (nextOn) {
      if (promptSize === 'expanded') changePromptSize('normal');
    }
  };

  const handleManualEnhanceClick = async () => {
    setDirectViewTab('enhanced');
    await onEnhancePrompt();
  };

  const modeSummaryLabel = !isVideo
    ? 'Image'
    : effectiveVideoMode === 'text2va'
      ? 'Text2VA'
      : effectiveVideoMode === 'ref2va'
        ? 'Refs'
        : 'Frames';

  const currentAspect = isVideo ? draft.videoAspect : draft.imageAspect;
  const paramsSummaryLabel = isVideo
    ? `${draft.duration}s · ${currentAspect}${draft.seedText ? ' · Seed' : ''}`
    : `${currentAspect}${draft.seedText ? ' · Seed' : ''}`;

  const activeSlotOptions = useMemo<ActiveSlotOption[]>(() => {
    if (isFl2va) {
      const list: ActiveSlotOption[] = [
        {
          key: '1st',
          label: '1st',
          role: 'first_frame',
          colorHex: SLOT_COLORS.violet.hex,
          imageUrl: draft.fl2va.firstFrameId ? previewUrls.get(draft.fl2va.firstFrameId) : undefined,
          assigned: Boolean(draft.fl2va.firstFrameId),
        },
        {
          key: 'Last',
          label: 'Last',
          role: 'last_frame',
          colorHex: SLOT_COLORS.emerald.hex,
          imageUrl: draft.fl2va.lastFrameId ? previewUrls.get(draft.fl2va.lastFrameId) : undefined,
          assigned: Boolean(draft.fl2va.lastFrameId),
        },
        {
          key: 'R1',
          label: 'R1',
          role: 'reference_image',
          colorHex: SLOT_COLORS.amber.hex,
          imageUrl: flRef1 ? previewUrls.get(flRef1) : undefined,
          assigned: Boolean(flRef1),
        },
      ];
      if (!hasFlLast) {
        list.push({
          key: 'R2',
          label: 'R2',
          role: 'reference_image',
          colorHex: SLOT_COLORS.rose.hex,
          imageUrl: flRef2 ? previewUrls.get(flRef2) : undefined,
          assigned: Boolean(flRef2),
        });
      }
      return list;
    }
    const themes = [SLOT_COLORS.violet, SLOT_COLORS.emerald, SLOT_COLORS.amber] as const;
    return ([0, 1, 2] as const).map((idx) => {
      const assignedId = activeRefSlots[idx];
      return {
        key: (`Ref${idx + 1}`) as 'Ref1' | 'Ref2' | 'Ref3',
        label: `Ref ${idx + 1}`,
        role: 'reference_image',
        colorHex: themes[idx].hex,
        imageUrl: assignedId ? previewUrls.get(assignedId) : undefined,
        assigned: Boolean(assignedId),
      };
    });
  }, [
    activeRefSlots,
    draft.fl2va.firstFrameId,
    draft.fl2va.lastFrameId,
    flRef1,
    flRef2,
    hasFlLast,
    isFl2va,
    isText2va,
    previewUrls,
  ]);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDraggingOver(false);
    const payload = readDropPayloadSync(e.dataTransfer);
    void onDropMedia(payload);
  };

  const handleSlotCardClick = (slot: ActiveSlotFocus, assignedItemId: string | null) => {
    if (assignedItemId) {
      spotlightImageInWall(assignedItemId);
    }
    setFocusedSlot((curr) =>
      JSON.stringify(curr) === JSON.stringify(slot) ? null : slot,
    );
  };

  const applyOnboardingToken = (raw: string): boolean => {
    const parsed = parseMultiSetupToken(raw);
    if (!parsed) return false;
    setOnboardError(null);
    if (parsed.video || parsed.image || parsed.llm) {
      setOnboardBundle(parsed);
      const primary = parsed.video ?? parsed.image;
      if (primary) {
        setOnboardUrl(primary.url);
        setOnboardKey(primary.key);
      }
      const names = [
        parsed.video ? 'Vid' : null,
        parsed.image ? 'Pic' : null,
        parsed.llm ? 'LLM' : null,
      ].filter(Boolean);
      setOnboardTokenNote(`Setup token loaded (${names.join(' + ')})`);
      return true;
    }
    if (parsed.single) {
      setOnboardBundle(null);
      setOnboardUrl(parsed.single.url);
      setOnboardKey(parsed.single.key);
      setOnboardTokenNote('Setup token loaded — click Connect');
      return true;
    }
    return false;
  };

  const handleSubmitOnboardingToken = (raw?: string) => {
    const val = (raw ?? onboardTokenInput).trim();
    setOnboardError(null);
    if (!val) {
      setOnboardError('Paste a JSON or Base64 Setup Token first.');
      return;
    }
    if (applyOnboardingToken(val)) {
      setOnboardTokenInput('');
      setShowOnboardTokenBox(false);
    } else {
      setOnboardError('Not a valid JSON or Base64 Setup Token.');
    }
  };

  const handleOnboardingConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setOnboardConnecting(true);
    setOnboardError(null);
    try {
      const res = await onQuickConnect({
        url: onboardUrl,
        key: onboardKey,
        bundle: onboardBundle,
      });
      if (!res.ok) {
        setOnboardError(res.message);
      }
    } finally {
      setOnboardConnecting(false);
    }
  };

  // First-Launch Onboarding: calm, welcoming, zero clutter
  if (!anyGenerationConfigured && !onboardingSkipped) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto bg-[#faf9f7] px-4 py-6">
        <div className="w-full max-w-[360px] rounded-[26px] border border-[#eae6e0] bg-white p-6 shadow-[0_14px_38px_rgba(33,22,36,0.07)]">
          <div className="mb-5 flex flex-col items-center text-center">
            <img
              src="/icons/icon-128.png"
              alt="Splicy"
              className="mb-3 h-14 w-14 rounded-[16px] object-contain shadow-[0_10px_24px_rgba(109,74,255,0.24)]"
              draggable={false}
            />
            <h1 className="text-[19px] font-bold tracking-tight text-[#222120]">
              Welcome to Splicy
            </h1>
            <p className="mt-1 text-[13.5px] leading-snug text-[#6b6467]">
              Add your API endpoint to start generating.
            </p>
          </div>

          <form onSubmit={(e) => void handleOnboardingConnect(e)} className="flex flex-col gap-3.5">
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="splicy-onboard-url"
                  className="text-[13px] font-medium text-[#5c5558]"
                >
                  Endpoint URL
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setOnboardError(null);
                    setShowOnboardTokenBox((v) => !v);
                  }}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[12px] font-medium transition focus:outline-none ${
                    showOnboardTokenBox
                      ? 'bg-[#6d4aff] text-white'
                      : 'bg-[#f4f1ff] text-[#5a39e8] hover:bg-[#ebe6ff]'
                  }`}
                  title="Auto-fill from a Setup Token"
                >
                  <KeyRound className="h-3 w-3" />
                  Setup Token
                </button>
              </div>
              {showOnboardTokenBox && (
                <div className="mb-1 flex items-center gap-1.5 rounded-xl border border-[#dcd4ff] bg-[#f7f4ff] p-1.5">
                  <input
                    type="text"
                    autoFocus
                    autoComplete="off"
                    value={onboardTokenInput}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (applyOnboardingToken(val)) {
                        setOnboardTokenInput('');
                        setShowOnboardTokenBox(false);
                      } else {
                        setOnboardTokenInput(val);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleSubmitOnboardingToken();
                      } else if (e.key === 'Escape') {
                        setShowOnboardTokenBox(false);
                        setOnboardTokenInput('');
                      }
                    }}
                    placeholder="Paste setup token…"
                    className="min-w-0 flex-1 rounded-lg border border-transparent bg-white px-2.5 py-1.5 text-[13px] text-[#222120] placeholder:text-[#9c9598] focus:border-[#6d4aff] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => handleSubmitOnboardingToken()}
                    className="shrink-0 rounded-lg bg-[#6d4aff] px-3 py-1.5 text-[12.5px] font-semibold text-white transition hover:bg-[#5a39e8]"
                  >
                    Apply
                  </button>
                </div>
              )}
              <input
                id="splicy-onboard-url"
                type="text"
                autoComplete="off"
                value={onboardUrl}
                onChange={(e) => {
                  const val = e.target.value;
                  if (!applyOnboardingToken(val)) {
                    setOnboardBundle(null);
                    setOnboardTokenNote(null);
                    setOnboardUrl(val);
                  }
                }}
                placeholder="api.example.com"
                className="w-full rounded-xl border border-[#e2ddd8] bg-[#faf9f7] px-3.5 py-2.5 text-[14px] text-[#222120] placeholder:text-[#9c9598] transition focus:border-[#6d4aff] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#6d4aff]/15"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="splicy-onboard-key"
                className="text-[13px] font-medium text-[#5c5558]"
              >
                API Token
              </label>
              <div className="relative">
                <input
                  id="splicy-onboard-key"
                  type={onboardShowKey ? 'text' : 'password'}
                  autoComplete="off"
                  value={onboardKey}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (!applyOnboardingToken(val)) {
                      setOnboardBundle(null);
                      setOnboardTokenNote(null);
                      setOnboardKey(val);
                    }
                  }}
                  placeholder="Paste API token"
                  className="w-full rounded-xl border border-[#e2ddd8] bg-[#faf9f7] py-2.5 pr-10 pl-3.5 text-[14px] text-[#222120] placeholder:text-[#9c9598] transition focus:border-[#6d4aff] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#6d4aff]/15"
                />
                <button
                  type="button"
                  onClick={() => setOnboardShowKey((v) => !v)}
                  className="absolute top-1/2 right-3 -translate-y-1/2 text-[#8c8488] hover:text-[#222120]"
                  aria-label={onboardShowKey ? 'Hide API token' : 'Show API token'}
                >
                  {onboardShowKey ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>

            {onboardTokenNote && (
              <p className="text-[12.5px] font-medium text-[#5a39e8]">{onboardTokenNote}</p>
            )}

            {onboardError && (
              <div className="rounded-xl bg-[#fff0e7] px-3 py-2 text-[12.5px] font-medium text-[#7a3412]">
                {onboardError}
              </div>
            )}

            <button
              type="submit"
              disabled={onboardConnecting || (!onboardBundle && (!onboardUrl.trim() || !onboardKey.trim()))}
              className="mt-1 flex w-full items-center justify-center gap-2 rounded-full bg-[#222120] py-3 text-[14.5px] font-semibold text-white transition hover:bg-[#363332] disabled:cursor-not-allowed disabled:bg-[#e9e6e2] disabled:text-[#9c9598]"
            >
              {onboardConnecting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Connecting…</span>
                </>
              ) : (
                <span>Connect</span>
              )}
            </button>
          </form>

          <div className="mt-3 text-center">
            <button
              type="button"
              onClick={() => setOnboardingSkipped(true)}
              className="text-[13px] font-medium text-[#8a8286] transition hover:text-[#222120]"
            >
              Skip for now
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col bg-white"
      onDragOver={(e) => {
        e.preventDefault();
        allowSafeDropEffect(e.dataTransfer);
        if (!draggingOver) setDraggingOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDraggingOver(false);
        }
      }}
      onDrop={handleDrop}
    >
      {draggingOver && (
        <div className="pointer-events-none absolute inset-2 z-40 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-[#6d4aff] bg-white/88 backdrop-blur-xs">
          <div className="grid h-11 w-11 place-items-center rounded-full bg-[#6d4aff]/12 text-[#6d4aff]">
            <ImagePlus className="h-5 w-5" />
          </div>
          <span className="text-xs font-semibold text-[#222120]">Drop image to add to Splicy</span>
        </div>
      )}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void onUploadFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {/* 1. Large Scrollable Local Image Wall */}
      <div className="flex min-h-0 flex-1 flex-col">
        {items.length > 0 && (
          <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-2 pb-1.5">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setFilterMode('all')}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                  filterMode === 'all'
                    ? 'bg-[#222120] text-white'
                    : 'text-[#665f62] hover:bg-[#f0efed] hover:text-[#222120]'
                }`}
              >
                All ({items.length})
              </button>
              <button
                type="button"
                onClick={() => setFilterMode('pinned')}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                  filterMode === 'pinned'
                    ? 'bg-[#222120] text-white'
                    : 'text-[#665f62] hover:bg-[#f0efed] hover:text-[#222120]'
                }`}
              >
                Pinned {pinnedCount > 0 ? `(${pinnedCount})` : ''}
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={pasting}
                onClick={() => void onPasteFromClipboard()}
                className="grid h-7 w-7 place-items-center rounded-full bg-[#f0efed] text-[#222120] transition hover:bg-[#e6e2dd] disabled:opacity-50"
                title="Paste image from clipboard (⌘/Ctrl+V)"
                aria-label="Paste image from clipboard"
              >
                {pasting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ClipboardPaste className="h-3.5 w-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#f0efed] px-3 py-1 text-xs font-semibold text-[#222120] transition hover:bg-[#e6e2dd]"
              >
                <Upload className="h-3.5 w-3.5" />
                Upload
              </button>
            </div>
          </div>
        )}

        {/* Scrollable Grid Area (full height behind the floating Slot + Command dock) */}
        <div
          ref={wallScrollRef}
          style={{
            paddingBottom: `${dockHeight + 14}px`,
            scrollPaddingBottom: `${dockHeight + 14}px`,
          }}
          className={`min-h-0 flex-1 overflow-y-auto px-3 pt-0.5 transition-colors ${
            draggingOver ? 'bg-[#6d4aff]/5' : ''
          }`}
        >
          {visibleItems.length === 0 ? (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="mt-2 flex min-h-[160px] w-full flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-[#dcd6d1] bg-[#faf9f7] px-4 py-6 text-center transition hover:border-[#222120]/40 hover:bg-[#f5f3f0]"
            >
              <div className="grid h-11 w-11 place-items-center rounded-full bg-white text-[#665f62] shadow-xs">
                <ImagePlus className="h-5 w-5" />
              </div>
              <div className="text-[13px] font-semibold text-[#222120]">
                {filterMode === 'pinned'
                  ? 'No pinned images yet'
                  : 'Right-click any webpage image → Add to Splicy'}
              </div>
              <div className="text-xs text-[#7c7277]">
                {filterMode === 'pinned'
                  ? 'Pin favorite references so they stay at the top'
                  : 'Or upload local files, drag & drop here, or press ⌘/Ctrl+V'}
              </div>
            </button>
          ) : (
            <div
              className="grid gap-2 py-0.5"
              style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(100px, 1fr))' }}
            >
              {visibleItems.map((item) => {
                const url = previewUrls.get(item.id);
                const badges = getAssignedBadges(item.id);
                const primaryBadge = badges[0];
                const isAssigned = badges.length > 0;
                const isPinned = Boolean(item.pinned);
                const isSpotlighted = highlightedItemId === item.id;
                const isJustAdded = Boolean(recentlyAddedIds?.has(item.id));

                return (
                  <div
                    key={item.id}
                    ref={(el) => {
                      if (el) tileRefs.current.set(item.id, el);
                      else tileRefs.current.delete(item.id);
                    }}
                    style={
                      isSpotlighted && primaryBadge
                        ? {
                            boxShadow: `0 0 0 4px ${primaryBadge.color.hex}, 0 0 22px ${primaryBadge.color.hex}88`,
                          }
                        : isAssigned && primaryBadge
                          ? {
                              boxShadow: `0 0 0 3px ${primaryBadge.color.hex}`,
                            }
                          : undefined
                    }
                    className={`group relative aspect-square overflow-hidden rounded-xl bg-[#f0efed] transition-all duration-200 ${
                      isJustAdded ? 'splicy-tile-added' : ''
                    } ${
                      isSpotlighted
                        ? 'z-10 scale-[1.04]'
                        : isAssigned
                          ? 'z-[1]'
                          : isJustAdded
                            ? 'ring-2 ring-[#6d4aff]/70 ring-offset-1'
                            : 'hover:ring-2 hover:ring-[#222120]/20'
                    }`}
                  >
                    {/* Main click area: 1-tap slot assignment */}
                    <button
                      type="button"
                      onClick={() => handleTapWallImage(item.id)}
                      className="block h-full w-full border-0 bg-transparent p-0"
                      title={`${item.label} (${item.width}×${item.height}) — Tap to assign`}
                    >
                      {url && (
                        <img
                          src={url}
                          alt={item.label}
                          className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                          draggable={false}
                        />
                      )}
                    </button>

                    {/* Spotlight flash tint when clicked from Slot Panel */}
                    {isSpotlighted && primaryBadge && (
                      <div
                        className="pointer-events-none absolute inset-0 animate-pulse"
                        style={{ backgroundColor: `${primaryBadge.color.hex}24` }}
                      />
                    )}

                    {/* Top-left Pin pill */}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void onTogglePinItem(item.id, !isPinned);
                      }}
                      className={`absolute top-1.5 left-1.5 grid h-6 w-6 place-items-center rounded-full backdrop-blur-xs transition ${
                        isPinned
                          ? 'bg-amber-400 text-[#222120] opacity-100 shadow-xs'
                          : 'bg-white/90 text-[#222120] opacity-0 shadow-xs hover:bg-white group-hover:opacity-100'
                      }`}
                      title={isPinned ? 'Unpin' : 'Pin reference'}
                    >
                      <Pin className="h-3.5 w-3.5" />
                    </button>

                    {/* Top-right hover actions: Delete + Expand (unified across Studio, Images & History) */}
                    <div className="absolute top-1.5 right-1.5 flex items-center gap-1 opacity-0 transition group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void onDeleteItem(item.id);
                        }}
                        className="grid h-6 w-6 place-items-center rounded-full bg-white/90 text-[#222120] shadow-xs backdrop-blur-xs transition hover:bg-red-500 hover:text-white"
                        title="Delete image"
                        aria-label="Delete image"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenLightbox(item);
                        }}
                        className="grid h-6 w-6 place-items-center rounded-full bg-white/90 text-[#222120] shadow-xs backdrop-blur-xs transition hover:bg-white"
                        title="Expand full size"
                        aria-label="Expand full size"
                      >
                        <Maximize2 className="h-3 w-3" />
                      </button>
                    </div>

                    {/* Prominent Distinct-Color Slot Badges (always visible when referenced!) */}
                    {badges.length > 0 && (
                      <div className="pointer-events-none absolute bottom-1.5 left-1.5 flex flex-wrap gap-1 group-hover:opacity-0">
                        {badges.map((b) => (
                          <span
                            key={b.label}
                            className={`rounded-md px-2 py-0.5 text-[11px] font-bold shadow-md ${b.color.badgeBg}`}
                          >
                            {b.label}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Hover explicit quick-slot picker (respects max 3 total inputs in FL2VA) */}
                    <div
                      className="absolute inset-x-1 bottom-1 flex gap-0.5 rounded-lg bg-[#141214]/82 p-0.5 opacity-0 backdrop-blur-xs transition group-hover:opacity-100"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {isFl2va ? (
                        <>
                          <MiniRoleBtn
                            label="1st"
                            active={draft.fl2va.firstFrameId === item.id}
                            activeColor={SLOT_COLORS.violet.badgeBg}
                            onClick={() =>
                              assignFlFrame(
                                'first',
                                draft.fl2va.firstFrameId === item.id ? null : item.id,
                              )
                            }
                          />
                          <MiniRoleBtn
                            label="Last"
                            active={draft.fl2va.lastFrameId === item.id}
                            activeColor={SLOT_COLORS.emerald.badgeBg}
                            onClick={() =>
                              assignFlFrame(
                                'last',
                                draft.fl2va.lastFrameId === item.id ? null : item.id,
                              )
                            }
                          />
                          <MiniRoleBtn
                            label="R1"
                            active={flRef1 === item.id}
                            activeColor={SLOT_COLORS.amber.badgeBg}
                            onClick={() =>
                              assignFlRef(0, flRef1 === item.id ? null : item.id)
                            }
                          />
                          {!hasFlLast && (
                            <MiniRoleBtn
                              label="R2"
                              active={flRef2 === item.id}
                              activeColor={SLOT_COLORS.rose.badgeBg}
                              onClick={() =>
                                assignFlRef(1, flRef2 === item.id ? null : item.id)
                              }
                            />
                          )}
                        </>
                      ) : (
                        ([0, 1, 2] as const).map((idx) => {
                          const refColors = [
                            SLOT_COLORS.violet.badgeBg,
                            SLOT_COLORS.emerald.badgeBg,
                            SLOT_COLORS.amber.badgeBg,
                          ] as const;
                          return (
                            <MiniRoleBtn
                              key={idx}
                              label={`R${idx + 1}`}
                              active={activeRefSlots[idx] === item.id}
                              activeColor={refColors[idx]}
                              onClick={() =>
                                assignRefSlot(
                                  idx,
                                  activeRefSlots[idx] === item.id ? null : item.id,
                                )
                              }
                            />
                          );
                        })
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 2 & 3. Floating Slot Capsule + In-Place Expandable/Minimizable Command Panel Dock */}
      <div
        ref={floatingDockRef}
        className={`pointer-events-none absolute inset-x-0 bottom-0 z-20 flex max-h-full flex-col gap-2 bg-gradient-to-t from-white/95 via-white/75 to-transparent px-2.5 pb-2.5 ${
          isPromptExpanded ? 'pt-2' : 'pt-5'
        }`}
      >
        {/* Floating Slot Capsule (strict max 3 total inputs; empty slots auto-run Text2VA!) */}
        <div className="flex shrink-0 flex-col items-center">
          <div className="pointer-events-auto inline-flex items-center justify-center gap-2 rounded-[20px] border border-white/85 bg-white/84 px-2.5 py-2 shadow-[0_8px_24px_rgba(33,22,36,0.12),0_1px_3px_rgba(33,22,36,0.06)] ring-1 ring-[#e6e2dd]/80 backdrop-blur-md">
            {isFl2va ? (
              <>
                <LargeSlotCard
                  label="1st"
                  color={SLOT_COLORS.violet}
                  url={
                    draft.fl2va.firstFrameId
                      ? previewUrls.get(draft.fl2va.firstFrameId)
                      : undefined
                  }
                  focused={focusedSlot?.kind === 'fl_first'}
                  required={hasAnyFlSlot && !draft.fl2va.firstFrameId}
                  onClick={() =>
                    handleSlotCardClick({ kind: 'fl_first' }, draft.fl2va.firstFrameId)
                  }
                  onClear={() => assignFlFrame('first', null)}
                />

                <button
                  type="button"
                  disabled={!draft.fl2va.firstFrameId && !draft.fl2va.lastFrameId}
                  onClick={swapFlFrames}
                  className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-[#e6e2dd] bg-white text-[#665f62] shadow-2xs transition hover:border-[#222120]/30 hover:text-[#222120] disabled:opacity-35"
                  title="Swap 1st & Last frames"
                >
                  <ArrowLeftRight className="h-3.5 w-3.5" />
                </button>

                <LargeSlotCard
                  label="Last"
                  color={SLOT_COLORS.emerald}
                  url={
                    draft.fl2va.lastFrameId ? previewUrls.get(draft.fl2va.lastFrameId) : undefined
                  }
                  focused={focusedSlot?.kind === 'fl_last'}
                  disabled={Boolean(flRef2)}
                  disabledHint="Clear R2 to add Last Frame (max 3 images total)"
                  onClick={() =>
                    handleSlotCardClick({ kind: 'fl_last' }, draft.fl2va.lastFrameId)
                  }
                  onClear={() => assignFlFrame('last', null)}
                />

                <span className="mx-0.5 h-9 w-px bg-[#e2dcdf]" />

                <LargeSlotCard
                  label="R1"
                  color={SLOT_COLORS.amber}
                  url={flRef1 ? previewUrls.get(flRef1) : undefined}
                  focused={focusedSlot?.kind === 'fl_ref' && focusedSlot.index === 0}
                  onClick={() => handleSlotCardClick({ kind: 'fl_ref', index: 0 }, flRef1)}
                  onClear={() => assignFlRef(0, null)}
                />

                {!hasFlLast && (
                  <LargeSlotCard
                    label="R2"
                    color={SLOT_COLORS.rose}
                    url={flRef2 ? previewUrls.get(flRef2) : undefined}
                    focused={focusedSlot?.kind === 'fl_ref' && focusedSlot.index === 1}
                    onClick={() => handleSlotCardClick({ kind: 'fl_ref', index: 1 }, flRef2)}
                    onClear={() => assignFlRef(1, null)}
                  />
                )}
              </>
            ) : (
              ([0, 1, 2] as const).map((idx) => {
                const themes = [SLOT_COLORS.violet, SLOT_COLORS.emerald, SLOT_COLORS.amber] as const;
                const assignedId = activeRefSlots[idx];
                return (
                  <LargeSlotCard
                    key={idx}
                    label={`Ref ${idx + 1}`}
                    color={themes[idx]}
                    url={assignedId ? previewUrls.get(assignedId) : undefined}
                    focused={focusedSlot?.kind === 'ref' && focusedSlot.index === idx}
                    onClick={() => handleSlotCardClick({ kind: 'ref', index: idx }, assignedId)}
                    onClear={() => assignRefSlot(idx, null)}
                  />
                );
              })
            )}
          </div>
        </div>

        {/* Floating Command Panel (Row 2 toolbar & Row 3 Generate stay anchored; only the Prompt field smoothly collapses/expands!) */}
        <div className="pointer-events-auto flex min-h-0 shrink flex-col">
          {errorMessage && (
            <div className="mb-1.5 shrink-0 rounded-xl bg-[#fff0e7] px-3 py-2 text-xs font-medium text-[#7a3412] shadow-xs">
              {errorMessage}
            </div>
          )}

          {!isConfigured && (
            <div className="mb-1.5 flex shrink-0 items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/95 px-3 py-2 text-xs text-amber-900 shadow-xs backdrop-blur-xs">
              <span>
                Connect your {draft.modality === 'image' ? 'Pic' : 'Vid'} API to start generating.
              </span>
              <button
                type="button"
                onClick={() => onOpenSettings(draft.modality === 'image' ? 'pic' : 'vid')}
                className="shrink-0 rounded-full bg-[#222120] px-3 py-1 text-xs font-semibold text-white"
              >
                Setup
              </button>
            </div>
          )}

          <div className="flex min-h-0 shrink flex-col rounded-[22px] border border-white/85 bg-white/95 shadow-[0_12px_34px_rgba(33,22,36,0.14),0_2px_6px_rgba(33,22,36,0.06)] ring-1 ring-[#e6e2dd]/85 backdrop-blur-md">
            {/* Row 1: Dialogue Input (Multimodal ON, no title!) vs Craft Editor with Header (Multimodal OFF) */}
            <div className="relative flex min-h-0 shrink flex-col px-3 pt-2.5 pb-2">
              {/* Header Row: always shown in Direct Mode; in Multimodal Mode only shown as a titleless 1-line preview when collapsed */}
              {(!isMultimodalOn || isPromptMinimized) && (
                <div
                  onClick={() => {
                    if (isPromptMinimized) changePromptSize('normal');
                  }}
                  className={`flex shrink-0 items-center justify-between gap-2 px-0.5 ${
                    isPromptMinimized ? 'cursor-pointer' : ''
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {isMultimodalOn ? (
                      <span className="truncate text-xs text-[#8c8488]">
                        {draft.idea.trim() ||
                          (isVideo ? 'What happens in this clip?' : 'What should this image show?')}
                      </span>
                    ) : hasEnhancedPrompt && !isPromptExpanded && !isPromptMinimized ? (
                      <div
                        className="inline-flex shrink-0 items-center rounded-full bg-[#ece8e3]/85 p-0.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => setDirectViewTab('enhanced')}
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold transition ${
                            directViewTab === 'enhanced'
                              ? 'bg-white text-[#6d4aff] shadow-2xs'
                              : 'text-[#665f62] hover:text-[#222120]'
                          }`}
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-[#6d4aff]" />
                          Enhanced
                        </button>
                        <button
                          type="button"
                          onClick={() => setDirectViewTab('original')}
                          className={`rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold transition ${
                            directViewTab === 'original'
                              ? 'bg-white text-[#222120] shadow-2xs'
                              : 'text-[#665f62] hover:text-[#222120]'
                          }`}
                        >
                          Original
                        </button>
                      </div>
                    ) : (
                      <span className="shrink-0 text-[11px] font-bold uppercase tracking-wider text-[#5c5558]">
                        Prompt
                      </span>
                    )}

                    {!isMultimodalOn && promptTokenCount > 0 && (
                      <span
                        className={`shrink-0 text-[11px] font-semibold tabular-nums ${
                          isOverTokenLimit
                            ? 'text-red-600'
                            : isNearTokenLimit
                              ? 'text-amber-600'
                              : 'text-[#9c9598]'
                        }`}
                        title={`Estimated tokens (max ${MAX_PROMPT_TOKENS.toLocaleString()})`}
                      >
                        {promptTokenCount.toLocaleString()}/{MAX_PROMPT_TOKENS.toLocaleString()}
                      </span>
                    )}

                    {!isMultimodalOn && isPromptMinimized && draft.prompt.trim() && (
                      <span className="truncate text-xs text-[#8c8488]">{draft.prompt.trim()}</span>
                    )}
                  </div>

                  <div
                    className="flex shrink-0 items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => changePromptSize(isPromptMinimized ? 'normal' : 'minimized')}
                      className={`grid h-6 w-6 place-items-center rounded-md transition ${
                        isPromptMinimized
                          ? 'bg-[#f0efed] text-[#222120] hover:bg-[#e6e2dd]'
                          : 'text-[#7c7277] hover:bg-[#f0efed] hover:text-[#222120]'
                      }`}
                      title={
                        isPromptMinimized
                          ? 'Restore input'
                          : 'Collapse input to see more images'
                      }
                      aria-label={isPromptMinimized ? 'Restore input' : 'Collapse input'}
                    >
                      {isPromptMinimized ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <Minus className="h-3.5 w-3.5" />
                      )}
                    </button>

                    {!isMultimodalOn && (
                      <button
                        type="button"
                        onClick={() => changePromptSize(isPromptExpanded ? 'normal' : 'expanded')}
                        className={`grid h-6 w-6 place-items-center rounded-md transition ${
                          isPromptExpanded
                            ? 'bg-[#f0efed] text-[#222120] hover:bg-[#e6e2dd]'
                            : 'text-[#7c7277] hover:bg-[#f0efed] hover:text-[#222120]'
                        }`}
                        title={
                          isPromptExpanded
                            ? 'Restore default prompt height'
                            : 'Expand prompt field (for full prompt & Enhance)'
                        }
                        aria-label={
                          isPromptExpanded ? 'Restore default prompt height' : 'Expand prompt field'
                        }
                      >
                        {isPromptExpanded ? (
                          <Minimize2 className="h-3.5 w-3.5" />
                        ) : (
                          <Maximize2 className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Quiet floating minimize button for open Multimodal dialogue (no header bar!) */}
              {isMultimodalOn && !isPromptMinimized && (
                <button
                  type="button"
                  onClick={() => changePromptSize('minimized')}
                  className="absolute top-2 right-2.5 z-10 grid h-6 w-6 place-items-center rounded-md text-[#9c9598] transition hover:bg-[#f0efed] hover:text-[#222120]"
                  title="Collapse input to see more images"
                  aria-label="Collapse input"
                >
                  <Minus className="h-3.5 w-3.5" />
                </button>
              )}

              {/* Smoothly Collapsible Input Wrapper (grid-rows 0fr <-> 1fr + smooth height transition) */}
              <div
                className={`grid min-h-0 shrink transition-[grid-template-rows,opacity,margin] duration-200 ease-out ${
                  isPromptMinimized
                    ? 'pointer-events-none mt-0 grid-rows-[0fr] opacity-0'
                    : isMultimodalOn
                      ? 'mt-0 grid-rows-[1fr] opacity-100'
                      : 'mt-1.5 grid-rows-[1fr] opacity-100'
                }`}
              >
                <div
                  className={`flex min-h-0 flex-col gap-2 ${
                    isPromptMinimized || promptAnimating ? 'overflow-hidden' : 'overflow-visible'
                  }`}
                >
                  {isMultimodalOn ? (
                    <SlotMentionInput
                      value={draft.idea}
                      onChange={(val) => onUpdateDraft((p) => ({ ...p, idea: val }))}
                      slots={activeSlotOptions}
                      minHeight="clamp(44px, 7vh, 72px)"
                      maxHeight="clamp(96px, 16vh, 148px)"
                      placeholder={
                        isVideo
                          ? 'What happens in this clip? Type @ to tag images.'
                          : 'What should this image show? Type @ to tag images.'
                      }
                      className="pr-7 pl-0.5"
                    />
                  ) : hasEnhancedPrompt ? (
                    <>
                      {/* Original field: visible when expanded OR when Original tab is active in normal mode */}
                      {(isPromptExpanded || directViewTab === 'original') && (
                        <div className="flex shrink-0 flex-col gap-1">
                          {isPromptExpanded && (
                            <span className="px-0.5 text-[10px] font-bold uppercase tracking-wider text-[#8c8488]">
                              Original
                            </span>
                          )}
                          <SlotMentionInput
                            value={draft.idea}
                            onChange={(val) => onUpdateDraft((p) => ({ ...p, idea: val }))}
                            slots={activeSlotOptions}
                            height={
                              isPromptExpanded
                                ? 'clamp(52px, 9vh, 96px)'
                                : 'clamp(108px, 16vh, 196px)'
                            }
                            minHeight={48}
                            maxHeight="26vh"
                            placeholder="Original idea… Type @ to tag images."
                            className="rounded-xl border border-[#e6e2dd] bg-[#f7f5f2] px-2.5 py-2 text-[13px] leading-snug transition-[height] duration-200 ease-out focus:border-[#222120]/35 focus:bg-white"
                          />
                        </div>
                      )}

                      {/* Enhanced Prompt field: persistent textarea that smoothly grows when expanded */}
                      {(isPromptExpanded || directViewTab === 'enhanced') && (
                        <div className="flex min-h-0 shrink flex-col gap-1">
                          {isPromptExpanded && (
                            <div className="flex shrink-0 items-center gap-1.5 px-0.5">
                              <span className="h-1.5 w-1.5 rounded-full bg-[#6d4aff]" />
                              <span className="text-[10px] font-bold uppercase tracking-wider text-[#6d4aff]">
                                Enhanced Prompt · Sent on Generate
                              </span>
                            </div>
                          )}
                          <textarea
                            value={draft.prompt}
                            onChange={(e) =>
                              onUpdateDraft((p) => ({
                                ...p,
                                prompt: e.target.value,
                              }))
                            }
                            style={{
                              height: isPromptExpanded
                                ? 'clamp(150px, 36vh, 460px)'
                                : 'clamp(108px, 16vh, 196px)',
                            }}
                            placeholder="Enhanced prompt sent verbatim to the API…"
                            className={`min-h-[96px] max-h-full w-full shrink resize-none rounded-xl border px-3 py-2 text-[13px] leading-relaxed text-[#222120] transition-[height] duration-200 ease-out placeholder:text-[#968f92] focus:bg-white focus:outline-none ${
                              isOverTokenLimit
                                ? 'border-red-400 bg-red-50/40 focus:border-red-500'
                                : 'border-[#6d4aff]/30 bg-[#faf8ff] focus:border-[#6d4aff]'
                            }`}
                          />
                        </div>
                      )}
                    </>
                  ) : (
                    /* Single persistent prompt editor — smoothly transitions height between normal & expanded without remounting! */
                    <SlotMentionInput
                      value={draft.prompt}
                      onChange={(val) =>
                        onUpdateDraft((p) => ({
                          ...p,
                          prompt: val,
                          promptSource: 'direct',
                          draftedSig: null,
                        }))
                      }
                      slots={activeSlotOptions}
                      wrapperClassName="flex min-h-0 shrink flex-col"
                      height={
                        isPromptExpanded
                          ? 'clamp(180px, 46vh, 560px)'
                          : 'clamp(108px, 16vh, 196px)'
                      }
                      minHeight={96}
                      maxHeight="58vh"
                      placeholder={
                        isVideo
                          ? 'Paste or write exact video prompt (motion, camera, lighting, audio)…'
                          : 'Paste or write exact image prompt (composition, style, lighting)…'
                      }
                      className={`shrink rounded-xl border px-3 py-2 text-[13px] leading-relaxed transition-[height] duration-200 ease-out focus:bg-white ${
                        isOverTokenLimit
                          ? 'border-red-400 bg-red-50/40 focus:border-red-500'
                          : 'border-[#e6e2dd] bg-[#f7f5f2] focus:border-[#222120]/35'
                      }`}
                    />
                  )}

                  {isOverTokenLimit && (
                    <p className="shrink-0 px-0.5 text-[11px] font-medium text-red-600">
                      Over {MAX_PROMPT_TOKENS.toLocaleString()} token limit — shorten prompt to
                      generate.
                    </p>
                  )}
                </div>
              </div>
            </div>

          {/* Row 2: [🖼 | 🎥] + [Frames | Refs] (left) · Multimodal ✨ + Params (right) */}
          <div className="flex shrink-0 items-center justify-between gap-1.5 px-3 pb-2">
            {/* Left Controls: Modality Toggle + Video Mode (Frames | Refs) */}
            <div className="flex min-w-0 items-center gap-1.5">
              <div
                role="group"
                aria-label="Generation modality"
                className="inline-flex h-8 shrink-0 items-center rounded-full bg-[#f0efed] p-0.5"
              >
                <button
                  type="button"
                  onClick={() => {
                    setFocusedSlot(null);
                    onUpdateDraft((p) => ({ ...p, modality: 'image' }));
                  }}
                  className={`grid h-7 w-9 place-items-center rounded-full transition-all ${
                    !isVideo
                      ? 'bg-white text-[#222120] shadow-xs ring-[1.5px] ring-[#6d4aff]/80'
                      : 'text-[#7c7277] hover:text-[#222120]'
                  }`}
                  title="Image generation"
                  aria-label="Image generation"
                  aria-pressed={!isVideo}
                >
                  <ImageIcon className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFocusedSlot(null);
                    onUpdateDraft((p) => ({
                      ...p,
                      modality: 'video',
                      videoMode: p.videoMode === 'ref2va' ? 'ref2va' : 'fl2va',
                    }));
                  }}
                  className={`grid h-7 w-9 place-items-center rounded-full transition-all ${
                    isVideo
                      ? 'bg-white text-[#222120] shadow-xs ring-[1.5px] ring-[#6d4aff]/80'
                      : 'text-[#7c7277] hover:text-[#222120]'
                  }`}
                  title="Video generation"
                  aria-label="Video generation"
                  aria-pressed={isVideo}
                >
                  <Video className="h-4 w-4" />
                </button>
              </div>

              {isVideo && (
                <div
                  role="group"
                  aria-label="Video input mode"
                  className="inline-flex h-8 shrink-0 items-center rounded-full bg-[#f0efed] p-0.5"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setFocusedSlot(null);
                      onUpdateDraft((p) => ({ ...p, videoMode: 'fl2va' as VideoMode }));
                    }}
                    className={`h-7 rounded-full px-2.5 text-[11.5px] font-semibold transition ${
                      isFl2va
                        ? 'bg-white text-[#222120] shadow-xs'
                        : 'text-[#665f62] hover:text-[#222120]'
                    }`}
                    title="Start & End frames + optional references (FL2VA)"
                    aria-pressed={isFl2va}
                  >
                    Frames
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setFocusedSlot(null);
                      onUpdateDraft((p) => ({ ...p, videoMode: 'ref2va' as VideoMode }));
                    }}
                    className={`h-7 rounded-full px-2.5 text-[11.5px] font-semibold transition ${
                      isRef2va
                        ? 'bg-white text-[#222120] shadow-xs'
                        : 'text-[#665f62] hover:text-[#222120]'
                    }`}
                    title="1–3 reference images (Ref2VA)"
                    aria-pressed={isRef2va}
                  >
                    Refs
                  </button>
                </div>
              )}
            </div>

            {/* Right Controls: Multimodal ✨ Toggle Popover + Params Popover */}
            <div className="flex shrink-0 items-center gap-1.5">
              <div className="relative" ref={aiMenuRef}>
                <button
                  type="button"
                  onClick={() => {
                    setAiMenuOpen((v) => !v);
                    setParamsMenuOpen(false);
                  }}
                  className={`grid h-8 w-8 place-items-center rounded-full transition ${
                    isMultimodalOn
                      ? 'bg-[#6d4aff]/14 text-[#6d4aff] ring-1 ring-[#6d4aff]/30 hover:bg-[#6d4aff]/20'
                      : 'bg-[#f0efed] text-[#665f62] hover:bg-[#e6e2dd] hover:text-[#222120]'
                  }`}
                  title={
                    isMultimodalOn
                      ? 'Multimodal AI: ON (click to switch to Direct Prompt)'
                      : isEnhancerReady
                        ? 'Multimodal AI: OFF — Direct Prompt mode (click to toggle)'
                        : 'Configure Vision LLM for Multimodal AI'
                  }
                  aria-label="Multimodal AI settings"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                </button>

                {aiMenuOpen && (
                  <div className="absolute right-0 bottom-[calc(100%+6px)] z-30 w-64 rounded-2xl border border-[#e6e2dd] bg-white p-3.5 shadow-[0_12px_32px_rgba(20,16,24,0.16)]">
                    {isEnhancerReady ? (
                      <div className="flex flex-col gap-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#222120]">
                            <Sparkles className="h-3.5 w-3.5 text-[#6d4aff]" />
                            <span>Multimodal AI</span>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={isMultimodalOn}
                            onClick={() => toggleMultimodalMode(!isMultimodalOn)}
                            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                              isMultimodalOn ? 'bg-[#6d4aff]' : 'bg-[#d5d0cc]'
                            }`}
                          >
                            <span
                              className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform ${
                                isMultimodalOn ? 'translate-x-[18px]' : 'translate-x-[3px]'
                              }`}
                            />
                          </button>
                        </div>

                        <p className="text-[12.5px] leading-snug text-[#4a4447]">
                          {isMultimodalOn
                            ? 'Auto-enhances your idea + frames on Generate.'
                            : 'Paste exact prompts, or expand to enhance.'}
                        </p>

                        <div className="flex items-center justify-between border-t border-[#f0ece7] pt-2 text-[11px]">
                          <span className="truncate pr-2 text-[#8c8488]" title={enhancerModel}>
                            {enhancerModel ? enhancerModel.split('/').pop() : 'Vision LLM'} ·{' '}
                            {modeSummaryLabel}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setAiMenuOpen(false);
                              onOpenSettings('prompts');
                            }}
                            className="shrink-0 font-semibold text-[#6d4aff] hover:underline"
                          >
                            Guides ›
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-2.5">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-[#222120]">
                          <Sparkles className="h-3.5 w-3.5 text-[#6d4aff]" />
                          <span>Multimodal AI</span>
                        </div>
                        <p className="text-[12.5px] leading-snug text-[#4a4447]">
                          Connect a Vision LLM to auto-write prompts from your idea + frames.
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setAiMenuOpen(false);
                            onOpenSettings('llm');
                          }}
                          className="w-full rounded-full bg-[#222120] py-2 text-xs font-semibold text-white transition hover:bg-[#3a3336]"
                        >
                          Connect Vision LLM
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

            {/* Params Popover (Duration, Aspect, Seed) */}
            <div className="relative" ref={paramsMenuRef}>
              <button
                type="button"
                onClick={() => {
                  setParamsMenuOpen((v) => !v);
                  setAiMenuOpen(false);
                }}
                className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[#f0efed] px-3 text-xs font-semibold text-[#222120] transition hover:bg-[#e6e2dd]"
                title="Duration, Aspect Ratio & Seed"
              >
                <SlidersHorizontal className="h-3.5 w-3.5 text-[#665f62]" />
                <span>{paramsSummaryLabel}</span>
              </button>

              {paramsMenuOpen && (
                <div className="absolute right-0 bottom-[calc(100%+6px)] z-30 w-64 rounded-2xl border border-[#e6e2dd] bg-white p-3.5 shadow-[0_12px_32px_rgba(20,16,24,0.16)]">
                  <div className="flex flex-col gap-3">
                    {isVideo && (
                      <div>
                        <div className="mb-1.5 text-xs font-semibold text-[#665f62]">Duration</div>
                        <div className="grid grid-cols-5 gap-1">
                          {VIDEO_DURATIONS.map((sec) => (
                            <button
                              key={sec}
                              type="button"
                              onClick={() => onUpdateDraft((p) => ({ ...p, duration: sec }))}
                              className={`rounded-lg py-1.5 text-xs font-semibold transition ${
                                draft.duration === sec
                                  ? 'bg-[#222120] text-white'
                                  : 'bg-[#f0efed] text-[#4a4447] hover:bg-[#e6e2dd]'
                              }`}
                            >
                              {sec}s
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    <div>
                      <div className="mb-1.5 text-xs font-semibold text-[#665f62]">
                        Aspect Ratio
                      </div>
                      <div className={`grid gap-1.5 ${isVideo ? 'grid-cols-2' : 'grid-cols-3'}`}>
                        {(isVideo
                          ? (['9:16', '16:9'] as const)
                          : (['9:16', '16:9', '1:1'] as AspectPreset[])
                        ).map((preset) => {
                          const active = currentAspect === preset;
                          const [w, h] = CANVAS_BY_ASPECT[preset];
                          return (
                            <button
                              key={preset}
                              type="button"
                              title={`${w}×${h}`}
                              onClick={() =>
                                onUpdateDraft((p) =>
                                  isVideo
                                    ? { ...p, videoAspect: preset as '9:16' | '16:9' }
                                    : { ...p, imageAspect: preset },
                                )
                              }
                              className={`rounded-lg py-1.5 text-xs font-semibold transition ${
                                active
                                  ? 'bg-[#222120] text-white'
                                  : 'bg-[#f0efed] text-[#4a4447] hover:bg-[#e6e2dd]'
                              }`}
                            >
                              {preset}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#665f62]">Seed</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={draft.seedText}
                        onChange={(e) =>
                          onUpdateDraft((p) => ({
                            ...p,
                            seedText: e.target.value.replace(/[^0-9]/g, ''),
                          }))
                        }
                        placeholder="Random"
                        className="w-32 rounded-lg border border-[#e6e2dd] bg-[#faf9f7] px-2.5 py-1 text-right text-xs text-[#222120] focus:border-[#222120]/40 focus:bg-white focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
            </div>
          </div>

          {/* Row 3: Single full-width Generate (normal & Multimodal ON), or Split Solid-Black [✨ Enhance] + [Generate] (expanded mode only!) */}
          <div className="flex shrink-0 items-center gap-2 px-2.5 pb-2.5">
            {isPromptExpanded && isEnhancerReady && (
              <button
                type="button"
                disabled={!canDraft}
                onClick={() => void handleManualEnhanceClick()}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-[#222120] px-4 py-2.5 text-[12.5px] font-semibold text-white transition hover:bg-[#363332] active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-[#e9e6e2] disabled:text-[#9c9598]"
                title={
                  hasEnhancedPrompt
                    ? 'Call Vision LLM API to re-enhance from Original prompt'
                    : 'Call Vision LLM API to enhance prompt + frames'
                }
              >
                {enhancing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#b5a3ff]" />
                ) : hasEnhancedPrompt ? (
                  <RotateCw className="h-3.5 w-3.5 text-[#b5a3ff]" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5 text-[#b5a3ff]" />
                )}
                <span>{enhancing ? 'Enhancing…' : 'Enhance'}</span>
              </button>
            )}

            <button
              type="button"
              disabled={!canSubmit}
              onClick={() => void onSubmit()}
              className="flex min-w-0 flex-1 items-center justify-center gap-2 rounded-full bg-[#222120] px-4 py-2.5 text-[13.5px] font-semibold text-white transition hover:bg-[#363332] active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-[#e9e6e2] disabled:text-[#9c9598]"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>
                    {submittingStage === 'enhancing' ? 'Enhancing prompt…' : 'Submitting…'}
                  </span>
                </>
              ) : (
                <>
                  <Sparkles
                    className={`h-4 w-4 ${isMultimodalOn ? 'text-[#b5a3ff]' : ''}`}
                  />
                  <span className="truncate">
                    {`Generate ${isVideo ? 'Video' : 'Image'}`}
                  </span>
                  {quote ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white/15 px-2 py-0.5 text-[11.5px] font-semibold text-white">
                      <span className="text-sky-300">◆</span>
                      {quote.displayText}
                    </span>
                  ) : null}
                </>
              )}
            </button>
          </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function LargeSlotCard({
  label,
  color,
  url,
  focused,
  required,
  disabled,
  disabledHint,
  onClick,
  onClear,
}: {
  label: string;
  color: SlotColorTheme;
  url?: string;
  focused: boolean;
  required?: boolean;
  disabled?: boolean;
  disabledHint?: string;
  onClick: () => void;
  onClear: () => void;
}) {
  return (
    <div className="relative h-[62px] w-[62px] shrink-0">
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        title={
          disabled
            ? disabledHint
            : url
              ? `${label} — Click to highlight in images & replace`
              : `Click then tap an image above to fill ${label}`
        }
        style={
          url
            ? {
                boxShadow: focused
                  ? `0 0 0 3px ${color.hex}, 0 0 12px ${color.hex}66`
                  : `0 0 0 2.5px ${color.hex}`,
              }
            : focused
              ? { boxShadow: `0 0 0 2.5px ${color.hex}` }
              : undefined
        }
        className={`relative flex h-full w-full flex-col items-center justify-center overflow-hidden rounded-2xl transition disabled:cursor-not-allowed disabled:opacity-40 ${
          url
            ? 'bg-[#f0efed]'
            : focused
              ? `border-2 border-solid ${color.softBg}`
              : required
                ? 'border-2 border-dashed border-[#222120]/35 bg-white text-[#4a4447] hover:border-[#222120]/60'
                : 'border-2 border-dashed border-[#d4cdca] bg-white text-[#7c7277] hover:border-[#9a9095]'
        }`}
      >
        {url ? (
          <>
            <img src={url} alt={label} className="h-full w-full object-cover" />
            <span
              className={`absolute inset-x-0 bottom-0 py-0.5 text-center text-[10.5px] font-bold shadow-xs ${color.badgeBg}`}
            >
              {label}
            </span>
          </>
        ) : (
          <div className="flex flex-col items-center gap-0.5">
            <span
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: color.hex }}
            />
            <span className="text-[11px] font-semibold">{label}</span>
          </div>
        )}
      </button>

      {url && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onClear();
          }}
          className="absolute -top-1.5 -right-1.5 grid h-5 w-5 place-items-center rounded-full border border-[#e6e2dd] bg-white text-[#222120] shadow-xs hover:bg-red-500 hover:text-white"
          aria-label={`Clear ${label}`}
        >
          <X className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}

function MiniRoleBtn({
  label,
  active,
  activeColor,
  onClick,
}: {
  label: string;
  active: boolean;
  activeColor: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex-1 rounded-md py-1 text-[10.5px] font-bold transition ${
        active ? activeColor : 'text-white/90 hover:bg-white/20'
      }`}
    >
      {label}
    </button>
  );
}
