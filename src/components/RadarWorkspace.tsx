'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, Radio, Store, ShieldAlert, ArrowUpRight, X, Map as MapIcon } from 'lucide-react';
import type { StoreHealth, Band } from '@/lib/radar';
import { getTranslations, tpl, useRivetLocale } from '@/lib/i18n';
import { getCategoryLabel } from '@/lib/category-labels';
import { localizeStoreName } from '@/lib/i18n/localize-data';
import type { IncidentRow } from '@/lib/dashboard';
import { SeverityBadge, StatusPill, fmtDateTime } from './ui';
import { IndiaGeoMap, type GeoMapItem, type GeoTimelineArc } from './IndiaGeoMap';

const BAND_META: Record<Band, { stroke: string; fill: string; text: string; chip: string; label: string }> = {
  healthy: { stroke: '#157A5C', fill: '#A8E0CF', text: 'text-teal', chip: 'bg-mint/15 text-teal border border-mint/40', label: 'Healthy' },
  watch: { stroke: '#D99A45', fill: '#D99A45', text: 'text-ambertext', chip: 'bg-amber/15 text-ambertext border border-amber/40', label: 'Watch' },
  risk: { stroke: '#D76558', fill: '#D76558', text: 'text-coraltext', chip: 'bg-coral/15 text-coraltext border border-coral/40', label: 'At risk' },
};

export function RadarWorkspace({
  allStores,
  regions,
  activeIncidents,
  categoryLabels,
  initialFocus,
  clearHref,
}: {
  allStores: StoreHealth[];
  regions: { region: string; stores: number; avg: number; atRisk: number }[];
  activeIncidents: IncidentRow[];
  categoryLabels: Record<string, string>;
  initialFocus?: string;
  clearHref: string;
}) {
  const [selectedCode, setSelectedCode] = useState<string | undefined>(
    initialFocus && allStores.some((s) => s.store_code === initialFocus) ? initialFocus : allStores[0]?.store_code,
  );
  const [spotRegion, setSpotRegion] = useState<string | null>(null);
  const activeLocale = useRivetLocale();
  const tr = getTranslations(activeLocale);
  const [mapView, setMapView] = useState<'geo' | 'radar'>('geo');

  const geoItems = useMemo<GeoMapItem[]>(
    () =>
      allStores.map((s) => {
        const displayStore = localizeStoreName(s.store_name, activeLocale);
        return {
          id: s.store_code,
          store_code: s.store_code,
          store_name: displayStore,
          region: s.region,
          tone: s.band === 'risk' ? 'critical' : s.band === 'watch' ? 'attention' : 'healthy',
          headline: displayStore,
          metricBadge: `${s.score}/100`,
          subline: `${s.active} ${tr.common.active} · ${s.signals} ${tr.common.signalsUnit}`,
        };
      }),
    [allStores, tr, activeLocale],
  );

  const timelineArcs = useMemo<GeoTimelineArc[]>(() => {
    const arcs: GeoTimelineArc[] = [];
    const byCat = new Map<string, StoreHealth[]>();
    for (const inc of activeIncidents) {
      const st = allStores.find((s) => s.store_code === inc.store_code);
      if (!st) continue;
      const list = byCat.get(inc.category) ?? [];
      if (!list.some((x) => x.store_code === st.store_code)) list.push(st);
      byCat.set(inc.category, list);
    }
    for (const [cat, list] of byCat) {
      if (list.length < 2) continue;
      const sorted = [...list].sort((a, b) => a.score - b.score);
      const hub = sorted[0];
      for (const peer of sorted.slice(1, 5)) {
        if (peer.store_code === hub.store_code) continue;
        arcs.push({
          id: `cat-${cat}-${hub.store_code}-${peer.store_code}`,
          fromStoreCode: hub.store_code,
          toStoreCode: peer.store_code,
          tone: hub.band === 'risk' ? 'critical' : hub.band === 'watch' ? 'attention' : 'tracking',
          active: selectedCode === hub.store_code || selectedCode === peer.store_code,
        });
      }
    }
    if (arcs.length === 0 && allStores.length >= 2) {
      const anchors = [...allStores].sort((a, b) => a.score - b.score).slice(0, 6);
      for (let idx = 0; idx < anchors.length - 1; idx++) {
        arcs.push({
          id: `net-${anchors[idx].store_code}-${anchors[idx + 1].store_code}`,
          fromStoreCode: anchors[idx].store_code,
          toStoreCode: anchors[idx + 1].store_code,
          tone: anchors[idx].band === 'risk' ? 'critical' : 'tracking',
          active: selectedCode === anchors[idx].store_code || selectedCode === anchors[idx + 1].store_code,
        });
      }
    }
    return arcs.slice(0, 18);
  }, [activeIncidents, allStores, selectedCode]);

  useEffect(() => {
    if (initialFocus && allStores.some((s) => s.store_code === initialFocus)) {
      setSelectedCode(initialFocus);
    }
  }, [initialFocus, allStores]);

  const [dark, setDark] = useState(true);
  useEffect(() => {
    const sync = () => setDark(document.documentElement.dataset.theme !== 'light');
    sync();
    window.addEventListener('rivet:theme', sync);
    return () => window.removeEventListener('rivet:theme', sync);
  }, []);

  const svgTheme = dark
    ? {
        bg: 'bg-[#070D19]',
        gradMid: '#101B30',
        gradOuter: '#070D19',
        gradAccent: '#3979D8',
        coneEnd: '#65B5FF',
        ringBase: '#293B56',
        ringRisk: '#EF4444',
        ringWatch: '#EAB308',
        labelInk: '#F1F6FF',
        labelMuted: '#B7C7E0',
        labelRisk: '#F87171',
        hubFill: '#101B30',
        hubStroke: '#65B5FF',
        regionLabel: '#A9C9FF',
        centerFill: '#15243B',
      }
    : {
        bg: 'bg-canvas',
        gradMid: '#ECE9E0',
        gradOuter: '#F5F3ED',
        gradAccent: '#213A46',
        coneEnd: '#A8E0CF',
        ringBase: '#E2E5E0',
        ringRisk: '#D76558',
        ringWatch: '#D99A45',
        labelInk: '#172D38',
        labelMuted: '#77858B',
        labelRisk: '#B9382B',
        hubFill: '#FFFFFF',
        hubStroke: '#213A46',
        regionLabel: '#213A46',
        centerFill: '#213A46',
      };

  const sel = allStores.find((s) => s.store_code === selectedCode) ?? allStores[0];
  const selInc = useMemo(
    () => (sel ? activeIncidents.filter((i) => i.store_code === sel.store_code) : []),
    [sel, activeIncidents],
  );

  // Adaptive radial-constellation topology:
  // Keeps Risk/Watch/Healthy rings intact while automatically staggering multi-lane radii,
  // consolidating dense Healthy clusters in All-Regions 80-store view, and fanning spotlighted regions.
  const topology = useMemo(() => {
    const cx = 360;
    const cy = 240;
    const baseRegList = regions.length ? regions : [{ region: 'Network', stores: allStores.length, avg: 100, atRisk: 0 }];
    const activeRegList =
      spotRegion && baseRegList.some((r) => r.region === spotRegion)
        ? baseRegList.filter((r) => r.region === spotRegion)
        : baseRegList;
    const nReg = activeRegList.length;
    const isDenseAll = !spotRegion && allStores.length > 24;

    const hubNodes = activeRegList.map((r, ri) => {
      const baseAngle = -Math.PI / 2 + (ri / Math.max(nReg, 1)) * Math.PI * 2;
      const hubDist = nReg === 1 ? 0 : 86;
      const hx = cx + Math.cos(baseAngle) * hubDist;
      const hy = cy + Math.sin(baseAngle) * hubDist;
      const storesInReg = allStores.filter((s) => s.region === r.region);

      const healthyPool = storesInReg.filter((s) => s.band === 'healthy' && s.store_code !== selectedCode);
      const condenseHealthy = isDenseAll && healthyPool.length > 2;
      const plottedStores = condenseHealthy
        ? storesInReg.filter((s) => s.band !== 'healthy' || s.store_code === selectedCode)
        : storesInReg;

      const sectorSpan = nReg === 1 ? Math.PI * 1.78 : Math.min(((Math.PI * 2) / Math.max(nReg, 1)) * 0.84, 1.48);

      const storeNodes = plottedStores.map((s, si) => {
        const denom = Math.max(1, plottedStores.length - 1);
        const t = plottedStores.length === 1 ? 0.5 : si / denom;
        const angle = baseAngle - sectorSpan / 2 + t * sectorSpan;
        const dist = s.band === 'risk' ? 136 : s.band === 'watch' ? 174 : 210;
        const laneCount = plottedStores.length >= 10 ? 3 : 2;
        const laneShift = plottedStores.length >= 4 ? ((si % laneCount) - (laneCount - 1) / 2) * 14 : 0;
        const sx = Number((cx + Math.cos(angle) * (dist + laneShift)).toFixed(1));
        const sy = Number((cy + Math.sin(angle) * (dist + laneShift)).toFixed(1));
        const showLabel =
          s.store_code === selectedCode ||
          !isDenseAll ||
          s.band === 'risk' ||
          si % 2 === 0;
        return { store: s, x: sx, y: sy, showLabel };
      });

      const healthyCluster = condenseHealthy
        ? {
            count: healthyPool.length,
            region: r.region,
            x: Number((cx + Math.cos(baseAngle) * 214).toFixed(1)),
            y: Number((cy + Math.sin(baseAngle) * 214).toFixed(1)),
          }
        : null;

      return { region: r, angle: baseAngle, hx, hy, isCenter: nReg === 1, storeNodes, healthyCluster };
    });

    return { cx, cy, hubNodes, isDenseAll };
  }, [allStores, regions, spotRegion, selectedCode]);

  if (!allStores.length) {
    return null;
  }

  const singleStoreMode = allStores.length === 1;

  return (
    <section
      className={`mb-6 grid gap-5 ${singleStoreMode ? 'grid-cols-1' : 'xl:grid-cols-[1.45fr_1fr]'}`}
      aria-label="Interactive store network radar"
    >
      {/* Left: Stylised Regional Store Network Visualization (multi-store views) */}
      {!singleStoreMode && (
      <div className="panel relative min-w-0 overflow-hidden p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="eyebrow flex items-center gap-1.5 text-cobalttext">
              {mapView === 'geo' ? <MapIcon className="h-3.5 w-3.5" aria-hidden /> : <Radio className="h-3.5 w-3.5" aria-hidden />}
              {mapView === 'geo' ? tr.geoMap.geoHeading : tr.geoMap.radarHeading}
            </div>
            <h2 className="panel-title mt-0.5">
              {mapView === 'geo' ? tr.geoMap.geoSub : tr.geoMap.radarSub}
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-line bg-elevated/80 p-0.5 text-[11.5px]" role="tablist" aria-label="Store map view">
              <button
                type="button"
                role="tab"
                aria-selected={mapView === 'geo'}
                onClick={() => setMapView('geo')}
                className={`rounded-md px-2.5 py-1 font-semibold transition ${
                  mapView === 'geo' ? 'bg-cobalt text-white shadow-card' : 'text-slate hover:text-ink'
                }`}
              >
                {tr.geoMap.indiaGeoMap}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mapView === 'radar'}
                onClick={() => setMapView('radar')}
                className={`rounded-md px-2.5 py-1 font-semibold transition ${
                  mapView === 'radar' ? 'bg-cobalt text-white shadow-card' : 'text-slate hover:text-ink'
                }`}
              >
                {tr.geoMap.networkRadar}
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[11.5px] text-slate">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-coral" /> {tr.geoMap.atRiskLegend}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-amber" /> {tr.geoMap.watchLegend}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-mint" /> {tr.geoMap.healthyLegend}
              </span>
            </div>
          </div>
        </div>

        {mapView === 'geo' ? (
          <IndiaGeoMap
            items={geoItems}
            selectedStoreCode={sel?.store_code}
            regionFilter={spotRegion}
            onSelectRegion={setSpotRegion}
            onSelectItem={(item) => setSelectedCode(item.store_code)}
            timelineArcs={timelineArcs}
            dark={dark}
            locale={activeLocale}
          />
        ) : (
        <>
        {regions.length > 1 && (
          <div className="mb-3 flex flex-wrap items-center gap-1.5" role="group" aria-label={tr.common.regionLabel}>
            <button
              type="button"
              onClick={() => setSpotRegion(null)}
              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition-colors ${
                !spotRegion
                  ? 'border-cobalt bg-cobalt text-white'
                  : 'border-line bg-elevated/60 text-slate hover:text-ink'
              }`}
            >
              {tr.shell.allRegions} ({allStores.length})
            </button>
            {regions.map((r) => (
              <button
                key={r.region}
                type="button"
                onClick={() => setSpotRegion((prev) => (prev === r.region ? null : r.region))}
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition-colors ${
                  spotRegion === r.region
                    ? 'border-cobalt bg-cobalt text-white'
                    : 'border-line bg-elevated/60 text-slate hover:text-ink'
                }`}
              >
                {tr.regions[r.region] ?? r.region} ({r.stores})
              </button>
            ))}
          </div>
        )}

        <div className={`relative rounded-xl border border-line p-2 ${svgTheme.bg}`}>
          <svg viewBox="0 0 720 496" className="h-auto w-full select-none" role="img" aria-label="Store network health topology">
            <defs>
              <radialGradient id="radarBg" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor={svgTheme.gradAccent} stopOpacity="0.14" />
                <stop offset="65%" stopColor={svgTheme.gradMid} stopOpacity="0.45" />
                <stop offset="100%" stopColor={svgTheme.gradOuter} stopOpacity="0" />
              </radialGradient>
              <linearGradient id="radarCone" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor={svgTheme.gradAccent} stopOpacity="0.18" />
                <stop offset="100%" stopColor={svgTheme.coneEnd} stopOpacity="0" />
              </linearGradient>
            </defs>

            <circle cx={topology.cx} cy={topology.cy} r="224" fill="url(#radarBg)" />

            {[86, 142, 176, 210].map((r, idx) => (
              <circle
                key={r}
                cx={topology.cx}
                cy={topology.cy}
                r={r}
                fill="none"
                stroke={idx === 1 ? svgTheme.ringRisk : idx === 2 ? svgTheme.ringWatch : svgTheme.ringBase}
                strokeOpacity={idx === 1 ? 0.55 : idx === 2 ? 0.5 : 0.9}
                strokeWidth="1"
                strokeDasharray={idx === 0 ? 'none' : '3 5'}
              />
            ))}

            <text x={topology.cx} y={topology.cy - 145} textAnchor="middle" fill={svgTheme.labelRisk} fillOpacity="0.88" fontSize="8" fontWeight="700" letterSpacing="0.14em">
              {tr.bands.risk}
            </text>
            <text x={topology.cx} y={topology.cy - 213} textAnchor="middle" fill={svgTheme.labelMuted} fillOpacity="0.88" fontSize="8" fontWeight="700" letterSpacing="0.14em">
              {tr.bands.healthy}
            </text>

            <g className="radar-sweep" style={{ transformOrigin: `${topology.cx}px ${topology.cy}px` }}>
              <path
                d={`M${topology.cx} ${topology.cy} L${topology.cx} ${topology.cy - 216} A216 216 0 0 1 ${topology.cx + 128} ${topology.cy - 174} Z`}
                fill="url(#radarCone)"
              />
              <line
                x1={topology.cx}
                y1={topology.cy}
                x2={topology.cx}
                y2={topology.cy - 216}
                stroke={svgTheme.hubStroke}
                strokeOpacity="0.48"
                strokeWidth="1.4"
              />
            </g>

            {topology.hubNodes.map((hub) => (
              <g key={hub.region.region}>
                {!hub.isCenter && (
                  <line
                    x1={topology.cx}
                    y1={topology.cy}
                    x2={hub.hx}
                    y2={hub.hy}
                    stroke={svgTheme.gradAccent}
                    strokeOpacity="0.42"
                    strokeWidth="1.5"
                  />
                )}
                {hub.storeNodes.map(({ store, x, y }) => {
                  const active = sel?.store_code === store.store_code;
                  const meta = BAND_META[store.band];
                  const elevated = store.band !== 'healthy' || active;
                  return (
                    <g key={store.store_code}>
                      <line
                        x1={hub.hx}
                        y1={hub.hy}
                        x2={x}
                        y2={y}
                        stroke={elevated ? meta.stroke : svgTheme.ringBase}
                        strokeOpacity={active ? 0.95 : elevated ? 0.7 : 0.45}
                        strokeWidth={active ? 2 : 1.05}
                      />
                      {(store.band === 'risk' || store.signals > 0) && (
                        <line
                          x1={hub.hx}
                          y1={hub.hy}
                          x2={x}
                          y2={y}
                          stroke={meta.stroke}
                          strokeOpacity={0.75}
                          strokeWidth={1.5}
                          className="intro-flow"
                        />
                      )}
                    </g>
                  );
                })}

                {hub.healthyCluster && (
                  <g
                    role="button"
                    tabIndex={0}
                    data-testid="radar-healthy-cluster"
                    aria-label={`Expand ${hub.healthyCluster.count} healthy stores in ${hub.healthyCluster.region}`}
                    onClick={() => setSpotRegion(hub.healthyCluster!.region)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSpotRegion(hub.healthyCluster!.region);
                      }
                    }}
                    className="cursor-pointer outline-none"
                  >
                    <line
                      x1={hub.hx}
                      y1={hub.hy}
                      x2={hub.healthyCluster.x}
                      y2={hub.healthyCluster.y}
                      stroke={BAND_META.healthy.stroke}
                      strokeOpacity="0.45"
                      strokeDasharray="3 4"
                      strokeWidth="1.2"
                    />
                    <circle
                      cx={hub.healthyCluster.x}
                      cy={hub.healthyCluster.y}
                      r="14"
                      fill={BAND_META.healthy.fill}
                      fillOpacity="0.22"
                      stroke={BAND_META.healthy.stroke}
                      strokeWidth="1.4"
                    />
                    <text
                      x={hub.healthyCluster.x}
                      y={hub.healthyCluster.y + 3.5}
                      textAnchor="middle"
                      fill={svgTheme.labelInk}
                      fontSize="9"
                      fontWeight="800"
                    >
                      +{hub.healthyCluster.count}
                    </text>
                    <text
                      x={hub.healthyCluster.x}
                      y={hub.healthyCluster.y + 24}
                      textAnchor="middle"
                      fill={svgTheme.labelMuted}
                      fontSize="8.5"
                      fontWeight="600"
                    >
                      {tr.bands.healthy}
                    </text>
                  </g>
                )}

                {!hub.isCenter && (
                  <g
                    role="button"
                    tabIndex={0}
                    aria-label={`Focus ${hub.region.region} stores`}
                    onClick={() => setSpotRegion((prev) => (prev === hub.region.region ? null : hub.region.region))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSpotRegion((prev) => (prev === hub.region.region ? null : hub.region.region));
                      }
                    }}
                    className="cursor-pointer outline-none"
                  >
                    <circle cx={hub.hx} cy={hub.hy} r="14" fill={svgTheme.hubFill} stroke={svgTheme.hubStroke} strokeWidth="1.5" />
                    <text x={hub.hx} y={hub.hy + 3.5} textAnchor="middle" fill={svgTheme.labelInk} fontSize="9.5" fontWeight="800">
                      {hub.region.avg}
                    </text>
                    <text
                      x={hub.hx}
                      y={hub.hy - 20}
                      textAnchor="middle"
                      fill={svgTheme.regionLabel}
                      fontSize="9.5"
                      fontWeight="700"
                      letterSpacing="0.12em"
                    >
                      {hub.region.region.toUpperCase()}
                    </text>
                  </g>
                )}

                {hub.storeNodes.map(({ store, x, y, showLabel }) => {
                  const active = sel?.store_code === store.store_code;
                  const meta = BAND_META[store.band];
                  return (
                    <g
                      key={store.store_code}
                      onClick={() => setSelectedCode(store.store_code)}
                      role="button"
                      tabIndex={0}
                      aria-label={`Select ${store.store_name}, health ${store.score}`}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelectedCode(store.store_code);
                        }
                      }}
                      className="cursor-pointer outline-none"
                    >
                      {(active || store.band === 'risk') && (
                        <circle
                          cx={x}
                          cy={y}
                          r={active ? 16 : 12}
                          fill={meta.fill}
                          fillOpacity={active ? 0.25 : 0.16}
                          stroke={meta.stroke}
                          strokeOpacity={active ? 0.95 : 0.55}
                          strokeWidth={active ? 1.5 : 1}
                          className={store.band === 'risk' ? 'node-pulse' : ''}
                          style={store.band === 'risk' ? { transformOrigin: `${x}px ${y}px` } : undefined}
                        />
                      )}
                      <circle cx={x} cy={y} r={active ? 8 : 6} fill={meta.fill} stroke={svgTheme.gradOuter} strokeWidth="2" />
                      {showLabel && (
                        <text
                          x={x}
                          y={y + 18}
                          textAnchor="middle"
                          fill={active ? svgTheme.labelInk : svgTheme.labelMuted}
                          fontSize={active ? '10' : '9'}
                          fontWeight={active ? '800' : '600'}
                        >
                          {store.store_code}
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>
            ))}

            <circle cx={topology.cx} cy={topology.cy} r="24" fill={svgTheme.centerFill} stroke={svgTheme.hubStroke} strokeWidth="1.75" />
            <text x={topology.cx} y={topology.cy + 3.5} textAnchor="middle" fill="#FFFFFF" fontSize="9" fontWeight="800" letterSpacing="0.12em">
              {spotRegion ? spotRegion.slice(0, 6).toUpperCase() : 'RIVET'}
            </text>
          </svg>
        </div>
        </>
        )}
        <p className="mt-2.5 text-[12px] text-slate">
          {tr.radar.selectNodeHint}
        </p>
      </div>
      )}

      {/* Right: Interactive Selected Store Inspector */}
      <div className="panel flex min-w-0 flex-col justify-between p-5" aria-label={sel ? localizeStoreName(sel.store_name, activeLocale) : tr.radar.selectedStoreTelemetry}>
        {sel ? (
          <>
            <div>
              <div className="flex items-start justify-between gap-3 border-b border-line pb-4">
                <div className="min-w-0">
                  <div className="eyebrow text-cobalttext">{tr.radar.selectedStoreTelemetry}</div>
                  <h2 className="mt-1 text-[22px] font-extrabold leading-tight text-ink">
                    {localizeStoreName(sel.store_name, activeLocale)}
                  </h2>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-slate">
                    <span className="font-mono font-bold text-ink">{sel.store_code}</span>
                    <span>·</span>
                    <span>{tr.regions[sel.region] ?? sel.region}</span>
                    <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-wider ${BAND_META[sel.band].chip}`}>
                      {tr.bands[sel.band]}
                    </span>
                  </div>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <div className={`stat text-[30px] ${BAND_META[sel.band].text}`}>{sel.score}</div>
                  <span className="text-[10.5px] uppercase tracking-wider text-slate">{tr.radar.outOf100Health}</span>
                </div>
              </div>

              <dl className="mt-4 grid grid-cols-4 gap-2 text-center">
                {[
                  [tr.common.active, sel.active, sel.active > 0 ? 'text-ink' : 'text-slate'],
                  [tr.enums.severity.critical, sel.critical, sel.critical > 0 ? 'text-coraltext' : 'text-slate'],
                  [tr.common.signalsUnit, sel.signals, sel.signals > 0 ? 'text-violettext' : 'text-slate'],
                  [tr.common.overdue, sel.overdue, sel.overdue > 0 ? 'text-coraltext' : 'text-slate'],
                ].map(([label, val, cls]) => (
                  <div key={label as string} className="rounded-lg border border-line bg-elevated/55 py-2">
                    <dd className={`text-[18px] font-extrabold tabular-nums ${cls}`}>{val}</dd>
                    <dt className="text-[10.5px] font-semibold uppercase tracking-wider text-slate">{label}</dt>
                  </div>
                ))}
              </dl>

              <div className="mt-4">
                <div className="eyebrow mb-2">{tr.radar.scoreBreakdown}</div>
                <ul className="space-y-1.5 text-[12.5px]">
                  {selInc.length === 0 && <li className="text-slate">{tr.radar.noActive100}</li>}
                  {selInc.map((i) => (
                    <li key={i.id} className="flex justify-between border-b border-line/60 pb-1">
                      <span className="capitalize text-ink/90">{tr.enums.severity[i.severity as keyof typeof tr.enums.severity] ?? i.severity}</span>
                      <b className="text-coraltext">−{({ critical: 30, high: 15, medium: 7, low: 3 } as const)[i.severity]}</b>
                    </li>
                  ))}
                  {sel.signals > 0 && (
                    <li className="flex justify-between border-b border-line/60 pb-1">
                      <span>
                        {sel.signals} {tr.common.signalsUnit} × 5
                      </span>
                      <b className="text-coraltext">−{sel.signals * 5}</b>
                    </li>
                  )}
                  {sel.overdue > 0 && (
                    <li className="flex justify-between border-b border-line/60 pb-1">
                      <span>
                        {sel.overdue} {tr.common.overdueUnit} × 4
                      </span>
                      <b className="text-coraltext">−{sel.overdue * 4}</b>
                    </li>
                  )}
                </ul>
              </div>

              <div className="mt-4">
                <div className="eyebrow mb-2">{tpl(tr.radar.activeIncidentsCount, { count: selInc.length })}</div>
                {selInc.length === 0 ? (
                  <div className="flex items-center gap-2 rounded-lg border border-mint/35 bg-mint/10 px-3 py-2.5 text-[12.5px] text-teal">
                    <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
                    {tr.radar.noActiveAtStore}
                  </div>
                ) : (
                  <ul className="max-h-[210px] space-y-2 overflow-y-auto pr-1">
                    {selInc.map((i) => (
                      <li key={i.id}>
                        <Link
                          href={`/incidents/${i.id}`}
                          className="block rounded-lg border border-line bg-elevated/45 p-2.5 text-[12.5px] transition-colors hover:border-cobalt/60 hover:bg-elevated"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <SeverityBadge locale={activeLocale} severity={i.severity} />
                            <span className="font-bold text-ink">{getCategoryLabel(i.category, activeLocale) || categoryLabels[i.category] || i.category}</span>
                            {i.is_signal && (
                              <span className="rounded-full border border-violetaccent/40 bg-violetaccent/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-violettext">
                                {tr.incidents.signalBadge}
                              </span>
                            )}
                            <StatusPill locale={activeLocale} status={i.status} />
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate">
                            <span className="tabular-nums">
                              {i.observed_count} / {i.baseline_count.toFixed(1)} {tr.radar.vsBaseline} ·{' '}
                              <b className="text-ink">{i.anomaly_score.toFixed(1)}σ</b>
                            </span>
                            <span>{fmtDateTime(i.last_observed_at, activeLocale)}</span>
                          </div>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
              <Link href={`/incidents?store=${encodeURIComponent(sel.store_code)}`} className="btn-ghost !py-1.5 !text-[12px]">
                <Store className="h-3.5 w-3.5 text-cobalttext" aria-hidden />
                {tr.radar.viewAllStoreIncidents}
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
              </Link>
              {initialFocus && (
                <Link href={clearHref} className="btn-ghost !py-1.5 !text-[12px]">
                  <X className="h-3.5 w-3.5" aria-hidden />
                  {tr.radar.clearFocus}
                </Link>
              )}
            </div>
          </>
        ) : (
          <div className="grid h-full place-items-center text-[13px] text-slate">
            <div className="text-center">
              <ShieldAlert className="mx-auto h-6 w-6 text-slate" aria-hidden />
              <p className="mt-2">{tr.radar.selectNodeHint}</p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
