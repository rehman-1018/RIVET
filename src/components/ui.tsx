import type { ReactNode } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Inbox,
  ShieldAlert,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { HelpTip } from './HelpTip';
import {
  formatDateTimeLocalized,
  formatHoursLocalized,
  getTranslations,
  type RivetLocale,
} from '@/lib/i18n-core';

export { HelpTip };

const SEV: Record<string, { cls: string; dot: string }> = {
  critical: { cls: 'border border-coral/40 bg-coral/15 text-coraltext', dot: 'bg-coral' },
  high: { cls: 'border border-amber/40 bg-amber/15 text-ambertext', dot: 'bg-amber' },
  medium: { cls: 'border border-cobalt/35 bg-cobalt/15 text-cobalttext', dot: 'bg-cobalt' },
  low: { cls: 'border border-line bg-elevated text-slate', dot: 'bg-slate' },
};

export const SEV_COLOR: Record<string, string> = {
  critical: '#D76558',
  high: '#D99A45',
  medium: '#213A46',
  low: '#77858B',
};

export function SeverityBadge({ severity, locale = 'en' }: { severity: string; locale?: RivetLocale }) {
  const s = SEV[severity] ?? SEV.low;
  const label = getTranslations(locale).enums.severity[severity as 'critical' | 'high' | 'medium' | 'low'] ?? severity;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider ${s.cls}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${s.dot}`} aria-hidden />
      {label}
    </span>
  );
}

const PRI: Record<string, string> = {
  P1: 'border border-coral bg-coral text-white',
  P2: 'border border-amber/50 bg-amber/20 text-ambertext',
  P3: 'border border-cobalt/35 bg-cobalt/15 text-cobalttext',
  P4: 'border border-line bg-elevated text-slate',
};

export function PriorityBadge({ priority, overridden, locale = 'en' }: { priority: string; overridden?: boolean; locale?: RivetLocale }) {
  const tr = getTranslations(locale);
  const word = tr.enums.priority[priority as 'P1' | 'P2' | 'P3' | 'P4'] ?? '';
  return (
    <span
      title={overridden ? tr.enums.priorityRule.overridden : tr.enums.priorityRule.system}
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider ${
        PRI[priority] ?? PRI.P3
      }`}
    >
      {priority === 'P1' && <ShieldAlert className="h-3 w-3" aria-hidden />}
      {priority} · {word}
      {overridden ? ' ✎' : ''}
    </span>
  );
}

export const statusLabel = (s: string, locale: RivetLocale = 'en') => {
  const key = s === 'in_progress' ? 'investigating' : s;
  return getTranslations(locale).enums.status[key as keyof ReturnType<typeof getTranslations>['enums']['status']] ?? s;
};

export function StatusPill({ status, locale = 'en' }: { status: string; locale?: RivetLocale }) {
  const meta: Record<string, { Icon: typeof Clock; cls: string }> = {
    new: { Icon: Sparkles, cls: 'border-cobalt/35 bg-cobalt/10 text-cobalttext' },
    acknowledged: { Icon: Clock, cls: 'border-indigoaccent/35 bg-indigoaccent/10 text-violettext' },
    investigating: { Icon: Clock, cls: 'border-amber/40 bg-amber/15 text-ambertext' },
    in_progress: { Icon: Clock, cls: 'border-amber/40 bg-amber/15 text-ambertext' },
    escalated: { Icon: AlertTriangle, cls: 'border-coral/45 bg-coral/15 text-coraltext' },
    resolved: { Icon: CheckCircle2, cls: 'border-mint/40 bg-mint/15 text-teal' },
    dismissed: { Icon: XCircle, cls: 'border-line bg-elevated/60 text-slate' },
  };
  const m = meta[status] ?? { Icon: Clock, cls: 'border-line bg-elevated/60 text-ink' };
  const Icon = m.Icon;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold ${m.cls}`}>
      <Icon className="h-3 w-3 shrink-0" aria-hidden />
      {statusLabel(status, locale)}
    </span>
  );
}

const VERIFY_CLS: Record<string, string> = {
  awaiting_verification: 'border-amber/40 bg-amber/15 text-ambertext',
  approved: 'border-mint/40 bg-mint/15 text-teal',
  rejected: 'border-coral/40 bg-coral/15 text-coraltext',
  more_requested: 'border-amber/40 bg-amber/15 text-ambertext',
};

export function VerificationPill({ status, locale = 'en' }: { status: string | null | undefined; locale?: RivetLocale }) {
  if (!status || status === 'not_submitted') return null;
  const cls = VERIFY_CLS[status];
  if (!cls) return null;
  const label = getTranslations(locale).enums.verification[status as keyof ReturnType<typeof getTranslations>['enums']['verification']];
  if (!label) return null;
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${cls}`}>
      {label}
    </span>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  helpTip,
  locale = 'en',
  children,
}: {
  eyebrow: string;
  title: string;
  description?: string;
  helpTip?: string;
  locale?: RivetLocale;
  children?: ReactNode;
}) {
  return (
    <div className="fade-in mb-6 flex flex-wrap items-end justify-between gap-4 border-b border-line pb-5">
      <div className="min-w-0 max-w-2xl">
        <div className="eyebrow flex items-center gap-1.5 text-cobalttext">
          <span>{eyebrow}</span>
          {helpTip && <HelpTip text={helpTip} locale={locale} />}
        </div>
        <h1 className="mt-1 font-sans text-[28px] leading-[1.12] tracking-tight text-ink sm:text-[32px]">
          {title}
        </h1>
        {description && <p className="mt-1.5 text-[14px] leading-relaxed text-slate">{description}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

export function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2.5 px-6 py-12 text-center">
      <span className="grid h-11 w-11 place-items-center rounded-xl border border-line bg-elevated text-cobalttext">
        <Inbox className="h-5 w-5" aria-hidden />
      </span>
      <div className="text-[14px] font-bold text-ink">{title}</div>
      {hint && <div className="max-w-md text-[13px] leading-relaxed text-slate">{hint}</div>}
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}

export function ErrorPanel({ message, locale = 'en' }: { message: string; locale?: RivetLocale }) {
  const tr = getTranslations(locale);
  return (
    <div role="alert" className="panel border-coral/60 bg-coral/10 p-5">
      <div className="flex items-center gap-2 text-[14px] font-bold text-coraltext">
        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
        {tr.common.dataLoadErrorTitle}
      </div>
      <p className="mt-1.5 text-[13px] text-ink">{message}</p>
      <p className="mt-2 text-[12px] text-slate">{tr.common.dataLoadErrorHint}</p>
    </div>
  );
}

export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`animate-pulse rounded-lg bg-elevated ${className}`} />;
}

export function ConfigNotice({ missing, locale = 'en' }: { missing: string[]; locale?: RivetLocale }) {
  const tr = getTranslations(locale);
  return (
    <div
      role="alert"
      data-testid="config-notice"
      className="min-w-0 max-w-full overflow-hidden rounded-card border border-amber/50 bg-amber/10 p-4 text-[13px] text-ink"
    >
      <div className="font-bold text-ambertext">{tr.common.supabaseMissingTitle}</div>
      <div className="mt-1.5 text-slate">{tr.common.missingEnvLabel}</div>
      <div className="mt-2 flex flex-wrap gap-1.5" data-testid="config-notice-vars">
        {missing.map((m) => (
          <code
            key={m}
            className="max-w-full break-all rounded bg-elevated px-2 py-0.5 font-mono text-[11.5px] leading-snug text-ink sm:text-[12px]"
          >
            {m}
          </code>
        ))}
      </div>
      <p className="mt-2.5 break-words text-slate">{tr.common.supabaseMissingHint}</p>
    </div>
  );
}

export const fmtHours = (h: number | null, locale: RivetLocale = 'en') =>
  h === null ? '—' : formatHoursLocalized(h, locale);
export const fmtDateTime = (iso: string | null, locale: RivetLocale = 'en') =>
  iso ? formatDateTimeLocalized(iso, locale) : '—';
