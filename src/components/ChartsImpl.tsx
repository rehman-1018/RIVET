'use client';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { getTranslations, useRivetLocale } from '@/lib/i18n';
import { localizeDepartment, localizeStoreName } from '@/lib/i18n/localize-data';
import { ChartTooltip, PRIORITY_COLOR, useChartColors } from './chart-theme';
import { SEV_COLOR } from './ui';

const tip = { content: <ChartTooltip />, cursor: { stroke: '#64748B', strokeDasharray: '3 3' } };

export function TrendChartImpl({ data }: { data: { date: string; feedback: number; incidents: number }[] }) {
  const c = useChartColors();
  const tr = getTranslations(useRivetLocale());
  const axis = { fontSize: 11, fill: c.axis };
  const rows = Array.isArray(data) ? data : [];
  if (!rows.some((d) => d.feedback || d.incidents)) {
    return (
      <div className="grid h-[260px] place-items-center text-[12.5px] text-slate">
        {tr.dashboard.charts.noTrendData}
      </div>
    );
  }
  return (
    <div className="h-[300px]" role="img" aria-label={tr.dashboard.charts.trendsTitle}>
      <ResponsiveContainer>
        <AreaChart data={rows} margin={{ left: -18, right: 6, top: 8 }}>
          <defs>
            <linearGradient id="fbFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={c.fbStop} stopOpacity={0.32} />
              <stop offset="100%" stopColor={c.fbStop} stopOpacity={0.02} />
            </linearGradient>
            <linearGradient id="incFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#65B5FF" stopOpacity={0.26} />
              <stop offset="100%" stopColor="#65B5FF" stopOpacity={0.0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={c.grid} strokeDasharray="2 4" vertical={false} />
          <XAxis dataKey="date" tick={axis} tickFormatter={(d: unknown) => String(d ?? '').slice(5)} axisLine={false} tickLine={false} minTickGap={24} />
          <YAxis yAxisId="l" tick={axis} axisLine={false} tickLine={false} allowDecimals={false} />
          <YAxis yAxisId="r" orientation="right" tick={axis} axisLine={false} tickLine={false} allowDecimals={false} />
          <Tooltip {...tip} />
          <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12, paddingTop: 8, color: c.axis }} />
          <Area
            yAxisId="l"
            type="monotone"
            dataKey="feedback"
            name={tr.dashboard.charts.feedbackItems}
            stroke={c.fbStroke}
            fill="url(#fbFill)"
            strokeWidth={2.2}
            activeDot={{ r: 4 }}
            animationDuration={400}
          />
          <Area
            yAxisId="r"
            type="monotone"
            dataKey="incidents"
            name={tr.dashboard.charts.newIncidents}
            stroke={c.violetStroke}
            fill="url(#incFill)"
            strokeWidth={2.2}
            activeDot={{ r: 4 }}
            animationDuration={400}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function SeverityChartImpl({ data }: { data: { name: string; value: number }[] }) {
  const c = useChartColors();
  const locale = useRivetLocale();
  const tr = getTranslations(locale);
  const axis = { fontSize: 11, fill: c.axis };
  if (!data.some((d) => d.value)) {
    return <div className="grid h-[180px] place-items-center text-[12px] text-slate">{tr.dashboard.charts.noIncidentsPeriod}</div>;
  }
  const localized = data.map((d) => ({
    ...d,
    displayName: tr.enums.severity[d.name as keyof typeof tr.enums.severity] ?? d.name,
  }));
  return (
    <div className="h-[180px]" role="img" aria-label={tr.dashboard.charts.severityDist}>
      <ResponsiveContainer>
        <BarChart data={localized} layout="vertical" margin={{ left: 10, right: 24 }}>
          <XAxis type="number" hide allowDecimals={false} />
          <YAxis type="category" dataKey="displayName" tick={axis} axisLine={false} tickLine={false} width={88} />
          <Tooltip {...tip} cursor={{ fill: c.cursor }} />
          <Bar dataKey="value" name={tr.common.incidentsUnit} barSize={16} radius={[0, 4, 4, 0]} label={{ position: 'right', fontSize: 11, fill: c.label }}>
            {localized.map((d) => (
              <Cell key={d.name} fill={SEV_COLOR[d.name]} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function DepartmentChartImpl({ data }: { data: { name: string; value: number }[] }) {
  const c = useChartColors();
  const locale = useRivetLocale();
  const tr = getTranslations(locale);
  const axis = { fontSize: 11, fill: c.axis };
  if (!data.length) return <div className="grid h-[180px] place-items-center text-[12px] text-slate">{tr.dashboard.charts.noActiveIncidents}</div>;
  const localized = data.map((d) => ({
    ...d,
    displayName: localizeDepartment(d.name, locale),
  }));
  return (
    <div className="h-[180px]" role="img" aria-label={tr.dashboard.charts.activeByDept}>
      <ResponsiveContainer>
        <BarChart data={localized} layout="vertical" margin={{ left: 10, right: 24 }}>
          <XAxis type="number" hide allowDecimals={false} />
          <YAxis type="category" dataKey="displayName" tick={axis} axisLine={false} tickLine={false} width={128} />
          <Tooltip {...tip} cursor={{ fill: c.cursor }} />
          <Bar dataKey="value" name={tr.dashboard.kpiActive} fill={c.violetStroke} barSize={14} radius={[0, 4, 4, 0]} label={{ position: 'right', fontSize: 11, fill: c.label }} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Compact horizontal bar chart; colour per label when known (priority, resolved/active), otherwise cobalt. */
export function SimpleBarImpl({
  data,
  label,
  empty,
  width = 104,
}: {
  data: { name: string; value: number }[];
  label: string;
  empty?: string;
  width?: number;
}) {
  const c = useChartColors();
  const locale = useRivetLocale();
  const tr = getTranslations(locale);
  const axis = { fontSize: 11, fill: c.axis };
  const emptyText = empty ?? tr.dashboard.charts.nothingToShow;
  if (!data.some((d) => d.value)) return <div className="grid h-[150px] place-items-center text-[12px] text-slate">{emptyText}</div>;
  const mapDisplay = (n: string) => {
    if (n === 'Active') return tr.common.active;
    if (n === 'Resolved') return tr.enums.status.resolved;
    if (n in tr.regions) return tr.regions[n];
    if (n in tr.enums.status) return tr.enums.status[n as keyof typeof tr.enums.status];
    if (n in tr.enums.priority) return locale === 'en' ? n : `${n} · ${tr.enums.priority[n as keyof typeof tr.enums.priority]}`;
    return localizeStoreName(n, locale);
  };
  const localized = data.map((d) => ({ ...d, displayName: mapDisplay(d.name) }));
  const computedWidth = locale === 'en' ? width : Math.max(width, 108);
  return (
    <div className="h-[150px]" role="img" aria-label={label}>
      <ResponsiveContainer>
        <BarChart data={localized} layout="vertical" margin={{ left: 10, right: 24 }}>
          <XAxis type="number" hide allowDecimals={false} />
          <YAxis type="category" dataKey="displayName" tick={axis} axisLine={false} tickLine={false} width={computedWidth} />
          <Tooltip {...tip} cursor={{ fill: c.cursor }} />
          <Bar dataKey="value" name={label} barSize={14} radius={[0, 4, 4, 0]} animationDuration={380} label={{ position: 'right', fontSize: 11, fill: c.label }}>
            {localized.map((d) => (
              <Cell key={d.name} fill={d.name === 'P3' ? c.p3 : PRIORITY_COLOR[d.name] ?? c.barDefault} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
