'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { HelpCircle } from 'lucide-react';
import { getTranslations, useRivetLocale, type RivetLocale } from '@/lib/i18n';

export function HelpTip({ text, label, locale }: { text: string; label?: string; locale?: RivetLocale }) {
  const hookLocale = useRivetLocale(locale ?? 'en');
  const tr = getTranslations(locale ?? hookLocale);
  const [open, setOpen] = useState(false);
  const [alignRight, setAlignRight] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;

    const updateAlignment = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect || typeof window === 'undefined') return;
      const vw = window.innerWidth || 1024;
      const spaceRight = vw - rect.left;
      const spaceLeft = rect.right;
      setAlignRight(spaceRight < 288 && spaceLeft > spaceRight);
    };

    updateAlignment();

    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', updateAlignment);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', updateAlignment);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative inline-block max-w-full">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={label ?? tr.common.moreInfo}
        title={text}
        className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-line bg-elevated/70 px-1.5 py-0.5 text-[10.5px] font-semibold normal-case tracking-normal text-slate transition-colors hover:border-cobalt/50 hover:text-ink"
      >
        <HelpCircle className="h-3 w-3 text-cobalttext" aria-hidden />
        <span>{tr.common.guide}</span>
      </button>
      {open && (
        <div
          id={panelId}
          role="note"
          className={`panel alert-in absolute top-full z-30 mt-1.5 w-[min(18rem,calc(100vw-2rem))] max-w-[calc(100vw-2rem)] break-words p-3 text-[12px] font-normal leading-relaxed normal-case tracking-normal text-ink shadow-lift ${
            alignRight ? 'right-0' : 'left-0'
          }`}
        >
          {text}
        </div>
      )}
    </div>
  );
}
