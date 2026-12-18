'use client';
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ChartTooltip, useChartColors } from './chart-theme';
import { getTranslations, useRivetLocale } from '@/lib/i18n';

export function BriefChartsImpl({
  facts,
  byRegion,
}: {
  facts: { active: number; critical: number; signals: number; overdueActions: number; resolved: number };
  byRegion: { name: string; active: number; resolved: number }[];
}) {
  const c = useChartColors();
  const tr = getTranslations(useRivetLocale());
  const axis = { fontSize: 11, fill: c.axis };
  const posture = [
    { name: tr.common.active, value: facts.active, color: '#3979D8' },
    { name: tr.enums.severity.critical, value: facts.critical, color: '#EF4444' },
    { name: tr.common.signalsUnit, value: facts.signals, color: '#65B5FF' },
    { name: tr.common.overdue, value: facts.overdueActions, color: '#EAB308' },
    { name: tr.enums.status.resolved, value: facts.resolved, color: '#22C55E' },
  ];
  const localizedRegions = byRegion.map((r) => ({ ...r, name: tr.regions[r.name] ?? r.name }));

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <section className="panel min-w-0 p-5">
        <div className="eyebrow text-cobalttext">{tr.brief.postureBreakdown}</div>
        <h2 className="panel-title mb-3 mt-0.5">{tr.brief.operationalVolumeSub}</h2>
        <div className="h-[200px]" role="img" aria-label={tr.brief.operationalVolumeSub}>
          <ResponsiveContainer>
            <BarChart data={posture} margin={{ left: -18, right: 12, top: 6 }}>
              <CartesianGrid stroke={c.grid} strokeDasharray="2 4" vertical={false} />
              <XAxis dataKey="name" tick={axis} axisLine={false} tickLine={false} />
              <YAxis tick={axis} axisLine={false} tickLine={false} allowDecimals={false} />
              <Tooltip content={<ChartTooltip />} cursor={{ fill: c.cursor }} />
              <Bar dataKey="value" name={tr.brief.countLabel} barSize={26} radius={[4, 4, 0, 0]}>
                {posture.map((d) => (
                  <Cell key={d.name} fill={d.color} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </section>

      <section className="panel min-w-0 p-5">
        <div className="eyebrow text-cobalttext">{tr.brief.regionalComparison}</div>
        <h2 className="panel-title mb-3 mt-0.5">{tr.brief.activeVsResolvedSub}</h2>
        {localizedRegions.length === 0 ? (
          <div className="grid h-[200px] place-items-center text-[12px] text-slate">{tr.brief.noRegionalRecords}</div>
        ) : (
          <div className="h-[200px]" role="img" aria-label={tr.brief.activeVsResolvedSub}>
            <ResponsiveContainer>
              <BarChart data={localizedRegions} margin={{ left: -18, right: 12, top: 6 }}>
                <CartesianGrid stroke={c.grid} strokeDasharray="2 4" vertical={false} />
                <XAxis dataKey="name" tick={axis} axisLine={false} tickLine={false} />
                <YAxis tick={axis} axisLine={false} tickLine={false} allowDecimals={false} />
                <Tooltip content={<ChartTooltip />} cursor={{ fill: c.cursor }} />
                <Bar dataKey="active" name={tr.common.active} fill="#3979D8" barSize={16} radius={[4, 4, 0, 0]} />
                <Bar dataKey="resolved" name={tr.enums.status.resolved} fill="#22C55E" barSize={16} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>
    </div>
  );
}
