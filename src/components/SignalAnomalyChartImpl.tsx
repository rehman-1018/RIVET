'use client';
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ChartTooltip, useChartColors } from './chart-theme';
import { SEV_COLOR } from './ui';
import { getTranslations, useRivetLocale } from '@/lib/i18n';
import type { SignalItem } from './SignalWatchClient';

export function SignalAnomalyChartImpl({ items }: { items: SignalItem[] }) {
  const c = useChartColors();
  const tr = getTranslations(useRivetLocale());
  const axis = { fontSize: 11, fill: c.axis };
  const data = items.slice(0, 12).map((it) => ({
    id: it.row.id,
    name: `${it.row.store_code} · ${it.label.split(' / ')[0]}`,
    anomaly: Number(it.row.anomaly_score.toFixed(2)),
    severity: it.row.severity,
  }));

  if (!data.length) {
    return (
      <div className="grid h-[190px] place-items-center text-[12.5px] text-slate">
        {tr.signals.chartEmpty}
      </div>
    );
  }

  return (
    <div className="h-[210px]" role="img" aria-label={tr.signals.chartTitle}>
      <ResponsiveContainer>
        <BarChart data={data} margin={{ left: -16, right: 10, top: 8, bottom: 4 }}>
          <CartesianGrid stroke={c.grid} strokeDasharray="2 4" vertical={false} />
          <XAxis
            dataKey="name"
            tick={axis}
            axisLine={false}
            tickLine={false}
            interval="preserveStartEnd"
            minTickGap={14}
            angle={data.length > 5 ? -15 : 0}
            height={data.length > 5 ? 44 : 26}
          />
          <YAxis tick={axis} axisLine={false} tickLine={false} />
          <Tooltip content={<ChartTooltip />} cursor={{ fill: c.cursor }} />
          <Bar
            dataKey="anomaly"
            name={tr.signals.anomalyAxis}
            barSize={24}
            radius={[4, 4, 0, 0]}
            onClick={(d: any) => {
              const id = d?.payload?.id ?? d?.id;
              if (id) window.dispatchEvent(new CustomEvent('rivet:select-signal', { detail: id }));
            }}
            className="cursor-pointer"
          >
            {data.map((d) => (
              <Cell
                key={d.id}
                fill={SEV_COLOR[d.severity] ?? '#3979D8'}
                onClick={() => {
                  window.dispatchEvent(new CustomEvent('rivet:select-signal', { detail: d.id }));
                  if (typeof window !== 'undefined' && window.innerWidth < 1280) {
                    document.getElementById('signal-inspector')?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
                  }
                }}
              />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
