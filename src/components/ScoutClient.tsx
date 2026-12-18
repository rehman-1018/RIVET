'use client';
import { useEffect, useRef, useState, useTransition } from 'react';
import { Sparkles, Send, Loader2 } from 'lucide-react';
import { askScout, type Run } from '@/app/scout-actions';
import { getTranslations, useRivetLocale } from '@/lib/i18n';
import { ScoutMascotIcon } from './Logo';

type ScoutPendingDetail = { pending: boolean; question?: string };

function emitPending(detail: ScoutPendingDetail) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<ScoutPendingDetail>('rivet:scout-pending', { detail }));
  }
}

/**
 * Runs the investigation on the server, then loads the conversation with a plain browser navigation.
 * Full page loads reliably paint the hydrated conversation without Next router stall edge cases.
 */
function useAsk(conversationId?: string) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [navigating, setNavigating] = useState(false);
  const ask = (fd: FormData, after?: () => void) => {
    const q = String(fd.get('question') ?? '').trim();
    emitPending({ pending: true, question: q });
    start(async () => {
      const r: Run = await askScout(fd);
      if (!r.ok) {
        setError(r.error);
        emitPending({ pending: false });
        return;
      }
      setError(null);
      after?.();
      setNavigating(true);
      window.location.assign(`/scout?c=${r.conversationId}`);
    });
  };
  void conversationId;
  return { ask, pending: pending || navigating, error };
}

export function ScoutThinkingIndicator() {
  const locale = useRivetLocale();
  const tr = getTranslations(locale);
  const [state, setState] = useState<ScoutPendingDetail>({ pending: false });

  useEffect(() => {
    const onPending = (e: Event) => {
      setState((e as CustomEvent<ScoutPendingDetail>).detail);
    };
    window.addEventListener('rivet:scout-pending', onPending);
    return () => window.removeEventListener('rivet:scout-pending', onPending);
  }, []);

  if (!state.pending) return null;

  return (
    <div className="space-y-3 fade-in" role="status" aria-live="polite">
      {state.question && (
        <div className="ml-auto max-w-[85%] rounded-card rounded-br-sm border border-cobalt/40 bg-cobalt/15 px-4 py-3 text-[14px] font-semibold text-ink shadow-card">
          {state.question}
        </div>
      )}
      <div className="panel-accent flex items-center gap-3 p-4">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-cobalt/40 bg-elevated">
          <ScoutMascotIcon size={24} className="h-6 w-6 animate-pulse" />
        </span>
        <div className="min-w-0">
          <div className="text-[13px] font-bold text-ink">{tr.scout.investigatingText}</div>
          <div className="text-[12px] text-slate">
            {tr.scout.groundingNote}
          </div>
        </div>
        <span className="ml-auto flex items-center gap-1" aria-hidden>
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-cobalt [animation-delay:0ms]" />
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-violetaccent [animation-delay:150ms]" />
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-cobalt [animation-delay:300ms]" />
        </span>
      </div>
    </div>
  );
}

export function ScoutComposer({ conversationId }: { conversationId?: string }) {
  const locale = useRivetLocale();
  const tr = getTranslations(locale);
  const { ask, pending, error } = useAsk(conversationId);
  const [text, setText] = useState('');
  const form = useRef<HTMLFormElement>(null);

  const submitForm = (formEl: HTMLFormElement) => {
    const fd = new FormData(formEl);
    if (conversationId) fd.set('conversationId', conversationId);
    ask(fd, () => {
      setText('');
      form.current?.reset();
    });
  };

  return (
    <form
      ref={form}
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        submitForm(e.currentTarget);
      }}
    >
      <label className="block">
        <span className="flex items-center justify-between">
          <span className="eyebrow flex items-center gap-1.5 text-cobalttext">
            <Sparkles className="h-3.5 w-3.5" aria-hidden />
            {tr.scout.askScout}
          </span>
          <span className="text-[11.5px] tabular-nums text-slate">{text.length} / 500</span>
        </span>
        <textarea
          name="question"
          required
          minLength={3}
          maxLength={500}
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (!pending && form.current) {
                if (text.trim().length >= 3) submitForm(form.current);
                else form.current.reportValidity();
              }
            }
          }}
          className="field mt-1.5 w-full"
          placeholder={tr.scout.inputPlaceholder}
        />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button disabled={pending} className="btn disabled:opacity-60">
          {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Send className="h-3.5 w-3.5" aria-hidden />}
          {pending ? tr.scout.investigatingBtn : tr.scout.investigateBtn}
        </button>
        <span className="text-[12px] text-slate">
          {tr.scout.groundingNote}
        </span>
      </div>
      {error && (
        <p role="alert" className="text-[12.5px] font-semibold text-coraltext">
          {error}
        </p>
      )}
    </form>
  );
}

export function PromptButton({ prompt, conversationId }: { prompt: string; conversationId?: string }) {
  const locale = useRivetLocale();
  const tr = getTranslations(locale);
  const { ask, pending, error } = useAsk(conversationId);
  return (
    <div>
      <button
        type="button"
        disabled={pending}
        className="w-full rounded-lg border border-line bg-elevated/60 px-3 py-2 text-left text-[12.5px] font-semibold text-ink transition-all hover:-translate-y-px hover:border-cobalt/60 hover:bg-elevated disabled:opacity-60"
        onClick={() => {
          const fd = new FormData();
          fd.set('question', prompt);
          if (conversationId) fd.set('conversationId', conversationId);
          ask(fd);
        }}
      >
        {pending ? tr.scout.investigatingBtn : prompt}
      </button>
      {error && (
        <p role="alert" className="mt-1 text-[11.5px] font-semibold text-coraltext">
          {error}
        </p>
      )}
    </div>
  );
}
