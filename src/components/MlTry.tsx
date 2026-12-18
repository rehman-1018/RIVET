'use client';
import { useState, useTransition } from 'react';
import { tryClassifier, type TryResult } from '@/app/ml-actions';
import { getTranslations, useRivetLocale } from '@/lib/i18n';

const SAMPLES = [
  { label: 'English · Refrigeration', text: 'the freezer section is warm and the ice cream is melting' },
  { label: 'Hinglish · Checkout', text: 'billing counter par bahut bheed hai aur payment fail ho raha hai' },
  { label: 'Tamil translit · Cooling', text: 'fridge romba warm aayiduchu cooling vela seiyala' },
  { label: 'Marathi translit · AC', text: 'store madhe AC band aahe khup ukaada hoti ahe nit kara' },
];

export function MlTry() {
  const [text, setText] = useState('');
  const [res, setRes] = useState<TryResult | null>(null);
  const [pending, start] = useTransition();
  const tr = getTranslations(useRivetLocale());
  return (
    <div>
      <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
        <span className="eyebrow mr-1">{tr.model.trySample}</span>
        {SAMPLES.map((s) => (
          <button
            key={s.label}
            type="button"
            onClick={() => {
              setText(s.text);
              setRes(null);
            }}
            className="chip !py-0.5 text-[11.5px] hover:border-cobalt/60 hover:text-cobalttext"
          >
            {s.label}
          </button>
        ))}
      </div>
      <label className="eyebrow" htmlFor="ml-text">
        {tr.model.tryPlaceholder}
      </label>
      <textarea
        id="ml-text"
        className="field mt-1.5 min-h-[84px] w-full"
        maxLength={500}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setRes(null);
        }}
        placeholder={tr.model.tryPlaceholder}
      />
      <button
        className="btn mt-2.5"
        disabled={pending || text.trim().length < 3}
        onClick={() =>
          start(async () => {
            const fd = new FormData();
            fd.set('text', text);
            setRes(await tryClassifier(fd));
          })
        }
      >
        {pending ? tr.model.classifyingBtn : tr.model.classifyBtn}
      </button>
      {res && !res.ok && (
        <p role="alert" className="mt-3 text-[12.5px] text-coraltext">
          {res.error}
        </p>
      )}
      {res?.ok && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2" role="status">
          <div className="rounded-xl border border-line bg-elevated/55 p-3.5">
            <div className="eyebrow text-cobalttext">{tr.model.rulesEngine}</div>
            <div className="mt-1 text-[14.5px] font-bold text-ink">{res.rules.label}</div>
          </div>
          <div className="rounded-xl border border-line bg-elevated/55 p-3.5">
            <div className="eyebrow text-violettext">{tr.model.learnedModel}</div>
            {res.model[0].probability === 0 ? (
              <div className="mt-1 text-[13px] text-slate">{tr.model.noPrediction}</div>
            ) : (
              res.model.map((p) => (
                <div key={p.label} className="mt-2">
                  <div className="flex justify-between text-[12.5px]">
                    <span className="font-semibold text-ink">{p.label}</span>
                    <span className="tabular-nums text-slate" title={tr.model.advisoryBadge}>
                      {tr.model.scorePrefix} {Math.round(p.probability * 100)}
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface">
                    <div className="h-1.5 rounded-full bg-violetaccent" style={{ width: `${Math.round(p.probability * 100)}%` }} />
                  </div>
                </div>
              ))
            )}
            <p className="mt-2.5 text-[11px] text-slate">
              {tr.model.localFooterNote}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
