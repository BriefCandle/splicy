import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';

export interface ConfirmDialogRequest {
  title: string;
  message: string;
  confirmLabel?: string;
  tone?: 'danger' | 'neutral';
  allowDontAskAgain?: boolean;
  onConfirm: () => void | Promise<void>;
}

interface ConfirmDialogProps {
  request: ConfirmDialogRequest | null;
  onClose: () => void;
  onDisableFuturePrompts?: () => void;
}

export function ConfirmDialog({
  request,
  onClose,
  onDisableFuturePrompts,
}: ConfirmDialogProps) {
  const [dontAskAgain, setDontAskAgain] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDontAskAgain(false);
    setBusy(false);
  }, [request]);

  useEffect(() => {
    if (!request) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [request, busy, onClose]);

  if (!request) return null;

  const isDanger = (request.tone ?? 'danger') === 'danger';

  const handleConfirm = async () => {
    setBusy(true);
    try {
      if (dontAskAgain && onDisableFuturePrompts) {
        onDisableFuturePrompts();
      }
      await request.onConfirm();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#141214]/45 p-4 backdrop-blur-[2px]"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className="w-full max-w-[310px] rounded-2xl border border-[#e6e2dd] bg-white p-4 shadow-[0_18px_46px_rgba(20,16,24,0.24)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-2.5">
          <div
            className={`grid h-8 w-8 shrink-0 place-items-center rounded-full ${
              isDanger ? 'bg-red-50 text-red-600' : 'bg-[#f0efed] text-[#222120]'
            }`}
          >
            <AlertTriangle className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-[14px] font-semibold text-[#222120]">{request.title}</h3>
            <p className="mt-1 text-[12px] leading-relaxed text-[#665f62]">{request.message}</p>
          </div>
        </div>

        {request.allowDontAskAgain !== false && (
          <label className="mt-3.5 flex cursor-pointer items-center gap-2 rounded-xl bg-[#faf9f7] px-2.5 py-2 text-[11.5px] text-[#5c5558] select-none">
            <input
              type="checkbox"
              checked={dontAskAgain}
              onChange={(e) => setDontAskAgain(e.target.checked)}
              className="rounded border-[#ccc6c2] accent-[#222120]"
            />
            <span>Don&apos;t ask me again</span>
          </label>
        )}

        <div className="mt-4 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-full bg-[#f0efed] px-3.5 py-1.5 text-xs font-semibold text-[#222120] transition hover:bg-[#e6e2dd] disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleConfirm()}
            className={`rounded-full px-4 py-1.5 text-xs font-semibold text-white transition disabled:opacity-50 ${
              isDanger ? 'bg-red-600 hover:bg-red-700' : 'bg-[#222120] hover:bg-[#3a3336]'
            }`}
          >
            {busy ? 'Working…' : (request.confirmLabel ?? 'Delete')}
          </button>
        </div>
      </div>
    </div>
  );
}
