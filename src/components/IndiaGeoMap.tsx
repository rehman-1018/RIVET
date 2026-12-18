'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import { Box, ChevronRight, Compass, Layers, MapPin, Minus, Plus, RotateCcw } from 'lucide-react';
import {
  DELHI_CAPITOL_POINT,
  INDIA_GEOLOGICAL_ZONES,
  INDIA_HIGHWAY_CORRIDORS,
  INDIA_ISLAND_POINTS,
  INDIA_MAINLAND_PATH,
  INDIA_NIGHT_LIGHT_HUBS,
  INDIA_REGION_CAMERA,
  INDIA_RIVERS,
  INDIA_STATES,
  INDIA_STATE_BORDERS,
  INDIA_STATE_LABELS,
  INDIA_TERRAIN_RIDGES,
  INDIA_VIEWBOX,
  SRI_LANKA_PATH,
  buildCurvedGeoArc,
  getVisibleSatelliteTiles,
  projectIndia,
  resolveStateIdForCity,
  resolveStoreGeo,
} from '@/lib/india-geo';
import { getTranslations, tpl, useRivetLocale, type RivetLocale } from '@/lib/i18n';
import {
  getGeoDrillUi,
  localizeCityName,
  localizeStateName,
  localizeStoreName,
} from '@/lib/i18n/localize-data';

export type GeoTone = 'critical' | 'attention' | 'healthy' | 'tracking';

export interface GeoMapItem {
  id: string;
  store_code: string;
  store_name: string;
  region: string;
  tone: GeoTone;
  headline: string;
  metricBadge: string;
  subline: string;
  href?: string;
}

export interface GeoTimelineArc {
  id: string;
  fromStoreCode: string;
  toStoreCode: string;
  tone?: GeoTone;
  active?: boolean;
}

interface CameraState {
  cx: number;
  cy: number;
  zoom: number;
}

export const INDIA_MAP_MIN_ZOOM = 1;
export const INDIA_MAP_MAX_ZOOM = 10;

export function clampCamera(cx: number, cy: number, zoomRaw: number): CameraState {
  const zoom = Math.max(INDIA_MAP_MIN_ZOOM, Math.min(INDIA_MAP_MAX_ZOOM, Number(zoomRaw.toFixed(2))));
  const vbW = INDIA_VIEWBOX.width / zoom;
  const vbH = INDIA_VIEWBOX.height / zoom;
  const minCx = vbW / 2;
  const maxCx = INDIA_VIEWBOX.width - vbW / 2;
  const minCy = vbH / 2;
  const maxCy = INDIA_VIEWBOX.height - vbH / 2;
  return {
    cx: minCx >= maxCx ? INDIA_VIEWBOX.width / 2 : Math.max(minCx, Math.min(maxCx, cx)),
    cy: minCy >= maxCy ? INDIA_VIEWBOX.height / 2 : Math.max(minCy, Math.min(maxCy, cy)),
    zoom,
  };
}

function clientToSvgWorld(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  vbX: number,
  vbY: number,
  vbW: number,
  vbH: number,
) {
  const scale = Math.min(rect.width / vbW, rect.height / vbH) || 1;
  const renderedW = vbW * scale;
  const renderedH = vbH * scale;
  const offsetX = (rect.width - renderedW) / 2;
  const offsetY = (rect.height - renderedH) / 2;
  return {
    worldX: vbX + (clientX - rect.left - offsetX) / scale,
    worldY: vbY + (clientY - rect.top - offsetY) / scale,
    scale,
  };
}

const TONE_COLOR = {
  dark: {
    critical: { fill: '#EF4444', stroke: '#FCA5A5', glow: 'rgba(239,68,68,0.34)' },
    attention: { fill: '#F59E0B', stroke: '#FDE68A', glow: 'rgba(245,158,11,0.3)' },
    healthy: { fill: '#22C55E', stroke: '#86EFAC', glow: 'rgba(34,197,94,0.28)' },
    tracking: { fill: '#3B82F6', stroke: '#93C5FD', glow: 'rgba(59,130,246,0.32)' },
  },
  light: {
    critical: { fill: '#DC2626', stroke: '#FFFFFF', glow: 'rgba(220,38,38,0.24)' },
    attention: { fill: '#D97706', stroke: '#FFFFFF', glow: 'rgba(217,119,6,0.24)' },
    healthy: { fill: '#15803D', stroke: '#FFFFFF', glow: 'rgba(21,128,61,0.2)' },
    tracking: { fill: '#2563EB', stroke: '#FFFFFF', glow: 'rgba(37,99,235,0.24)' },
  },
} as const;

const TONE_SEVERITY_ORDER: Record<GeoTone, number> = {
  critical: 3,
  attention: 2,
  tracking: 1,
  healthy: 0,
};

interface CityCluster {
  key: string;
  city: string;
  stateId: string;
  region: string;
  x: number;
  y: number;
  anchorX?: number;
  anchorY?: number;
  items: GeoMapItem[];
  lead: GeoMapItem;
  worstTone: GeoTone;
  showLabel: boolean;
}

const REGION_CORRIDOR_PAIRS: [string, string][] = [
  ['North', 'Central'],
  ['North', 'West'],
  ['West', 'Central'],
  ['Central', 'East'],
  ['West', 'South'],
  ['Central', 'South'],
  ['East', 'South'],
];

export function IndiaGeoMap({
  items,
  selectedStoreCode,
  selectedId,
  regionFilter,
  onSelectRegion,
  onSelectItem,
  dark = true,
  heightClass = 'min-h-[480px]',
  emptyMessage,
  locale: localeProp,
  timelineArcs,
}: {
  items: GeoMapItem[];
  selectedStoreCode?: string;
  selectedId?: string | null;
  regionFilter?: string | null;
  onSelectRegion?: (region: string | null) => void;
  onSelectItem: (item: GeoMapItem) => void;
  dark?: boolean;
  heightClass?: string;
  emptyMessage?: string;
  locale?: RivetLocale;
  timelineArcs?: GeoTimelineArc[];
}) {
  const hookLocale = useRivetLocale(localeProp ?? 'en');
  const activeLocale = localeProp ?? hookLocale;
  const tr = getTranslations(activeLocale);
  const drillUi = getGeoDrillUi(activeLocale);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const [internalRegion, setInternalRegion] = useState<string | null>(regionFilter ?? null);
  const activeRegion = regionFilter !== undefined ? regionFilter : internalRegion;

  const [selectedStateId, setSelectedStateId] = useState<string | null>(null);
  const [hoveredStateId, setHoveredStateId] = useState<string | null>(null);
  const [focusedCity, setFocusedCity] = useState<string | null>(null);

  const initialPreset = (activeRegion && INDIA_REGION_CAMERA[activeRegion]) || INDIA_REGION_CAMERA.All;
  const [camera, setCamera] = useState<CameraState>(initialPreset);
  const [mapStyle, setMapStyle] = useState<'satellite' | 'street'>('satellite');
  const [is3d, setIs3d] = useState(true);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [dragStart, setDragStart] = useState<{ mx: number; my: number; cx: number; cy: number } | null>(null);
  const useCss3dTilt = is3d && camera.zoom < 1.35 && !selectedStateId && !focusedCity;
  const tiltDeg = useCss3dTilt ? 18 : 0;

  const setRegion = useCallback(
    (r: string | null) => {
      setInternalRegion(r);
      setSelectedStateId(null);
      setFocusedCity(null);
      onSelectRegion?.(r);
      setCamera((r && INDIA_REGION_CAMERA[r]) || INDIA_REGION_CAMERA.All);
    },
    [onSelectRegion],
  );

  const selectState = useCallback(
    (stateId: string | null) => {
      setFocusedCity(null);
      setSelectedStateId(stateId);
      if (!stateId) {
        setCamera((activeRegion && INDIA_REGION_CAMERA[activeRegion]) || INDIA_REGION_CAMERA.All);
        return;
      }
      const st = INDIA_STATES.find((s) => s.id === stateId);
      if (st) {
        setCamera(clampCamera(st.camera.cx, st.camera.cy, st.camera.zoom));
      }
    },
    [activeRegion],
  );

  const openDistrictSpread = useCallback(
    (city: string, stateId: string, cx: number, cy: number) => {
      setSelectedStateId(stateId);
      setFocusedCity(city);
      setCamera(clampCamera(cx, cy, 6.2));
    },
    [],
  );

  const vbW = INDIA_VIEWBOX.width / camera.zoom;
  const vbH = INDIA_VIEWBOX.height / camera.zoom;
  const vbX = Math.max(0, Math.min(INDIA_VIEWBOX.width - vbW, camera.cx - vbW / 2));
  const vbY = Math.max(0, Math.min(INDIA_VIEWBOX.height - vbH, camera.cy - vbH / 2));
  const viewBox = `${vbX.toFixed(1)} ${vbY.toFixed(1)} ${vbW.toFixed(1)} ${vbH.toFixed(1)}`;
  const invScale = 1 / camera.zoom;
  const satTiles = useMemo(
    () => (mapStyle === 'satellite' ? getVisibleSatelliteTiles(vbX, vbY, vbW, vbH, camera.zoom, 'satellite') : []),
    [mapStyle, vbX, vbY, vbW, vbH, camera.zoom],
  );

  const stateCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const it of items) {
      const geo = resolveStoreGeo(it);
      const stId = resolveStateIdForCity(geo.city, it.region);
      counts.set(stId, (counts.get(stId) ?? 0) + 1);
    }
    return counts;
  }, [items]);

  const statesWithStores = useMemo(
    () => INDIA_STATES.filter((st) => (stateCounts.get(st.id) ?? 0) > 0),
    [stateCounts],
  );

  const visibleItems = useMemo(() => {
    let list = activeRegion ? items.filter((it) => it.region === activeRegion) : items;
    if (selectedStateId) {
      list = list.filter((it) => {
        const geo = resolveStoreGeo(it);
        return resolveStateIdForCity(geo.city, it.region) === selectedStateId;
      });
    }
    return list;
  }, [items, activeRegion, selectedStateId]);

  const regionCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const it of items) map.set(it.region, (map.get(it.region) ?? 0) + 1);
    return ['North', 'South', 'West', 'East', 'Central']
      .filter((r) => map.has(r))
      .map((r) => ({ region: r, count: map.get(r)! }));
  }, [items]);

  const selectedStateSpec = useMemo(
    () => (selectedStateId ? INDIA_STATES.find((s) => s.id === selectedStateId) ?? null : null),
    [selectedStateId],
  );

  const hoveredStateSpec = useMemo(
    () => (hoveredStateId ? INDIA_STATES.find((s) => s.id === hoveredStateId) ?? null : null),
    [hoveredStateId],
  );

  const clusters = useMemo<CityCluster[]>(() => {
    type ResolvedWithItem = { item: GeoMapItem; city: string; stateId: string; x: number; y: number; lat: number; lon: number };
    const byCity = new Map<string, { city: string; stateId: string; region: string; x: number; y: number; entries: ResolvedWithItem[] }>();

    for (const rawIt of visibleItems) {
      const safeTone: GeoTone = rawIt.tone && rawIt.tone in TONE_SEVERITY_ORDER ? rawIt.tone : 'tracking';
      const it = safeTone === rawIt.tone ? rawIt : { ...rawIt, tone: safeTone };
      const geo = resolveStoreGeo(it);
      const stateId = resolveStateIdForCity(geo.city, it.region);
      const bucket = byCity.get(geo.city) ?? {
        city: geo.city,
        stateId,
        region: it.region,
        x: geo.x,
        y: geo.y,
        entries: [],
      };
      bucket.entries.push({ item: it, city: geo.city, stateId, x: geo.x, y: geo.y, lat: geo.lat, lon: geo.lon });
      byCity.set(geo.city, bucket);
    }

    const raw: CityCluster[] = [];
    for (const [city, group] of byCity.entries()) {
      const sortedEntries = [...group.entries].sort(
        (a, b) =>
          TONE_SEVERITY_ORDER[b.item.tone] - TONE_SEVERITY_ORDER[a.item.tone] ||
          a.item.store_code.localeCompare(b.item.store_code),
      );
      const isDistrictOpen = focusedCity === city;
      // Keep district clusters grouped inside a State view so clicking opens & spreads the district cleanly;
      // also unpack immediately when region filter is active (South (16)) or zoomed way in or single-store city.
      const unpack =
        isDistrictOpen ||
        (Boolean(activeRegion) && !selectedStateId) ||
        camera.zoom >= 4.9 ||
        sortedEntries.length === 1;

      if (!unpack) {
        const sortedItems = sortedEntries.map((e) => e.item);
        raw.push({
          key: `city:${city}`,
          city,
          stateId: group.stateId,
          region: group.region,
          x: group.x,
          y: group.y,
          items: sortedItems,
          lead: sortedItems[0],
          worstTone: sortedItems[0].tone,
          showLabel: true,
        });
      } else if (isDistrictOpen && sortedEntries.length > 1) {
        // Level 3 District Opened: spread all district stores WIDELY around the opened district hub (strictly on land)
        const baseLon = sortedEntries[0].lon;
        const n = sortedEntries.length;
        const spreadR = Math.min(26, 13 + n * 1.6) * invScale;
        sortedEntries.forEach((e, idx) => {
          // East Coast (>79.5E) fans west/inland arc, West Coast (<74.5E) fans east/inland arc, inland uses full ring
          const startDeg = baseLon > 79.5 ? 105 : baseLon < 74.5 ? -75 : -90;
          const arcSpan = baseLon > 79.5 || baseLon < 74.5 ? 155 : 360;
          const t = n === 1 ? 0.5 : idx / (baseLon > 79.5 || baseLon < 74.5 ? Math.max(1, n - 1) : n);
          const ang = ((startDeg + t * arcSpan) * Math.PI) / 180;
          const lane = (idx % 2 === 0 ? 1 : 0.66) * spreadR;
          const sx = Number((group.x + Math.cos(ang) * lane).toFixed(1));
          const sy = Number((group.y + Math.sin(ang) * lane).toFixed(1));
          raw.push({
            key: `item:${e.item.id}`,
            city,
            stateId: e.stateId,
            region: e.item.region,
            x: sx,
            y: sy,
            anchorX: group.x,
            anchorY: group.y,
            items: [e.item],
            lead: e.item,
            worstTone: e.item.tone,
            showLabel: true,
          });
        });
      } else {
        // Exact real neighborhood land coordinates with tiny inland-only offset if colliding at exact point
        const byExactCoord = new Map<string, ResolvedWithItem[]>();
        for (const e of sortedEntries) {
          const k = `${e.x},${e.y}`;
          const arr = byExactCoord.get(k) ?? [];
          arr.push(e);
          byExactCoord.set(k, arr);
        }
        for (const coGroup of byExactCoord.values()) {
          coGroup.forEach((e, idx) => {
            let px = e.x;
            let py = e.y;
            if (coGroup.length > 1) {
              const step = 3.4 * invScale;
              const ring = idx === 0 ? 0 : step * (0.9 + Math.floor((idx - 1) / 5) * 0.65);
              const xBias = e.lon > 79.5 ? -step * 0.7 : e.lon < 74.5 ? step * 0.7 : 0;
              const ang = (idx * 2.39996) % (Math.PI * 2);
              px = Number((e.x + xBias + Math.cos(ang) * ring * 0.75).toFixed(1));
              py = Number((e.y + Math.sin(ang) * ring * 0.75).toFixed(1));
            }
            raw.push({
              key: `item:${e.item.id}`,
              city,
              stateId: e.stateId,
              region: e.item.region,
              x: px,
              y: py,
              items: [e.item],
              lead: e.item,
              worstTone: e.item.tone,
              showLabel: false,
            });
          });
        }
      }
    }

    const placedLabels: { x: number; y: number }[] = [];
    const sortedForLabels = [...raw].sort(
      (a, b) =>
        TONE_SEVERITY_ORDER[b.worstTone] - TONE_SEVERITY_ORDER[a.worstTone] || b.items.length - a.items.length,
    );
    const showSet = new Set<string>();
    const minDist = (focusedCity ? 12 : selectedStateId || activeRegion || camera.zoom >= 1.6 ? 22 : 34) * invScale;
    for (const c of sortedForLabels) {
      if (!focusedCity && c.items.length === 1 && !selectedStateId && !activeRegion && camera.zoom < 1.5) continue;
      if (!placedLabels.some((p) => Math.hypot(p.x - c.x, p.y - c.y) < minDist)) {
        placedLabels.push({ x: c.x, y: c.y });
        showSet.add(c.key);
      }
    }

    return raw.map((c) => ({ ...c, showLabel: c.showLabel || showSet.has(c.key) })).map((c) => ({
      ...c,
      showLabel: focusedCity === c.city ? true : showSet.has(c.key),
    }));
  }, [visibleItems, activeRegion, selectedStateId, focusedCity, camera.zoom, invScale]);

  const districtHub = useMemo(() => {
    if (!focusedCity) return null;
    const matched = visibleItems.find((it) => resolveStoreGeo(it).city === focusedCity);
    if (!matched) return null;
    return resolveStoreGeo(matched);
  }, [focusedCity, visibleItems]);

  const networkArcs = useMemo(() => {
    const arcs: { id: string; path: string; active: boolean; tone: GeoTone }[] = [];
    const coordByCode = new Map<string, { x: number; y: number; tone: GeoTone }>();
    const hubByRegion = new Map<string, { x: number; y: number; tone: GeoTone; count: number }>();

    for (const it of visibleItems) {
      const geo = resolveStoreGeo(it);
      coordByCode.set(it.store_code, { x: geo.x, y: geo.y, tone: it.tone });
      const prev = hubByRegion.get(it.region);
      if (!prev || TONE_SEVERITY_ORDER[it.tone] > TONE_SEVERITY_ORDER[prev.tone]) {
        hubByRegion.set(it.region, { x: geo.x, y: geo.y, tone: it.tone, count: (prev?.count ?? 0) + 1 });
      }
    }

    if (timelineArcs && timelineArcs.length > 0 && !focusedCity) {
      for (const a of timelineArcs) {
        const from = coordByCode.get(a.fromStoreCode);
        const to = coordByCode.get(a.toStoreCode);
        if (from && to && (from.x !== to.x || from.y !== to.y)) {
          arcs.push({
            id: a.id,
            path: buildCurvedGeoArc(from, to, 0.24),
            active: Boolean(a.active),
            tone: a.tone ?? from.tone,
          });
        }
      }
    } else if (!selectedStateId && !focusedCity) {
      for (const [rA, rB] of REGION_CORRIDOR_PAIRS) {
        const a = hubByRegion.get(rA);
        const b = hubByRegion.get(rB);
        if (a && b) {
          const isHot = a.tone === 'critical' || b.tone === 'critical';
          arcs.push({
            id: `corridor-${rA}-${rB}`,
            path: buildCurvedGeoArc(a, b, 0.2),
            active: isHot,
            tone: isHot ? 'critical' : 'tracking',
          });
        }
      }
    }

    return arcs;
  }, [visibleItems, timelineArcs, selectedStateId, focusedCity]);

  const zoomCentered = useCallback((factor: number) => {
    setCamera((prev) => {
      const nextZoom = prev.zoom * factor;
      if (nextZoom <= 1.08) return INDIA_REGION_CAMERA.All;
      return clampCamera(prev.cx, prev.cy, nextZoom);
    });
  }, []);

  const zoomAtPoint = useCallback(
    (clientX: number, clientY: number, factor: number) => {
      const svgEl = svgRef.current;
      if (!svgEl) {
        zoomCentered(factor);
        return;
      }
      const rect = svgEl.getBoundingClientRect();
      if (!rect.width || !rect.height) {
        zoomCentered(factor);
        return;
      }
      setCamera((prev) => {
        const curW = INDIA_VIEWBOX.width / prev.zoom;
        const curH = INDIA_VIEWBOX.height / prev.zoom;
        const curVbX = Math.max(0, Math.min(INDIA_VIEWBOX.width - curW, prev.cx - curW / 2));
        const curVbY = Math.max(0, Math.min(INDIA_VIEWBOX.height - curH, prev.cy - curH / 2));
        const { worldX, worldY } = clientToSvgWorld(clientX, clientY, rect, curVbX, curVbY, curW, curH);
        const fx = curW > 0 ? Math.max(0, Math.min(1, (worldX - curVbX) / curW)) : 0.5;
        const fy = curH > 0 ? Math.max(0, Math.min(1, (worldY - curVbY) / curH)) : 0.5;
        const nextZoom = Math.max(INDIA_MAP_MIN_ZOOM, Math.min(INDIA_MAP_MAX_ZOOM, prev.zoom * factor));
        if (nextZoom <= 1.04) return INDIA_REGION_CAMERA.All;
        const nextW = INDIA_VIEWBOX.width / nextZoom;
        const nextH = INDIA_VIEWBOX.height / nextZoom;
        const nextCx = worldX - (fx - 0.5) * nextW;
        const nextCy = worldY - (fy - 0.5) * nextH;
        return clampCamera(nextCx, nextCy, nextZoom);
      });
    },
    [zoomCentered],
  );

  const isSatellite = mapStyle === 'satellite';
  const mapTheme = dark
    ? {
        oceanGradStart: isSatellite ? '#255595' : '#0E335C',
        oceanGradEnd: isSatellite ? '#133262' : '#06152B',
        slabEdge: isSatellite ? '#142942' : '#0C294A',
        slabRim: isSatellite ? '#2B5B91' : '#1E5FA3',
        landFill: isSatellite ? 'url(#indiaSatelliteTerrain)' : 'url(#indiaTopographicDark)',
        neighborFill: isSatellite ? 'rgba(34, 48, 36, 0.72)' : 'rgba(14, 34, 62, 0.72)',
        coastStroke: isSatellite ? '#F8FAFC' : '#60A5FA',
        stateBorder: isSatellite ? 'rgba(255, 255, 255, 0.84)' : 'rgba(147, 197, 253, 0.56)',
        districtBorder: isSatellite ? 'rgba(255, 255, 255, 0.44)' : 'rgba(96, 165, 250, 0.46)',
        stateHighlightFill: isSatellite ? 'rgba(56, 189, 248, 0.22)' : 'rgba(59, 130, 246, 0.22)',
        stateHighlightStroke: '#38BDF8',
        stateText: isSatellite ? '#F8FAFC' : 'rgba(226, 232, 240, 0.76)',
        labelHalo: isSatellite ? '#0E1726' : '#040C1B',
        grid: isSatellite ? 'rgba(255, 255, 255, 0.05)' : 'rgba(101, 181, 255, 0.08)',
        cityStreet: 'rgba(255, 255, 255, 0.34)',
        highway: isSatellite ? 'rgba(250, 204, 21, 0.72)' : 'rgba(245, 158, 11, 0.52)',
        river: isSatellite ? 'rgba(56, 189, 248, 0.52)' : 'rgba(96, 165, 250, 0.58)',
        ridge: isSatellite ? 'rgba(226, 232, 240, 0.28)' : 'rgba(186, 230, 253, 0.26)',
        cityText: '#FFFFFF',
        cityMuted: '#F1F5F9',
        zones: {
          himalaya: 'rgba(226, 232, 240, 0.34)',
          desert: 'rgba(166, 132, 86, 0.48)',
          basin: 'rgba(54, 88, 46, 0.44)',
          deccan: 'rgba(108, 92, 66, 0.44)',
          ghats: 'rgba(38, 76, 36, 0.54)',
          northeast: 'rgba(42, 84, 44, 0.50)',
        },
      }
    : {
        oceanGradStart: isSatellite ? '#2A5DA1' : '#D9EEFF',
        oceanGradEnd: isSatellite ? '#173A6E' : '#9ECAEB',
        slabEdge: isSatellite ? '#16345C' : '#5E8AB8',
        slabRim: isSatellite ? '#2F68B2' : '#3B82F6',
        landFill: isSatellite ? 'url(#indiaSatelliteTerrain)' : '#FAF5E8',
        neighborFill: isSatellite ? 'rgba(45, 58, 44, 0.78)' : '#E5EAEF',
        coastStroke: isSatellite ? '#F8FAFC' : '#2563EB',
        stateBorder: isSatellite ? 'rgba(255, 255, 255, 0.86)' : 'rgba(71, 85, 105, 0.62)',
        districtBorder: isSatellite ? 'rgba(255, 255, 255, 0.46)' : 'rgba(37, 99, 235, 0.42)',
        stateHighlightFill: isSatellite ? 'rgba(56, 189, 248, 0.20)' : 'rgba(37, 99, 235, 0.14)',
        stateHighlightStroke: isSatellite ? '#38BDF8' : '#1D4ED8',
        stateText: isSatellite ? '#FFFFFF' : 'rgba(30, 41, 59, 0.72)',
        labelHalo: isSatellite ? '#0F172A' : '#FFFFFF',
        grid: isSatellite ? 'rgba(255, 255, 255, 0.05)' : 'rgba(33, 58, 70, 0.07)',
        cityStreet: isSatellite ? 'rgba(255, 255, 255, 0.36)' : 'rgba(100, 116, 139, 0.28)',
        highway: isSatellite ? 'rgba(250, 204, 21, 0.82)' : 'rgba(245, 158, 11, 0.82)',
        river: isSatellite ? 'rgba(56, 189, 248, 0.56)' : 'rgba(37, 99, 235, 0.66)',
        ridge: isSatellite ? 'rgba(226, 232, 240, 0.30)' : 'rgba(100, 116, 139, 0.25)',
        cityText: isSatellite ? '#FFFFFF' : '#0F172A',
        cityMuted: isSatellite ? '#F1F5F9' : '#1E293B',
        zones: {
          himalaya: 'rgba(226, 232, 240, 0.34)',
          desert: 'rgba(176, 140, 92, 0.46)',
          basin: 'rgba(56, 92, 48, 0.44)',
          deccan: 'rgba(112, 96, 68, 0.42)',
          ghats: 'rgba(38, 76, 36, 0.54)',
          northeast: 'rgba(42, 84, 44, 0.50)',
        },
      };

  const tones = dark ? TONE_COLOR.dark : TONE_COLOR.light;
  const activeCluster =
    clusters.find((c) => c.key === hoveredKey) ||
    clusters.find((c) =>
      c.items.some((it) => (selectedId && it.id === selectedId) || (selectedStoreCode && it.store_code === selectedStoreCode)),
    ) ||
    null;

  const globeCenter = projectIndia(22.5, 79.5);

  return (
    <div data-testid="india-geo-map" className="relative flex flex-col gap-2.5">
      {/* Top Bar: Regions + State Selector + Drill-Down Breadcrumb + Reset */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={tr.geoMap.geoHeading}>
          <button
            type="button"
            onClick={() => setRegion(null)}
            className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
              !activeRegion && !selectedStateId
                ? 'border-cobalt bg-cobalt text-white'
                : 'border-line bg-elevated/70 text-slate hover:text-ink'
            }`}
          >
            {tr.geoMap.allIndia} ({items.length})
          </button>
          {regionCounts.map((r) => (
            <button
              key={r.region}
              type="button"
              onClick={() => setRegion(activeRegion === r.region && !selectedStateId ? null : r.region)}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                activeRegion === r.region && !selectedStateId
                  ? 'border-cobalt bg-cobalt text-white'
                  : 'border-line bg-elevated/70 text-slate hover:text-ink'
              }`}
            >
              {tr.regions[r.region] ?? r.region} ({r.count})
            </button>
          ))}
          {statesWithStores.length > 0 && (
            <select
              aria-label={drillUi.selectState}
              data-testid="india-state-select"
              value={selectedStateId ?? ''}
              onChange={(e) => selectState(e.target.value || null)}
              className="field !min-h-[28px] !rounded-full !py-0.5 !pl-2.5 !pr-6 !text-[11px] font-semibold"
            >
              <option value="">{drillUi.selectState}</option>
              {statesWithStores.map((st) => (
                <option key={st.id} value={st.id}>
                  {localizeStateName(st.name, activeLocale)} ({stateCounts.get(st.id) ?? 0})
                </option>
              ))}
            </select>
          )}
        </div>

        {(focusedCity || selectedStateId || camera.zoom > 1.05 || activeRegion) && (
          <button
            type="button"
            onClick={() => setRegion(null)}
            className="text-[11px] font-semibold text-cobalttext hover:underline"
          >
            {tr.geoMap.resetView}
          </button>
        )}
      </div>

      {/* Interactive Drill-Down Breadcrumb (State -> District Wide Spread) */}
      {(selectedStateSpec || focusedCity) && (
        <nav
          aria-label="Geo drill-down"
          data-testid="india-geo-breadcrumb"
          className="flex flex-wrap items-center gap-1.5 rounded-lg border border-cobalt/35 bg-elevated/60 px-3 py-1.5 text-[11.5px]"
        >
          <button type="button" onClick={() => setRegion(null)} className="font-semibold text-cobalttext hover:underline">
            {tr.geoMap.allIndia}
          </button>
          {selectedStateSpec && (
            <>
              <ChevronRight className="h-3.5 w-3.5 text-slate" aria-hidden />
              <button
                type="button"
                onClick={() => selectState(selectedStateSpec.id)}
                className={`font-semibold ${focusedCity ? 'text-cobalttext hover:underline' : 'text-ink'}`}
              >
                {localizeStateName(selectedStateSpec.name, activeLocale)} ({stateCounts.get(selectedStateSpec.id) ?? 0})
              </button>
            </>
          )}
          {focusedCity && (
            <>
              <ChevronRight className="h-3.5 w-3.5 text-slate" aria-hidden />
              <span className="font-bold text-ink">
                {localizeCityName(focusedCity, activeLocale)} · {drillUi.districtWord}
              </span>
            </>
          )}
        </nav>
      )}

      {/* Interactive Google-Maps & Geological 3D India Canvas */}
      <div
        className={`relative overflow-hidden rounded-xl border border-line ${heightClass}`}
        style={{ background: `radial-gradient(circle at 50% 42%, ${mapTheme.oceanGradStart}, ${mapTheme.oceanGradEnd})` }}
      >
        {visibleItems.length === 0 ? (
          <div className="grid h-full min-h-[440px] place-items-center p-6 text-center text-[13px] text-slate">
            {emptyMessage ?? tr.geoMap.emptyStores}
          </div>
        ) : (
          <div
            className="h-full w-full"
            style={{
              transform: useCss3dTilt
                ? `perspective(1400px) rotateX(${tiltDeg}deg) scale(1.02)`
                : 'none',
              transformOrigin: '50% 52%',
              transition: dragStart ? 'none' : 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          >
          <svg
            ref={svgRef}
            viewBox={viewBox}
            className={`block h-full w-full select-none touch-none ${dragStart ? 'cursor-grabbing' : 'cursor-grab'}`}
            role="img"
            aria-label={tr.geoMap.geoHeading}
            onWheel={(e) => {
              e.preventDefault();
              zoomAtPoint(e.clientX, e.clientY, e.deltaY < 0 ? 1.24 : 1 / 1.24);
            }}
            onDoubleClick={(e) => {
              if ((e.target as Element).closest('[data-geo-pin]')) return;
              zoomAtPoint(e.clientX, e.clientY, 1.75);
            }}
            onPointerDown={(e) => {
              if ((e.target as Element).closest('[data-geo-pin]')) return;
              try {
                e.currentTarget.setPointerCapture?.(e.pointerId);
              } catch {
                /* synthetic event */
              }
              setDragStart({ mx: e.clientX, my: e.clientY, cx: camera.cx, cy: camera.cy });
            }}
            onPointerMove={(e) => {
              if (!dragStart) return;
              const rect = svgRef.current?.getBoundingClientRect();
              const wPx = rect?.width || 560;
              const hPx = rect?.height || 520;
              const scale = Math.min(wPx / vbW, hPx / vbH) || 1;
              const dx = (dragStart.mx - e.clientX) / scale;
              const dy = (dragStart.my - e.clientY) / scale;
              setCamera((prev) => clampCamera(dragStart.cx + dx, dragStart.cy + dy, prev.zoom));
            }}
            onPointerUp={(e) => {
              try {
                e.currentTarget.releasePointerCapture?.(e.pointerId);
              } catch {
                /* synthetic event */
              }
              setDragStart(null);
            }}
            onPointerCancel={() => setDragStart(null)}
            onPointerLeave={() => {
              if (!dragStart) setHoveredKey(null);
            }}
          >
            <defs>
              <linearGradient id="indiaSatelliteTerrain" x1="20%" y1="0%" x2="70%" y2="100%">
                <stop offset="0%" stopColor="#6D7A6C" />
                <stop offset="16%" stopColor="#3E5C35" />
                <stop offset="46%" stopColor="#5D593E" />
                <stop offset="76%" stopColor="#3D5934" />
                <stop offset="100%" stopColor="#2E4C29" />
              </linearGradient>
              <linearGradient id="indiaTopographicDark" x1="20%" y1="0%" x2="75%" y2="100%">
                <stop offset="0%" stopColor="#21466E" />
                <stop offset="45%" stopColor="#173454" />
                <stop offset="100%" stopColor="#102842" />
              </linearGradient>
              <linearGradient id="indiaTopSpecular" x1="15%" y1="0%" x2="85%" y2="100%">
                <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.14" />
                <stop offset="45%" stopColor="#FDE68A" stopOpacity="0.03" />
                <stop offset="100%" stopColor="#020617" stopOpacity="0.22" />
              </linearGradient>
              <radialGradient id="hudOrbitGlow" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.18" />
                <stop offset="70%" stopColor="#1D4ED8" stopOpacity="0.06" />
                <stop offset="100%" stopColor="#040A15" stopOpacity="0" />
              </radialGradient>
              <radialGradient id="cityNightLight" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#FEF08A" stopOpacity="0.88" />
                <stop offset="42%" stopColor="#F59E0B" stopOpacity="0.32" />
                <stop offset="100%" stopColor="#F59E0B" stopOpacity="0" />
              </radialGradient>
              <filter id="satReliefGrain" x="0%" y="0%" width="100%" height="100%">
                <feTurbulence type="fractalNoise" baseFrequency="0.036" numOctaves="4" seed="7" result="noise" />
                <feColorMatrix
                  type="matrix"
                  values="0.32 0 0 0 0.14   0 0.36 0 0 0.18   0 0 0.24 0 0.10   0 0 0 0.24 0"
                  in="noise"
                />
              </filter>
              <filter id="softGeoBlur" x="-15%" y="-15%" width="130%" height="130%">
                <feGaussianBlur stdDeviation="8" />
              </filter>
              <filter id="landShelfGlow" x="-12%" y="-12%" width="124%" height="124%">
                <feDropShadow dx="0" dy="4" stdDeviation="5.5" floodColor="#020617" floodOpacity="0.52" />
              </filter>
              <clipPath id="indiaLandClip">
                <path d={INDIA_MAINLAND_PATH} />
              </clipPath>
            </defs>

            {/* Orbital tactical backdrop rings */}
            {isSatellite && (
              <g pointerEvents="none">
                <circle cx={310} cy={330} r={290} fill="url(#hudOrbitGlow)" />
                {[175, 235, 290].map((r, i) => (
                  <circle
                    key={`hud-${r}`}
                    cx={310}
                    cy={330}
                    r={r}
                    fill="none"
                    stroke={dark ? '#38BDF8' : '#2563EB'}
                    strokeOpacity={0.12 - i * 0.025}
                    strokeWidth={0.85 * invScale}
                    strokeDasharray={i === 1 ? `${5 * invScale} ${6 * invScale}` : 'none'}
                  />
                ))}
              </g>
            )}

            {/* Graticule */}
            <g stroke={mapTheme.grid} strokeWidth={0.75 * invScale} pointerEvents="none">
              {[124, 248, 372, 496].map((x) => (
                <line key={`gx-${x}`} x1={x} y1={0} x2={x} y2={660} />
              ))}
              {[132, 264, 396, 528].map((y) => (
                <line key={`gy-${y}`} x1={0} y1={y} x2={620} y2={y} />
              ))}
            </g>

            {/* Sri Lanka 3D Extruded Context */}
            {is3d && (
              <path
                d={SRI_LANKA_PATH}
                transform={`translate(0, ${(4.5 * invScale).toFixed(2)})`}
                fill={mapTheme.slabEdge}
                opacity="0.7"
                pointerEvents="none"
              />
            )}
            <path
              d={SRI_LANKA_PATH}
              fill={mapTheme.neighborFill}
              stroke={mapTheme.stateBorder}
              strokeWidth={0.9 * invScale}
              pointerEvents="none"
            />

            {/* 3D Extruded Continental Relief Stack */}
            {is3d && (
              <g pointerEvents="none">
                <path
                  d={INDIA_MAINLAND_PATH}
                  transform={`translate(0, ${(11 * invScale).toFixed(2)})`}
                  fill="rgba(2, 6, 23, 0.42)"
                />
                <path
                  d={INDIA_MAINLAND_PATH}
                  transform={`translate(0, ${(7.2 * invScale).toFixed(2)})`}
                  fill={mapTheme.slabEdge}
                  stroke={mapTheme.slabRim}
                  strokeOpacity="0.45"
                  strokeWidth={1.2 * invScale}
                />
                <path
                  d={INDIA_MAINLAND_PATH}
                  transform={`translate(0, ${(3.6 * invScale).toFixed(2)})`}
                  fill={mapTheme.slabRim}
                  fillOpacity="0.55"
                />
              </g>
            )}

            {/* Outer Coastal Shelf */}
            <path
              d={INDIA_MAINLAND_PATH}
              fill="none"
              stroke={mapTheme.coastStroke}
              strokeOpacity={isSatellite ? '0.36' : '0.24'}
              strokeWidth={(isSatellite ? 5.5 : 4.0) * invScale}
              strokeLinejoin="round"
              pointerEvents="none"
            />

            {/* Crisp National Frontier Casing + Coastline */}
            {isSatellite && (
              <path
                d={INDIA_MAINLAND_PATH}
                fill="none"
                stroke="rgba(15, 23, 42, 0.72)"
                strokeWidth={3.1 * invScale}
                strokeLinejoin="round"
                pointerEvents="none"
              />
            )}

            {/* Base Mainland */}
            <path
              d={INDIA_MAINLAND_PATH}
              fill={mapTheme.landFill}
              stroke={mapTheme.coastStroke}
              strokeWidth={1.65 * invScale}
              strokeLinejoin="round"
              filter={(isSatellite || is3d) && camera.zoom < 1.4 && !selectedStateId && !focusedCity ? 'url(#landShelfGlow)' : undefined}
            />

            {/* Clipped Google Maps Satellite Imagery Tiles + Earth Relief + Interactive Borders */}
            <g clipPath="url(#indiaLandClip)">
              <path d={INDIA_MAINLAND_PATH} fill="url(#indiaTopSpecular)" pointerEvents="none" />
              <g filter={camera.zoom < 1.4 && !focusedCity ? 'url(#softGeoBlur)' : undefined} pointerEvents="none" opacity={selectedStateId ? 0.52 : 0.92}>
                {INDIA_GEOLOGICAL_ZONES.map((z) => (
                  <path key={z.id} d={z.path} fill={mapTheme.zones[z.kind]} />
                ))}
              </g>
              {isSatellite && camera.zoom < 1.4 && (
                <rect x="0" y="0" width="620" height="660" filter="url(#satReliefGrain)" pointerEvents="none" />
              )}
              {isSatellite && (
                <g pointerEvents="none">
                  {satTiles.map((tile) => (
                    <image
                      key={tile.key}
                      href={tile.url}
                      x={tile.x}
                      y={tile.y}
                      width={tile.width}
                      height={tile.height}
                      preserveAspectRatio="none"
                      opacity={0.86}
                    />
                  ))}
                </g>
              )}

              <g fill="none" stroke={mapTheme.ridge} strokeWidth={1.0 * invScale} strokeDasharray={`${3 * invScale} ${2.2 * invScale}`} strokeLinecap="round" pointerEvents="none">
                {INDIA_TERRAIN_RIDGES.map((d, idx) => (
                  <path key={`tr-${idx}`} d={d} />
                ))}
              </g>

              <g fill="none" stroke={mapTheme.river} strokeWidth={1.15 * invScale} strokeLinecap="round" strokeLinejoin="round" pointerEvents="none">
                {INDIA_RIVERS.map((d, idx) => (
                  <path key={`rv-${idx}`} d={d} />
                ))}
              </g>

              {isSatellite &&
                INDIA_NIGHT_LIGHT_HUBS.map((h, idx) => (
                  <circle
                    key={`nl-${idx}`}
                    cx={h.x}
                    cy={h.y}
                    r={h.r * invScale}
                    fill="url(#cityNightLight)"
                    opacity={dark ? h.intensity : h.intensity * 0.3}
                    pointerEvents="none"
                  />
                ))}

              <g fill="none" stroke={mapTheme.highway} strokeWidth={1.0 * invScale} strokeLinecap="round" pointerEvents="none">
                {INDIA_HIGHWAY_CORRIDORS.map((d, idx) => (
                  <path key={`hw-${idx}`} d={d} />
                ))}
              </g>

              {/* Interactive State Polygons — Click any State on the Map to Enlarge & Focus Only That State */}
              <g>
                {INDIA_STATES.map((st) => {
                  const isSel = selectedStateId === st.id;
                  const isHov = hoveredStateId === st.id;
                  const hasStores = (stateCounts.get(st.id) ?? 0) > 0;
                  const dimmed = Boolean(selectedStateId) && !isSel;
                  return (
                    <path
                      key={st.id}
                      d={st.path}
                      data-testid={`state-poly-${st.id}`}
                      fill={
                        isSel || isHov
                          ? mapTheme.stateHighlightFill
                          : dimmed
                            ? mapTheme.neighborFill
                            : 'transparent'
                      }
                      fillOpacity={dimmed ? 0.55 : 1}
                      stroke={isSel || isHov ? mapTheme.stateHighlightStroke : 'transparent'}
                      strokeWidth={(isSel ? 2.2 : 1.5) * invScale}
                      className={hasStores ? 'cursor-pointer transition-opacity' : 'cursor-default'}
                      onMouseEnter={() => {
                        if (hasStores) setHoveredStateId(st.id);
                      }}
                      onMouseLeave={() => setHoveredStateId((prev) => (prev === st.id ? null : prev))}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (hasStores) selectState(st.id);
                      }}
                    />
                  );
                })}
              </g>

              {/* Crisp Continuous India State & UT Border Lines (Halo + Foreground) */}
              {isSatellite && (
                <g
                  fill="none"
                  stroke="rgba(15, 23, 42, 0.55)"
                  strokeWidth={2.2 * invScale}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  pointerEvents="none"
                >
                  {INDIA_STATE_BORDERS.map((d, idx) => (
                    <path key={`st-halo-${idx}`} d={d} />
                  ))}
                </g>
              )}
              <g
                fill="none"
                stroke={mapTheme.stateBorder}
                strokeWidth={(isSatellite ? 1.15 : 1.05) * invScale}
                strokeLinejoin="round"
                strokeLinecap="round"
                pointerEvents="none"
              >
                {INDIA_STATE_BORDERS.map((d, idx) => (
                  <path key={`st-${idx}`} d={d} />
                ))}
              </g>

              {/* Crisp District Border Lines across India (Always Visible, Sharpening on Zoom/Drill-Down) */}
              <g
                fill="none"
                stroke={mapTheme.districtBorder}
                strokeWidth={(selectedStateSpec || camera.zoom >= 2.0 ? 0.95 : 0.65) * invScale}
                strokeOpacity={selectedStateSpec || camera.zoom >= 2.0 ? 0.85 : 0.48}
                strokeDasharray={`${1.8 * invScale} ${2.4 * invScale}`}
                pointerEvents="none"
              >
                {(selectedStateSpec ? selectedStateSpec.districtBorders : INDIA_STATES.flatMap((s) => s.districtBorders)).map((d, idx) => (
                  <path key={`dist-${idx}`} d={d} />
                ))}
              </g>

              {/* District / City Boundary Rings & Local Street Grid when a District is Opened */}
              {districtHub && (
                <g pointerEvents="none">
                  {[12, 22, 32].map((r, i) => (
                    <circle
                      key={`d-ring-${r}`}
                      cx={districtHub.x}
                      cy={districtHub.y}
                      r={r * invScale}
                      fill={i === 0 ? 'rgba(56, 189, 248, 0.08)' : 'none'}
                      stroke={i === 1 ? mapTheme.stateHighlightStroke : mapTheme.cityStreet}
                      strokeWidth={(i === 1 ? 1.25 : 0.8) * invScale}
                      strokeDasharray={i === 2 ? `${4 * invScale} ${3 * invScale}` : 'none'}
                    />
                  ))}
                  {[-28, -14, 0, 14, 28].map((offset) => (
                    <g key={`grid-${offset}`} stroke={mapTheme.cityStreet} strokeWidth={0.65 * invScale}>
                      <line
                        x1={districtHub.x - 34 * invScale}
                        y1={districtHub.y + offset * invScale}
                        x2={districtHub.x + 34 * invScale}
                        y2={districtHub.y + offset * invScale}
                      />
                      <line
                        x1={districtHub.x + offset * invScale}
                        y1={districtHub.y - 34 * invScale}
                        x2={districtHub.x + offset * invScale}
                        y2={districtHub.y + 34 * invScale}
                      />
                    </g>
                  ))}
                </g>
              )}

              {/* State Watermarks with Crisp Contrast Halo */}
              {!focusedCity && (
                <g pointerEvents="none">
                  {INDIA_STATE_LABELS.filter(
                    (st) =>
                      camera.zoom >= st.minZoom &&
                      (!selectedStateSpec || selectedStateSpec.name.toLowerCase().includes(st.name.toLowerCase())),
                  ).map((st) => {
                    const pt = projectIndia(st.lat, st.lon);
                    return (
                      <text
                        key={st.name}
                        x={pt.x}
                        y={pt.y}
                        textAnchor="middle"
                        fill={mapTheme.stateText}
                        stroke={mapTheme.labelHalo}
                        strokeWidth={2 * invScale}
                        style={{ paintOrder: 'stroke' }}
                        fontSize={7.0 * invScale}
                        fontWeight="700"
                        letterSpacing={0.85 * invScale}
                      >
                        {localizeStateName(st.name, activeLocale).toUpperCase()}
                      </text>
                    );
                  })}
                </g>
              )}

              {/* Google Maps New Delhi Landmark */}
              <g transform={`translate(${DELHI_CAPITOL_POINT.x}, ${DELHI_CAPITOL_POINT.y})`} pointerEvents="none">
                <circle
                  r={8.5 * invScale}
                  fill="none"
                  stroke={dark ? '#93C5FD' : '#1D4ED8'}
                  strokeOpacity="0.45"
                  strokeWidth={0.85 * invScale}
                  strokeDasharray={`${2.2 * invScale} ${1.8 * invScale}`}
                />
                <circle r={2.0 * invScale} fill="#FFFFFF" stroke={dark ? '#2563EB' : '#1E40AF'} strokeWidth={1.0 * invScale} />
                {!clusters.some((c) => c.city === 'Delhi' && c.showLabel) && (
                  <text
                    x={10 * invScale}
                    y={3 * invScale}
                    fill={mapTheme.cityText}
                    stroke={mapTheme.labelHalo}
                    strokeWidth={2.2 * invScale}
                    style={{ paintOrder: 'stroke' }}
                    opacity={0.85}
                    fontSize={7.4 * invScale}
                    fontWeight="700"
                  >
                    {localizeCityName('New Delhi', activeLocale)}
                  </text>
                )}
              </g>
            </g>

            {/* Islands */}
            {INDIA_ISLAND_POINTS.map((pt, idx) => (
              <circle
                key={`isl-${idx}`}
                cx={pt.x}
                cy={pt.y}
                r={2.2 * invScale}
                fill={mapTheme.landFill}
                stroke={mapTheme.coastStroke}
                strokeWidth={0.9 * invScale}
              />
            ))}

            {/* 3D Elevated Network & Timeline Arcs */}
            <g pointerEvents="none">
              {networkArcs.map((arc) => {
                const arcColor = arc.active ? tones[arc.tone].fill : '#60A5FA';
                return (
                  <g key={arc.id}>
                    {is3d && (
                      <path
                        d={arc.path}
                        transform={`translate(0, ${(6.5 * invScale).toFixed(2)})`}
                        fill="none"
                        stroke="rgba(2, 6, 23, 0.35)"
                        strokeWidth={(arc.active ? 2.2 : 1.1) * invScale}
                        strokeLinecap="round"
                      />
                    )}
                    <path
                      d={arc.path}
                      fill="none"
                      stroke={arcColor}
                      strokeOpacity={arc.active ? 0.88 : 0.32}
                      strokeWidth={(arc.active ? 2.0 : 1.1) * invScale}
                      strokeDasharray={`${4.5 * invScale} ${3 * invScale}`}
                      strokeLinecap="round"
                    />
                  </g>
                );
              })}
            </g>

            {/* Spread District Connector Spokes back to District Center */}
            <g pointerEvents="none">
              {clusters
                .filter((c) => c.anchorX !== undefined && c.anchorY !== undefined)
                .map((c) => (
                  <line
                    key={`spoke-${c.key}`}
                    x1={c.anchorX}
                    y1={c.anchorY}
                    x2={c.x}
                    y2={c.y}
                    stroke={tones[c.worstTone].fill}
                    strokeOpacity={0.55}
                    strokeWidth={1.1 * invScale}
                    strokeDasharray={`${3 * invScale} ${2.5 * invScale}`}
                  />
                ))}
            </g>

            {/* Store Pins / District Clusters */}
            {clusters.map((c) => {
              const col = tones[c.worstTone] ?? tones.tracking;
              const isCluster = c.items.length > 1;
              const isSelected = c.items.some(
                (it) => (selectedId && it.id === selectedId) || (selectedStoreCode && it.store_code === selectedStoreCode),
              );
              const isHovered = hoveredKey === c.key;
              const pinRadius = (isCluster ? 9.5 : isSelected ? 7.4 : 5.8) * invScale;
              const lift = is3d ? (isCluster ? 10 : isSelected ? 11 : 7.5) * invScale : 0;
              const pinY = c.y - lift;

              return (
                <g
                  key={c.key}
                  data-geo-pin="1"
                  data-testid={isCluster ? 'india-map-cluster' : 'india-map-pin'}
                  role="button"
                  tabIndex={0}
                  aria-label={
                    isCluster
                      ? `${localizeCityName(c.city, activeLocale)} (${c.items.length}) — ${tr.regions[c.region] ?? c.region}`
                      : `${localizeStoreName(c.lead.store_name, activeLocale)} (${c.lead.store_code}) — ${localizeCityName(c.city, activeLocale)} · ${c.lead.metricBadge}`
                  }
                  className="cursor-pointer outline-none"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectItem(c.lead);
                    if (isCluster) {
                      openDistrictSpread(c.city, c.stateId, c.x, c.y);
                    }
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onSelectItem(c.lead);
                    openDistrictSpread(c.city, c.stateId, c.x, c.y);
                  }}
                  onMouseEnter={() => setHoveredKey(c.key)}
                  onMouseLeave={() => setHoveredKey((prev) => (prev === c.key ? null : prev))}
                  onFocus={() => setHoveredKey(c.key)}
                  onBlur={() => setHoveredKey((prev) => (prev === c.key ? null : prev))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectItem(c.lead);
                      if (isCluster) {
                        openDistrictSpread(c.city, c.stateId, c.x, c.y);
                      }
                    }
                  }}
                >
                  <circle cx={c.x} cy={pinY} r={14 * invScale} fill="transparent" />

                  {/* Ground contact shadow & 3D beacon pillar */}
                  {is3d && (
                    <g className="pointer-events-none">
                      <ellipse
                        cx={c.x}
                        cy={c.y + 1.5 * invScale}
                        rx={(isCluster ? 8 : 5.6) * invScale}
                        ry={(isCluster ? 3.4 : 2.3) * invScale}
                        fill="rgba(2, 6, 23, 0.52)"
                      />
                      <line
                        x1={c.x}
                        y1={c.y}
                        x2={c.x}
                        y2={pinY}
                        stroke={col.fill}
                        strokeWidth={(isSelected || isCluster ? 2.6 : 2.0) * invScale}
                        strokeLinecap="round"
                      />
                      <line
                        x1={c.x}
                        y1={c.y}
                        x2={c.x}
                        y2={pinY}
                        stroke="#FFFFFF"
                        strokeOpacity="0.45"
                        strokeWidth={0.75 * invScale}
                        strokeLinecap="round"
                      />
                    </g>
                  )}

                  {(isSelected || c.worstTone === 'critical' || isHovered || isCluster) && (
                    <>
                      {isSatellite && (
                        <circle
                          cx={c.x}
                          cy={pinY}
                          r={(isSelected ? 17 : isCluster ? 14 : 12) * invScale}
                          fill={col.glow}
                          stroke={col.fill}
                          strokeWidth={0.75 * invScale}
                          strokeOpacity={0.48}
                          className="pointer-events-none"
                        />
                      )}
                      <circle
                        cx={c.x}
                        cy={pinY}
                        r={(isSelected ? 12 : 9.8) * invScale}
                        fill={col.glow}
                        stroke={col.fill}
                        strokeWidth={1.0 * invScale}
                        strokeOpacity={0.86}
                        className={c.worstTone === 'critical' ? 'node-pulse pointer-events-none' : 'pointer-events-none'}
                        style={c.worstTone === 'critical' ? { transformOrigin: `${c.x}px ${pinY}px` } : undefined}
                      />
                    </>
                  )}

                  {isCluster ? (
                    <>
                      <circle
                        cx={c.x}
                        cy={pinY}
                        r={pinRadius}
                        fill={col.fill}
                        stroke={col.stroke}
                        strokeWidth={1.55 * invScale}
                        className="pointer-events-none"
                      />
                      <text
                        x={c.x}
                        y={pinY + 3.1 * invScale}
                        textAnchor="middle"
                        fill="#FFFFFF"
                        fontSize={8.8 * invScale}
                        fontWeight="800"
                        className="pointer-events-none"
                      >
                        {c.items.length}
                      </text>
                      {c.showLabel && (
                        <text
                          x={c.x}
                          y={c.y + (is3d ? 10.5 * invScale : pinRadius + 10.2 * invScale)}
                          textAnchor="middle"
                          fill={mapTheme.cityText}
                          stroke={mapTheme.labelHalo}
                          strokeWidth={2.4 * invScale}
                          style={{ paintOrder: 'stroke' }}
                          fontSize={8.2 * invScale}
                          fontWeight="700"
                          className="pointer-events-none"
                        >
                          {localizeCityName(c.city, activeLocale)}
                        </text>
                      )}
                    </>
                  ) : (
                    <>
                      <path
                        d={`M ${c.x} ${pinY + 1.5 * invScale} L ${c.x - pinRadius * 0.72} ${pinY - pinRadius * 0.72} A ${pinRadius} ${pinRadius} 0 1 1 ${c.x + pinRadius * 0.72} ${pinY - pinRadius * 0.72} Z`}
                        fill={col.fill}
                        stroke={col.stroke}
                        strokeWidth={1.3 * invScale}
                        className="pointer-events-none"
                      />
                      <circle
                        cx={c.x - pinRadius * 0.14}
                        cy={pinY - pinRadius * 1.02}
                        r={pinRadius * 0.34}
                        fill="#FFFFFF"
                        className="pointer-events-none"
                      />
                      {(isSelected || isHovered || activeRegion || selectedStateId || focusedCity || camera.zoom >= 1.6) && (
                        <text
                          x={c.x}
                          y={c.y + 11.5 * invScale}
                          textAnchor="middle"
                          fill={isSelected ? mapTheme.cityText : mapTheme.cityMuted}
                          stroke={mapTheme.labelHalo}
                          strokeWidth={2.4 * invScale}
                          style={{ paintOrder: 'stroke' }}
                          fontSize={focusedCity ? 7.2 * invScale : 7.8 * invScale}
                          fontWeight={isSelected ? '800' : '600'}
                          className="pointer-events-none"
                        >
                          {focusedCity
                            ? `${c.lead.store_code} · ${localizeStoreName(c.lead.store_name.replace('Demo Mart ', ''), activeLocale)}`
                            : c.lead.store_code}
                        </text>
                      )}
                    </>
                  )}
                </g>
              );
            })}

            {/* Mini Earth Globe in Satellite Overview */}
            {isSatellite && !activeRegion && !selectedStateId && camera.zoom <= 1.1 && (
              <g pointerEvents="none" transform={`translate(${INDIA_VIEWBOX.width - 74}, ${INDIA_VIEWBOX.height - 134})`}>
                <circle cx="28" cy="28" r="24" fill="#0B1F44" stroke="#38BDF8" strokeOpacity="0.45" strokeWidth="1" />
                <ellipse cx="28" cy="28" rx="16" ry="24" fill="none" stroke="#38BDF8" strokeOpacity="0.22" strokeWidth="0.7" />
                <line x1="4" y1="28" x2="52" y2="28" stroke="#38BDF8" strokeOpacity="0.22" strokeWidth="0.7" />
                <circle cx="30" cy="25" r="4.5" fill="#38BDF8" fillOpacity="0.55" />
                <circle cx={Math.min(46, Math.max(12, globeCenter.x / 10))} cy={25} r="2" fill="#93C5FD" />
              </g>
            )}
          </svg>
          </div>
        )}

        {/* Top-Left HUD & 3D / Satellite / Street Toggles */}
        <div className="absolute left-3 top-3 flex flex-wrap items-center gap-2">
          <div className="pointer-events-none inline-flex items-center gap-1.5 rounded-lg border border-cobalt/40 bg-surface/85 px-2.5 py-1 text-[11px] font-semibold text-ink backdrop-blur-sm">
            <Compass className="h-3.5 w-3.5 text-cobalttext" aria-hidden />
            <span>
              {tr.geoMap.liveTracking} ·{' '}
              {focusedCity
                ? localizeCityName(focusedCity, activeLocale)
                : selectedStateSpec
                  ? localizeStateName(selectedStateSpec.name, activeLocale)
                  : activeRegion
                    ? tr.regions[activeRegion] ?? activeRegion
                    : tr.geoMap.allIndia}
            </span>
          </div>
          <div
            className="inline-flex rounded-lg border border-line bg-surface/90 p-0.5 text-[10.5px] font-semibold backdrop-blur-sm"
            role="group"
            aria-label={tr.geoMap.indiaGeoMap}
          >
            <button
              type="button"
              data-testid="india-map-3d-toggle"
              onClick={() => setIs3d((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 transition ${
                is3d ? 'bg-cobalt text-white' : 'text-slate hover:text-ink'
              }`}
            >
              <Box className="h-3 w-3" aria-hidden />
              {is3d ? '3D' : '2D'}
            </button>
            <button
              type="button"
              onClick={() => setMapStyle('satellite')}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 transition ${
                isSatellite ? 'bg-cobalt text-white' : 'text-slate hover:text-ink'
              }`}
            >
              <Layers className="h-3 w-3" aria-hidden />
              {tr.geoMap.satellite}
            </button>
            <button
              type="button"
              onClick={() => setMapStyle('street')}
              className={`rounded-md px-2 py-0.5 transition ${
                !isSatellite ? 'bg-cobalt text-white' : 'text-slate hover:text-ink'
              }`}
            >
              {tr.geoMap.streetMap}
            </button>
          </div>
        </div>

        {/* Floating InfoWindow / Hovered State Hint */}
        {hoveredStateSpec && !activeCluster && !selectedStateId && (
          <div className="pointer-events-none absolute left-3 top-12 rounded-xl border border-cobalt/45 bg-surface/90 px-3 py-1.5 text-[11px] text-ink shadow-card backdrop-blur-sm">
            <b>{localizeStateName(hoveredStateSpec.name, activeLocale)}</b> ({stateCounts.get(hoveredStateSpec.id) ?? 0}) ·{' '}
            <span className="text-slate">{drillUi.clickStateHint}</span>
          </div>
        )}

        {activeCluster && visibleItems.length > 0 && (
          <div
            data-testid="india-map-infowindow"
            className="pointer-events-none absolute left-3 top-12 max-w-[min(310px,calc(100%-96px))] rounded-xl border border-cobalt/50 bg-surface/90 px-3 py-2 text-[11.5px] shadow-lift backdrop-blur-sm"
          >
            <div className="flex items-center gap-1.5 font-bold text-ink">
              <MapPin className="h-3.5 w-3.5 shrink-0 text-cobalttext" aria-hidden />
              <span className="truncate">
                {activeCluster.items.length > 1
                  ? `${localizeCityName(activeCluster.city, activeLocale)} (${activeCluster.items.length})`
                  : localizeStoreName(activeCluster.lead.headline, activeLocale)}
              </span>
            </div>
            <div className="mt-0.5 truncate text-[10.5px] text-slate">
              {activeCluster.items.length > 1
                ? `${tpl(tr.geoMap.clickToInspectCity, { city: localizeCityName(activeCluster.city, activeLocale) })} · ${localizeStoreName(activeCluster.lead.store_name, activeLocale)}`
                : `${localizeCityName(activeCluster.city, activeLocale)} · ${tr.regions[activeCluster.lead.region] ?? activeCluster.lead.region} · ${activeCluster.lead.metricBadge}`}
            </div>
          </div>
        )}

        {/* Top-Right Compact Legend Pill */}
        <div className="pointer-events-none absolute right-3 top-3 hidden rounded-xl border border-line bg-surface/85 px-2.5 py-2 text-[10px] backdrop-blur-sm sm:block">
          <div className="mb-1 font-bold uppercase tracking-wider text-slate">{tr.geoMap.incidentStatus}</div>
          <div className="space-y-0.5 text-ink">
            <div className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#EF4444]" />{tr.geoMap.criticalP1}</div>
            <div className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#F59E0B]" />{tr.geoMap.highP2}</div>
            <div className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#22C55E]" />{tr.geoMap.resolved}</div>
            <div className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#3B82F6]" />{tr.geoMap.tracking}</div>
          </div>
        </div>

        {/* Bottom-Left Drill Hint */}
        {!focusedCity && !selectedStateId && (
          <div className="pointer-events-none absolute bottom-3 left-3 hidden rounded-lg border border-line bg-surface/80 px-2.5 py-1 text-[10.5px] text-slate backdrop-blur-sm md:block">
            {drillUi.clickStateHint}
          </div>
        )}

        {/* Bottom-Right Zoom & Reset Controls */}
        <div className="absolute bottom-3 right-3 flex flex-col items-center gap-1 rounded-xl border border-line bg-surface/90 p-1 shadow-card backdrop-blur-sm">
          <button
            type="button"
            onClick={() => zoomCentered(1.45)}
            disabled={camera.zoom >= INDIA_MAP_MAX_ZOOM}
            aria-label={tr.geoMap.zoomIn}
            className="grid h-7 w-7 place-items-center rounded-lg text-ink transition-colors hover:bg-elevated disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden />
          </button>
          <span
            data-testid="india-map-zoom-level"
            className="px-1 font-mono text-[9.5px] font-bold tabular-nums text-slate"
          >
            {camera.zoom.toFixed(1)}×
          </span>
          <button
            type="button"
            onClick={() => zoomCentered(1 / 1.45)}
            disabled={camera.zoom <= INDIA_MAP_MIN_ZOOM}
            aria-label={tr.geoMap.zoomOut}
            className="grid h-7 w-7 place-items-center rounded-lg text-ink transition-colors hover:bg-elevated disabled:opacity-40"
          >
            <Minus className="h-3.5 w-3.5" aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => setRegion(null)}
            aria-label={tr.geoMap.resetView}
            className="grid h-7 w-7 place-items-center rounded-lg text-slate transition-colors hover:bg-elevated hover:text-ink"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
      </div>
    </div>
  );
}
