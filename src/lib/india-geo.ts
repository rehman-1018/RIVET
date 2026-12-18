/**
 * Google Maps–aligned Web Mercator (EPSG:3857) projection for India,
 * accurate Survey-of-India coastline & borders (including J&K and Ladakh),
 * clickable closed state polygons, district-level boundary meshes,
 * city arterial grids, and neighborhood-level Indian store coordinates on land.
 */

import {
  EXACT_INDIA_MAINLAND_PATH,
  EXACT_INDIA_STATE_BORDERS,
  EXACT_INDIA_STATE_POLYS,
} from './india-outline-vectors';

export const INDIA_VIEWBOX = { width: 620, height: 660 } as const;

const LON_MIN = 67.6;
const LON_MAX = 97.8;
const LAT_MIN = 6.2;
const LAT_MAX = 37.6;
const PAD = 24;

function deg2rad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/** True Web Mercator Y (Google Maps / OpenStreetMap EPSG:3857). */
function mercY(lat: number): number {
  const rad = deg2rad(Math.max(-85, Math.min(85, lat)));
  return Math.log(Math.tan(Math.PI / 4 + rad / 2));
}

const LON_MIN_R = deg2rad(LON_MIN);
const LON_MAX_R = deg2rad(LON_MAX);
const MERC_Y_MIN = mercY(LAT_MIN);
const MERC_Y_MAX = mercY(LAT_MAX);

const SPAN_X = LON_MAX_R - LON_MIN_R;
const SPAN_Y = MERC_Y_MAX - MERC_Y_MIN;
const DRAW_W = INDIA_VIEWBOX.width - PAD * 2;
const DRAW_H = INDIA_VIEWBOX.height - PAD * 2;
const MERC_SCALE = Math.min(DRAW_W / SPAN_X, DRAW_H / SPAN_Y);
const X_OFFSET = PAD + (DRAW_W - SPAN_X * MERC_SCALE) / 2;
const Y_OFFSET = PAD + (DRAW_H - SPAN_Y * MERC_SCALE) / 2;

export interface GeoPoint {
  lat: number;
  lon: number;
  city: string;
}

export interface ProjectedPoint {
  x: number;
  y: number;
}

export function projectIndia(lat: number, lon: number): ProjectedPoint {
  const x = X_OFFSET + (deg2rad(lon) - LON_MIN_R) * MERC_SCALE;
  const y = Y_OFFSET + (MERC_Y_MAX - mercY(lat)) * MERC_SCALE;
  return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
}

/** Exact Google Maps coordinate for New Delhi National Capital Territory. */
export const DELHI_CAPITOL_POINT = projectIndia(28.6139, 77.209);

const SRI_LANKA_SILHOUETTE: [number, number][] = [
  [9.82, 80.1], [9.35, 80.7], [8.55, 81.25], [7.65, 81.75], [6.65, 81.72], [5.95, 80.65],
  [6.15, 80.1], [6.95, 79.82], [8.1, 79.78], [9.1, 79.95], [9.65, 80.0],
];

const LAKSHADWEEP_ISLANDS: [number, number][] = [
  [11.15, 72.72], [10.82, 72.18], [10.56, 72.64], [10.07, 73.62], [8.29, 73.05],
];

const ANDAMAN_ISLANDS: [number, number][] = [
  [13.35, 92.95], [12.75, 92.82], [12.2, 92.78], [11.65, 92.73], [10.72, 92.52], [9.15, 92.78], [7.15, 93.82],
];

function coordsToSvgPath(pts: [number, number][], close = true): string {
  const projected = pts.map(([lat, lon]) => projectIndia(lat, lon));
  return (
    projected.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' ') + (close ? ' Z' : '')
  );
}

export const INDIA_MAINLAND_PATH = EXACT_INDIA_MAINLAND_PATH;
export const SRI_LANKA_PATH = coordsToSvgPath(SRI_LANKA_SILHOUETTE, true);
export const INDIA_ISLAND_POINTS = [...LAKSHADWEEP_ISLANDS, ...ANDAMAN_ISLANDS].map(([lat, lon]) =>
  projectIndia(lat, lon),
);

/** Exact state & UT internal boundary polylines calibrated 1:1 from India's political outline. */
export const INDIA_STATE_BORDERS: string[] = EXACT_INDIA_STATE_BORDERS;

export interface IndiaStateSpec {
  id: string;
  name: string;
  region: string;
  path: string;
  labelPoint: ProjectedPoint;
  camera: { cx: number; cy: number; zoom: number };
  districtBorders: string[];
}

function makeStateCamera(pts: [number, number][], maxZoom = 4.2): { cx: number; cy: number; zoom: number } {
  const projected = pts.map(([lat, lon]) => projectIndia(lat, lon));
  const xs = projected.map((p) => p.x);
  const ys = projected.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = Math.max(24, maxX - minX);
  const spanY = Math.max(24, maxY - minY);
  const zoom = Math.max(1.8, Math.min(maxZoom, Number(Math.min((INDIA_VIEWBOX.width * 0.62) / spanX, (INDIA_VIEWBOX.height * 0.62) / spanY).toFixed(2))));
  return { cx: Number(((minX + maxX) / 2).toFixed(1)), cy: Number(((minY + maxY) / 2).toFixed(1)), zoom };
}

function buildStateSpec(
  id: string,
  name: string,
  region: string,
  poly: [number, number][],
  labelCoord: [number, number],
  districtLines: [number, number][][],
  maxZoom = 4.2,
): IndiaStateSpec {
  return {
    id,
    name,
    region,
    path: EXACT_INDIA_STATE_POLYS[id] ?? coordsToSvgPath(poly, true),
    labelPoint: projectIndia(labelCoord[0], labelCoord[1]),
    camera: makeStateCamera(poly, maxZoom),
    districtBorders: districtLines.map((l) => coordsToSvgPath(l, false)),
  };
}

/** Interactive closed State Polygons with intra-state District boundaries. */
export const INDIA_STATES: IndiaStateSpec[] = [
  buildStateSpec(
    'JK_LADAKH',
    'Jammu & Kashmir & Ladakh',
    'North',
    [[35.9, 71.5], [37.1, 74.6], [35.8, 79.6], [34.4, 79.7], [32.4, 78.5], [32.45, 75.15], [33.8, 73.85], [35.2, 73.3]],
    [34.3, 76.2],
    [
      [[34.95, 74.3], [34.15, 75.6], [32.95, 76.25]],
      [[34.6, 74.0], [34.08, 74.8], [33.7, 75.3]],
      [[33.6, 74.2], [32.75, 74.85], [32.45, 75.4]],
      [[34.8, 76.2], [34.15, 77.6], [33.2, 78.6]],
    ],
    2.9,
  ),
  buildStateSpec(
    'PB_HR_HP',
    'Punjab, Haryana & Himachal',
    'North',
    [[32.45, 75.15], [32.95, 76.25], [32.35, 78.5], [31.35, 78.8], [30.45, 77.58], [29.8, 77.22], [28.48, 77.35], [27.95, 76.75], [29.15, 75.35], [30.1, 73.65], [31.75, 74.65]],
    [30.5, 76.3],
    [
      [[31.55, 75.0], [30.9, 75.85], [30.73, 76.78]],
      [[30.05, 73.7], [29.82, 75.85], [30.45, 77.58]],
      [[29.7, 75.5], [28.9, 76.6], [28.46, 77.03]],
      [[32.1, 76.3], [31.6, 77.1], [31.1, 77.2]],
    ],
    3.6,
  ),
  buildStateSpec(
    'DELHI',
    'Delhi NCR',
    'North',
    [[28.92, 76.9], [28.92, 77.55], [28.32, 77.55], [28.32, 76.9]],
    [28.61, 77.21],
    [
      [[28.88, 77.16], [28.64, 77.22], [28.48, 77.2]],
      [[28.62, 76.95], [28.61, 77.21], [28.58, 77.45]],
      [[28.74, 77.08], [28.56, 77.06], [28.44, 77.04]],
      [[28.72, 77.28], [28.58, 77.33], [28.46, 77.32]],
    ],
    5.6,
  ),
  buildStateSpec(
    'RAJASTHAN',
    'Rajasthan',
    'North',
    [[30.05, 73.7], [29.15, 75.35], [27.95, 76.75], [26.85, 77.85], [25.25, 76.8], [24.25, 75.4], [23.3, 74.4], [24.45, 71.05], [27.05, 69.48], [29.45, 72.65]],
    [26.8, 73.8],
    [
      [[28.0, 73.3], [26.9, 75.78], [26.4, 77.1]],
      [[27.0, 70.9], [26.3, 73.0], [25.3, 74.6], [24.6, 73.7]],
      [[29.1, 74.2], [27.6, 75.1], [25.2, 75.8]],
    ],
    3.0,
  ),
  buildStateSpec(
    'UP_UK',
    'Uttar Pradesh & Uttarakhand',
    'North',
    [[31.35, 78.8], [30.15, 80.95], [28.1, 81.1], [27.35, 84.15], [25.25, 83.9], [24.45, 83.45], [24.65, 81.25], [25.25, 78.5], [26.85, 77.85], [28.48, 77.35], [29.15, 77.1], [30.45, 77.58]],
    [27.2, 80.4],
    [
      [[30.32, 78.03], [29.4, 78.9], [28.98, 79.4]],
      [[28.98, 77.7], [28.1, 78.8], [26.85, 80.95], [25.43, 81.85]],
      [[27.8, 78.1], [26.45, 80.33], [25.32, 82.97]],
      [[27.2, 82.0], [26.75, 83.35], [25.8, 83.7]],
    ],
    3.1,
  ),
  buildStateSpec(
    'BIHAR_JH',
    'Bihar & Jharkhand',
    'East',
    [[27.35, 84.15], [26.45, 87.6], [25.15, 87.8], [24.05, 87.35], [22.15, 86.75], [23.15, 84.35], [24.45, 83.45], [25.25, 83.9]],
    [24.9, 85.4],
    [
      [[26.4, 84.5], [25.59, 85.14], [25.25, 87.0]],
      [[24.45, 83.6], [24.45, 85.5], [24.75, 87.1]],
      [[23.8, 84.5], [23.34, 85.31], [22.8, 86.2]],
    ],
    3.5,
  ),
  buildStateSpec(
    'WB',
    'West Bengal & Sikkim',
    'East',
    [[28.1, 88.55], [27.15, 88.85], [26.75, 89.1], [26.35, 88.7], [25.2, 88.85], [24.2, 88.75], [22.85, 89.0], [21.62, 88.25], [22.15, 86.75], [24.05, 87.35], [25.15, 87.8], [26.65, 88.1]],
    [23.6, 87.6],
    [
      [[26.72, 88.4], [25.85, 88.35], [24.9, 88.1]],
      [[23.9, 87.1], [23.2, 87.8], [22.57, 88.36], [22.1, 88.0]],
      [[22.6, 87.3], [22.4, 88.2], [22.0, 88.6]],
    ],
    3.4,
  ),
  buildStateSpec(
    'NORTHEAST',
    'Assam & Northeast',
    'East',
    [[26.75, 89.1], [27.85, 92.2], [29.3, 95.8], [27.8, 97.45], [25.5, 94.75], [22.0, 92.95], [23.0, 91.4], [24.8, 91.9], [25.25, 89.95], [26.28, 89.45]],
    [26.2, 92.9],
    [
      [[26.9, 91.75], [27.5, 95.0], [27.1, 96.45]],
      [[25.8, 90.3], [26.14, 91.74], [26.7, 94.2]],
      [[25.8, 93.8], [24.8, 93.9], [23.7, 92.7]],
    ],
    3.1,
  ),
  buildStateSpec(
    'GUJARAT',
    'Gujarat',
    'West',
    [[24.45, 71.05], [24.25, 73.3], [23.3, 74.4], [21.75, 74.35], [20.65, 72.88], [21.75, 72.42], [20.72, 71.0], [22.28, 69.02], [23.68, 68.2]],
    [22.8, 71.5],
    [
      [[23.8, 70.1], [23.02, 72.57], [22.3, 73.2], [21.17, 72.83]],
      [[22.9, 71.2], [22.3, 70.8], [21.5, 70.5]],
      [[23.4, 72.4], [22.4, 72.1], [21.7, 72.15]],
    ],
    3.5,
  ),
  buildStateSpec(
    'MP',
    'Madhya Pradesh',
    'Central',
    [[26.85, 77.85], [25.25, 78.5], [24.65, 81.25], [24.25, 82.65], [22.25, 80.55], [21.45, 78.1], [21.75, 74.35], [23.3, 74.4], [24.55, 76.6]],
    [23.3, 77.8],
    [
      [[26.22, 78.18], [24.8, 77.9], [23.26, 77.41], [22.72, 75.86]],
      [[24.5, 79.8], [23.18, 79.99], [22.0, 79.4]],
      [[23.8, 75.8], [22.72, 75.86], [21.9, 76.3]],
    ],
    3.3,
  ),
  buildStateSpec(
    'CG_OD',
    'Chhattisgarh & Odisha',
    'Central',
    [[24.25, 82.65], [24.45, 83.45], [23.15, 84.35], [22.15, 86.75], [21.52, 87.1], [19.35, 85.15], [17.85, 82.8], [18.55, 81.25], [19.85, 80.35], [22.25, 80.55]],
    [20.9, 83.3],
    [
      [[22.35, 83.85], [21.25, 81.63], [19.1, 82.0]],
      [[21.8, 84.1], [20.46, 85.88], [20.3, 85.82], [19.3, 84.8]],
      [[21.5, 82.1], [20.6, 83.5], [19.8, 85.8]],
    ],
    3.3,
  ),
  buildStateSpec(
    'MAHARASHTRA',
    'Maharashtra & Goa',
    'West',
    [[21.75, 74.35], [21.45, 78.1], [21.65, 79.85], [19.85, 80.35], [19.25, 78.1], [18.05, 77.3], [16.85, 74.65], [15.72, 73.68], [14.95, 74.08], [17.45, 73.15], [18.92, 72.81], [20.65, 72.88]],
    [19.5, 75.8],
    [
      [[20.0, 73.79], [19.08, 72.88], [18.52, 73.86], [17.7, 74.0]],
      [[20.9, 75.6], [19.88, 75.34], [18.4, 76.5]],
      [[21.15, 79.09], [20.7, 77.0], [19.9, 79.3]],
      [[19.23, 72.97], [18.9, 73.2], [18.2, 73.8]],
    ],
    3.2,
  ),
  buildStateSpec(
    'TELANGANA',
    'Telangana',
    'South',
    [[19.65, 79.6], [18.55, 81.25], [17.65, 80.9], [16.58, 79.35], [16.0, 78.65], [16.25, 77.35], [17.35, 77.5], [18.05, 77.3], [19.25, 78.1]],
    [17.9, 79.1],
    [
      [[18.8, 78.1], [17.95, 79.6], [17.39, 78.49], [16.7, 77.98]],
      [[18.4, 79.1], [17.49, 78.4], [17.1, 79.6]],
    ],
    4.2,
  ),
  buildStateSpec(
    'ANDHRA',
    'Andhra Pradesh',
    'South',
    [[19.35, 85.15], [18.55, 81.25], [17.65, 80.9], [16.58, 79.35], [16.0, 78.65], [16.25, 77.35], [15.35, 77.15], [14.2, 77.45], [13.15, 78.55], [13.52, 80.28], [15.4, 80.18], [17.05, 82.35]],
    [15.8, 79.7],
    [
      [[17.7, 83.3], [17.0, 81.8], [16.5, 80.64], [15.5, 80.0]],
      [[15.8, 78.0], [14.7, 78.8], [13.63, 79.42]],
    ],
    3.6,
  ),
  buildStateSpec(
    'KARNATAKA',
    'Karnataka',
    'South',
    [[18.05, 77.3], [17.35, 77.5], [16.25, 77.35], [15.35, 77.15], [14.2, 77.45], [13.15, 78.55], [12.72, 77.84], [11.82, 77.15], [11.42, 76.48], [12.75, 74.88], [14.95, 74.08], [15.72, 73.68], [16.85, 74.65]],
    [14.7, 76.1],
    [
      [[16.8, 75.7], [15.36, 75.12], [14.47, 75.92], [13.9, 75.5]],
      [[14.2, 76.4], [13.34, 77.1], [12.97, 77.59], [12.3, 76.64]],
      [[13.34, 74.74], [12.91, 75.7], [12.97, 77.59]],
    ],
    3.5,
  ),
  buildStateSpec(
    'KERALA',
    'Kerala',
    'South',
    [[12.75, 74.88], [11.75, 76.25], [11.42, 76.48], [10.78, 76.82], [9.85, 77.25], [8.62, 77.22], [8.08, 77.55], [9.15, 76.48], [10.8, 75.95]],
    [10.2, 76.4],
    [
      [[11.87, 75.4], [11.26, 75.78], [10.52, 76.21]],
      [[10.52, 76.21], [9.97, 76.3], [9.49, 76.33], [8.52, 76.94]],
    ],
    4.3,
  ),
  buildStateSpec(
    'TAMIL_NADU',
    'Tamil Nadu',
    'South',
    [[13.52, 80.28], [13.15, 78.55], [12.72, 77.84], [11.82, 77.15], [11.42, 76.48], [10.78, 76.82], [9.85, 77.25], [8.62, 77.22], [8.08, 77.55], [9.28, 79.32], [11.15, 79.88], [13.08, 80.29]],
    [11.0, 78.7],
    [
      [[13.1, 79.1], [12.92, 79.13], [12.68, 79.98]],
      [[12.2, 78.16], [11.66, 78.15], [11.02, 76.96]],
      [[11.66, 78.15], [10.79, 78.7], [9.93, 78.12], [8.71, 77.76]],
      [[12.97, 80.1], [13.08, 80.23], [12.78, 80.2]],
    ],
    3.8,
  ),
];

export const INDIA_STATE_LABELS: { name: string; lat: number; lon: number; minZoom: number }[] = [
  { name: 'Ladakh', lat: 34.4, lon: 77.6, minZoom: 1 },
  { name: 'J & K', lat: 33.7, lon: 74.9, minZoom: 1.4 },
  { name: 'Himachal', lat: 31.8, lon: 77.1, minZoom: 1.7 },
  { name: 'Punjab', lat: 31.0, lon: 75.4, minZoom: 1.7 },
  { name: 'Uttarakhand', lat: 30.1, lon: 79.1, minZoom: 1.7 },
  { name: 'Haryana', lat: 29.1, lon: 76.2, minZoom: 1.7 },
  { name: 'Rajasthan', lat: 26.8, lon: 73.8, minZoom: 1 },
  { name: 'Gujarat', lat: 22.8, lon: 71.5, minZoom: 1.1 },
  { name: 'Madhya Pradesh', lat: 23.5, lon: 78.2, minZoom: 1 },
  { name: 'Maharashtra', lat: 19.6, lon: 75.8, minZoom: 1 },
  { name: 'Goa', lat: 15.35, lon: 74.05, minZoom: 2.0 },
  { name: 'Uttar Pradesh', lat: 27.1, lon: 80.5, minZoom: 1 },
  { name: 'Bihar', lat: 25.7, lon: 85.6, minZoom: 1.3 },
  { name: 'Jharkhand', lat: 23.6, lon: 85.3, minZoom: 1.6 },
  { name: 'West Bengal', lat: 23.2, lon: 87.6, minZoom: 1.3 },
  { name: 'Sikkim', lat: 27.5, lon: 88.5, minZoom: 2.0 },
  { name: 'Odisha', lat: 20.5, lon: 84.4, minZoom: 1.2 },
  { name: 'Chhattisgarh', lat: 21.4, lon: 82.1, minZoom: 1.3 },
  { name: 'Telangana', lat: 17.9, lon: 79.1, minZoom: 1.3 },
  { name: 'Karnataka', lat: 14.8, lon: 75.9, minZoom: 1 },
  { name: 'Andhra Pradesh', lat: 15.8, lon: 79.8, minZoom: 1.2 },
  { name: 'Tamil Nadu', lat: 11.1, lon: 78.6, minZoom: 1 },
  { name: 'Kerala', lat: 10.2, lon: 76.4, minZoom: 1.4 },
  { name: 'Assam', lat: 26.2, lon: 92.6, minZoom: 1.3 },
  { name: 'Arunachal', lat: 28.0, lon: 94.6, minZoom: 1.7 },
  { name: 'Meghalaya', lat: 25.55, lon: 91.2, minZoom: 1.9 },
];

export const INDIA_HIGHWAY_CORRIDORS: string[] = [
  coordsToSvgPath([[28.61, 77.21], [26.91, 75.79], [23.02, 72.57], [19.08, 72.88], [18.52, 73.86], [12.97, 77.59], [13.08, 80.24]], false),
  coordsToSvgPath([[28.61, 77.21], [26.45, 80.33], [25.59, 85.14], [22.57, 88.36], [20.3, 85.82], [17.39, 78.49], [13.08, 80.24]], false),
  coordsToSvgPath([[28.61, 77.21], [23.26, 77.41], [21.15, 79.09], [17.39, 78.49], [12.97, 77.59]], false),
  coordsToSvgPath([[34.08, 74.8], [32.73, 74.86], [30.73, 76.78], [28.61, 77.21]], false),
  coordsToSvgPath([[22.57, 88.36], [26.73, 88.4], [26.14, 91.74]], false),
];

export const INDIA_NIGHT_LIGHT_HUBS: (ProjectedPoint & { r: number; intensity: number })[] = (
  [
    [34.08, 74.8, 13, 0.44], [32.73, 74.86, 12, 0.42], [30.73, 76.78, 16, 0.54],
    [28.61, 77.21, 30, 0.85], [26.91, 75.79, 17, 0.56], [26.85, 80.95, 19, 0.6],
    [25.59, 85.14, 15, 0.5], [22.57, 88.36, 25, 0.78], [26.14, 91.74, 14, 0.46],
    [23.02, 72.57, 22, 0.65], [21.17, 72.83, 15, 0.52], [19.08, 72.88, 26, 0.82],
    [18.52, 73.86, 19, 0.62], [22.72, 75.86, 15, 0.5], [23.26, 77.41, 15, 0.5],
    [21.15, 79.09, 15, 0.48], [17.39, 78.49, 24, 0.75], [12.97, 77.59, 25, 0.8],
    [13.08, 80.23, 22, 0.72], [9.97, 76.29, 14, 0.48], [11.02, 76.96, 14, 0.48],
    [20.3, 85.82, 14, 0.46], [21.25, 81.63, 13, 0.44],
  ] as [number, number, number, number][]
).map(([lat, lon, r, intensity]) => ({ ...projectIndia(lat, lon), r, intensity }));

/** Map canonical city name to closed interactive state polygon ID. */
const CITY_TO_STATE_ID: Record<string, string> = {
  Srinagar: 'JK_LADAKH',
  Jammu: 'JK_LADAKH',
  Leh: 'JK_LADAKH',
  Chandigarh: 'PB_HR_HP',
  Ludhiana: 'PB_HR_HP',
  Dehradun: 'UP_UK',
  Delhi: 'DELHI',
  Gurugram: 'DELHI',
  Noida: 'DELHI',
  Jaipur: 'RAJASTHAN',
  Lucknow: 'UP_UK',
  Kanpur: 'UP_UK',
  Patna: 'BIHAR_JH',
  Ranchi: 'BIHAR_JH',
  Kolkata: 'WB',
  Howrah: 'WB',
  Siliguri: 'WB',
  Guwahati: 'NORTHEAST',
  Ahmedabad: 'GUJARAT',
  Surat: 'GUJARAT',
  Bhopal: 'MP',
  Indore: 'MP',
  Ujjain: 'MP',
  Jabalpur: 'MP',
  Gwalior: 'MP',
  Raipur: 'CG_OD',
  Bhilai: 'CG_OD',
  Bhubaneswar: 'CG_OD',
  Mumbai: 'MAHARASHTRA',
  'Navi Mumbai': 'MAHARASHTRA',
  Thane: 'MAHARASHTRA',
  Pune: 'MAHARASHTRA',
  Nashik: 'MAHARASHTRA',
  Nagpur: 'MAHARASHTRA',
  Hyderabad: 'TELANGANA',
  Bengaluru: 'KARNATAKA',
  Kochi: 'KERALA',
  Chennai: 'TAMIL_NADU',
  Coimbatore: 'TAMIL_NADU',
  Madurai: 'TAMIL_NADU',
  Salem: 'TAMIL_NADU',
  Tiruchirappalli: 'TAMIL_NADU',
};

export function resolveStateIdForCity(city: string, region?: string): string {
  if (CITY_TO_STATE_ID[city]) return CITY_TO_STATE_ID[city];
  if (region === 'North') return 'DELHI';
  if (region === 'West') return 'MAHARASHTRA';
  if (region === 'East') return 'WB';
  if (region === 'Central') return 'MP';
  if (region === 'South') return 'KARNATAKA';
  return 'DELHI';
}

const CITY_COORDS: Record<string, GeoPoint> = {
  srinagar: { lat: 34.0837, lon: 74.7973, city: 'Srinagar' },
  jammu: { lat: 32.7266, lon: 74.857, city: 'Jammu' },
  leh: { lat: 34.1526, lon: 77.5771, city: 'Leh' },
  delhi: { lat: 28.6139, lon: 77.209, city: 'Delhi' },
  gurugram: { lat: 28.4595, lon: 77.0266, city: 'Gurugram' },
  noida: { lat: 28.5708, lon: 77.326, city: 'Noida' },
  jaipur: { lat: 26.9124, lon: 75.7873, city: 'Jaipur' },
  lucknow: { lat: 26.8467, lon: 80.9462, city: 'Lucknow' },
  kanpur: { lat: 26.4499, lon: 80.3319, city: 'Kanpur' },
  chandigarh: { lat: 30.7333, lon: 76.7794, city: 'Chandigarh' },
  ludhiana: { lat: 30.901, lon: 75.8573, city: 'Ludhiana' },
  dehradun: { lat: 30.3165, lon: 78.0322, city: 'Dehradun' },
  chennai: { lat: 13.0827, lon: 80.23, city: 'Chennai' },
  bengaluru: { lat: 12.9716, lon: 77.5946, city: 'Bengaluru' },
  hyderabad: { lat: 17.385, lon: 78.4867, city: 'Hyderabad' },
  kochi: { lat: 9.975, lon: 76.295, city: 'Kochi' },
  coimbatore: { lat: 11.0168, lon: 76.9558, city: 'Coimbatore' },
  madurai: { lat: 9.9252, lon: 78.1198, city: 'Madurai' },
  salem: { lat: 11.6643, lon: 78.146, city: 'Salem' },
  tiruchirappalli: { lat: 10.7905, lon: 78.7047, city: 'Tiruchirappalli' },
  mumbai: { lat: 19.076, lon: 72.8777, city: 'Mumbai' },
  'navi mumbai': { lat: 19.06, lon: 73.01, city: 'Navi Mumbai' },
  thane: { lat: 19.2183, lon: 72.9781, city: 'Thane' },
  pune: { lat: 18.5204, lon: 73.8567, city: 'Pune' },
  nashik: { lat: 19.9975, lon: 73.7898, city: 'Nashik' },
  ahmedabad: { lat: 23.0225, lon: 72.5714, city: 'Ahmedabad' },
  surat: { lat: 21.1702, lon: 72.8311, city: 'Surat' },
  nagpur: { lat: 21.1458, lon: 79.0882, city: 'Nagpur' },
  kolkata: { lat: 22.5726, lon: 88.3639, city: 'Kolkata' },
  howrah: { lat: 22.5958, lon: 88.2636, city: 'Howrah' },
  siliguri: { lat: 26.7271, lon: 88.3953, city: 'Siliguri' },
  bhubaneswar: { lat: 20.2961, lon: 85.8245, city: 'Bhubaneswar' },
  guwahati: { lat: 26.1445, lon: 91.7362, city: 'Guwahati' },
  patna: { lat: 25.5941, lon: 85.1376, city: 'Patna' },
  ranchi: { lat: 23.3441, lon: 85.3096, city: 'Ranchi' },
  bhopal: { lat: 23.2599, lon: 77.4126, city: 'Bhopal' },
  indore: { lat: 22.7196, lon: 75.8577, city: 'Indore' },
  ujjain: { lat: 23.1765, lon: 75.7885, city: 'Ujjain' },
  jabalpur: { lat: 23.1815, lon: 79.9864, city: 'Jabalpur' },
  gwalior: { lat: 26.2183, lon: 78.1828, city: 'Gwalior' },
  raipur: { lat: 21.2514, lon: 81.6296, city: 'Raipur' },
  bhilai: { lat: 21.1938, lon: 81.3509, city: 'Bhilai' },
};

const NEIGHBORHOOD_COORDS: [RegExp, GeoPoint][] = [
  [/velachery/i, { lat: 12.975, lon: 80.215, city: 'Chennai' }],
  [/adyar/i, { lat: 13.002, lon: 80.242, city: 'Chennai' }],
  [/anna\s*nagar/i, { lat: 13.085, lon: 80.208, city: 'Chennai' }],
  [/t\.?\s*nagar/i, { lat: 13.041, lon: 80.232, city: 'Chennai' }],
  [/mylapore/i, { lat: 13.033, lon: 80.248, city: 'Chennai' }],
  [/chennai.*north/i, { lat: 13.118, lon: 80.238, city: 'Chennai' }],
  [/chennai.*south/i, { lat: 12.948, lon: 80.195, city: 'Chennai' }],
  [/whitefield/i, { lat: 12.969, lon: 77.749, city: 'Bengaluru' }],
  [/indiranagar/i, { lat: 12.978, lon: 77.641, city: 'Bengaluru' }],
  [/jayanagar/i, { lat: 12.931, lon: 77.583, city: 'Bengaluru' }],
  [/bengaluru.*north/i, { lat: 13.038, lon: 77.595, city: 'Bengaluru' }],
  [/bengaluru.*south/i, { lat: 12.898, lon: 77.596, city: 'Bengaluru' }],
  [/kukatpally/i, { lat: 17.484, lon: 78.399, city: 'Hyderabad' }],
  [/hyderabad.*south/i, { lat: 17.345, lon: 78.485, city: 'Hyderabad' }],
  [/hyderabad.*north/i, { lat: 17.445, lon: 78.495, city: 'Hyderabad' }],
  [/borivali/i, { lat: 19.23, lon: 72.856, city: 'Mumbai' }],
  [/andheri/i, { lat: 19.119, lon: 72.848, city: 'Mumbai' }],
  [/powai/i, { lat: 19.117, lon: 72.905, city: 'Mumbai' }],
  [/dadar/i, { lat: 19.017, lon: 72.845, city: 'Mumbai' }],
  [/mumbai.*west/i, { lat: 19.11, lon: 72.84, city: 'Mumbai' }],
  [/mumbai.*north/i, { lat: 19.2, lon: 72.86, city: 'Mumbai' }],
  [/mumbai.*south/i, { lat: 18.96, lon: 72.83, city: 'Mumbai' }],
  [/lajpat\s*nagar/i, { lat: 28.567, lon: 77.243, city: 'Delhi' }],
  [/mayur\s*vihar/i, { lat: 28.609, lon: 77.294, city: 'Delhi' }],
  [/rohini/i, { lat: 28.738, lon: 77.113, city: 'Delhi' }],
  [/dwarka/i, { lat: 28.592, lon: 77.046, city: 'Delhi' }],
  [/viman\s*nagar/i, { lat: 18.567, lon: 73.914, city: 'Pune' }],
  [/baner/i, { lat: 18.559, lon: 73.779, city: 'Pune' }],
  [/kothrud/i, { lat: 18.507, lon: 73.807, city: 'Pune' }],
  [/gariahat/i, { lat: 22.517, lon: 88.365, city: 'Kolkata' }],
  [/behala/i, { lat: 22.501, lon: 88.318, city: 'Kolkata' }],
];

const CODE_PREFIX_CITY: Record<string, string> = {
  SGR: 'srinagar', JMU: 'jammu', LEH: 'leh', DEL: 'delhi', GGN: 'gurugram', NOI: 'noida',
  JAI: 'jaipur', LKO: 'lucknow', CHN: 'chennai', BLR: 'bengaluru', HYD: 'hyderabad', COK: 'kochi',
  MUM: 'mumbai', PUN: 'pune', AMD: 'ahmedabad', STV: 'surat', CCU: 'kolkata', BBI: 'bhubaneswar',
  GAU: 'guwahati', PAT: 'patna', BHO: 'bhopal', IDR: 'indore', NAG: 'nagpur',
};

const R5_STORE_CITY: Record<string, string> = {
  'ST-001JY': 'kolkata', 'ST-01XF3': 'nagpur', 'ST-0C5WT': 'madurai', 'ST-0PMPC': 'chandigarh',
  'ST-1WYQW': 'siliguri', 'ST-3QYG8': 'noida', 'ST-4O23E': 'chennai', 'ST-5DTIW': 'guwahati',
  'ST-5S4XI': 'jaipur', 'ST-63B8A': 'ranchi', 'ST-ALA1P': 'ludhiana', 'ST-ATCXB': 'salem',
  'ST-B1HRP': 'indore', 'ST-BIOWF': 'bhubaneswar', 'ST-BLYKN': 'hyderabad', 'ST-BWWKH': 'thane',
  'ST-C1BTY': 'coimbatore', 'ST-C6EO2': 'bengaluru', 'ST-D69EG': 'patna', 'ST-DK8JZ': 'chennai',
  'ST-DT45C': 'howrah', 'ST-DU79L': 'patna', 'ST-EKO62': 'mumbai', 'ST-EVSEI': 'navi mumbai',
  'ST-FAZ5R': 'indore', 'ST-FG0F3': 'delhi', 'ST-FNN4E': 'chennai', 'ST-FX7C5': 'delhi',
  'ST-H0PEI': 'kolkata', 'ST-IBZUA': 'nashik', 'ST-IL9V9': 'pune', 'ST-J3CVQ': 'delhi',
  'ST-JF6RC': 'jabalpur', 'ST-JGAH4': 'pune', 'ST-JSCIU': 'chennai', 'ST-KXEU6': 'coimbatore',
  'ST-L4ISR': 'delhi', 'ST-LRM7C': 'kanpur', 'ST-LRQT8': 'ahmedabad', 'ST-LZWVE': 'bhopal',
  'ST-M3B5V': 'ujjain', 'ST-M4Z0X': 'tiruchirappalli', 'ST-NH03L': 'bengaluru', 'ST-NL50I': 'indore',
  'ST-NPYQ5': 'gurugram', 'ST-NWRDO': 'pune', 'ST-QUO09': 'chennai', 'ST-R5E01': 'lucknow',
  'ST-RQ90E': 'mumbai', 'ST-RRI9Q': 'raipur', 'ST-SGF38': 'surat', 'ST-T4786': 'kochi',
  'ST-UGHH4': 'mumbai', 'ST-VQDPW': 'bhilai', 'ST-WBHS8': 'dehradun', 'ST-XAHPU': 'bhopal',
  'ST-YH5K1': 'mumbai', 'ST-ZBQIK': 'jaipur', 'ST-ZLR7H': 'gwalior', 'ST-ZX6E5': 'raipur',
};

const LOCALITY_TO_CITY: [RegExp, string][] = [
  [/srinagar|kashmir|lal chowk/i, 'srinagar'], [/jammu/i, 'jammu'], [/leh|ladakh/i, 'leh'],
  [/bengaluru|bangalore/i, 'bengaluru'], [/chennai/i, 'chennai'], [/hyderabad/i, 'hyderabad'],
  [/navi mumbai|vashi/i, 'navi mumbai'], [/thane|ghodbunder/i, 'thane'], [/mumbai/i, 'mumbai'],
  [/pune/i, 'pune'], [/kolkata/i, 'kolkata'], [/howrah|shibpur/i, 'howrah'], [/delhi/i, 'delhi'],
  [/gurugram|gurgaon|sohna road/i, 'gurugram'], [/noida|sector 18/i, 'noida'],
  [/chandigarh|sector 35/i, 'chandigarh'], [/jaipur|vaishali nagar|malviya nagar/i, 'jaipur'],
  [/lucknow|gomti nagar/i, 'lucknow'], [/kanpur|swaroop nagar/i, 'kanpur'],
  [/ludhiana|sarabha nagar/i, 'ludhiana'], [/dehradun|rajpur road/i, 'dehradun'],
  [/ahmedabad|satellite/i, 'ahmedabad'], [/surat|adajan/i, 'surat'], [/nashik|college road/i, 'nashik'],
  [/nagpur|dharampeth/i, 'nagpur'], [/indore|vijay nagar|bhawarkuan|palasia/i, 'indore'],
  [/bhopal|arera colony|mp nagar/i, 'bhopal'], [/jabalpur|napier town/i, 'jabalpur'],
  [/ujjain|freeganj/i, 'ujjain'], [/gwalior|city centre/i, 'gwalior'],
  [/raipur|telibandha|shankar nagar/i, 'raipur'], [/bhilai|nehru nagar/i, 'bhilai'],
  [/patna|kankarbagh|boring road/i, 'patna'], [/ranchi|lalpur/i, 'ranchi'],
  [/bhubaneswar|saheed nagar/i, 'bhubaneswar'], [/guwahati|gs road/i, 'guwahati'],
  [/siliguri|sevoke road/i, 'siliguri'], [/madurai|kk nagar/i, 'madurai'],
  [/coimbatore|gandhipuram|rs puram/i, 'coimbatore'], [/salem|fairlands/i, 'salem'],
  [/tiruchirappalli|trichy|thillai nagar/i, 'tiruchirappalli'], [/kochi|edappally/i, 'kochi'],
];

const REGION_FALLBACK: Record<string, GeoPoint> = {
  North: { lat: 28.6139, lon: 77.209, city: 'Delhi' },
  South: { lat: 13.08, lon: 78.48, city: 'South Region' },
  West: { lat: 19.8, lon: 73.6, city: 'West Region' },
  East: { lat: 23.8, lon: 86.4, city: 'East Region' },
  Central: { lat: 22.9, lon: 78.0, city: 'Central Region' },
};

export interface StoreGeoResolved extends ProjectedPoint {
  lat: number;
  lon: number;
  city: string;
}

export function resolveStoreGeo(store: {
  store_code: string;
  store_name?: string;
  region?: string;
}): StoreGeoResolved {
  const hay = `${store.store_name ?? ''} ${store.store_code}`;
  for (const [rx, pt] of NEIGHBORHOOD_COORDS) {
    if (rx.test(hay)) {
      return { ...pt, ...projectIndia(pt.lat, pt.lon) };
    }
  }
  const code = store.store_code.toUpperCase();
  const r5City = R5_STORE_CITY[code];
  if (r5City && CITY_COORDS[r5City]) {
    const pt = CITY_COORDS[r5City];
    return { ...pt, ...projectIndia(pt.lat, pt.lon) };
  }
  const prefix = code.split('-')[0];
  const prefixCity = CODE_PREFIX_CITY[prefix];
  if (prefixCity && CITY_COORDS[prefixCity]) {
    const pt = CITY_COORDS[prefixCity];
    return { ...pt, ...projectIndia(pt.lat, pt.lon) };
  }
  for (const [rx, cityKey] of LOCALITY_TO_CITY) {
    if (rx.test(hay) && CITY_COORDS[cityKey]) {
      const pt = CITY_COORDS[cityKey];
      return { ...pt, ...projectIndia(pt.lat, pt.lon) };
    }
  }
  const fb = (store.region && REGION_FALLBACK[store.region]) || REGION_FALLBACK.Central;
  return { ...fb, ...projectIndia(fb.lat, fb.lon) };
}

export const INDIA_REGION_CAMERA: Record<string, { cx: number; cy: number; zoom: number }> = {
  All: { cx: 310, cy: 330, zoom: 1.0 },
  North: { cx: 235, cy: 175, zoom: 2.0 },
  West: { cx: 165, cy: 365, zoom: 2.2 },
  Central: { cx: 255, cy: 325, zoom: 2.3 },
  East: { cx: 435, cy: 290, zoom: 2.1 },
  South: { cx: 245, cy: 505, zoom: 2.2 },
};

export const INDIA_REGION_VIEWBOX: Record<string, { x: number; y: number; w: number; h: number }> = {
  All: { x: 0, y: 0, w: 620, h: 660 },
  North: { x: 85, y: 12, w: 310, h: 315 },
  West: { x: 18, y: 230, w: 265, h: 270 },
  Central: { x: 125, y: 205, w: 255, h: 245 },
  East: { x: 295, y: 155, w: 295, h: 275 },
  South: { x: 115, y: 365, w: 265, h: 280 },
};

export const INDIA_GEOLOGICAL_ZONES: { id: string; path: string; kind: 'himalaya' | 'desert' | 'basin' | 'deccan' | 'ghats' | 'northeast' }[] = [
  {
    id: 'himalayan-alpine',
    kind: 'himalaya',
    path: coordsToSvgPath([
      [36.9, 73.1], [37.1, 74.6], [36.2, 76.4], [35.8, 79.8], [33.5, 79.0], [31.5, 78.8],
      [30.0, 81.0], [28.0, 88.2], [28.4, 97.2], [27.1, 95.5], [27.0, 91.5], [27.2, 88.0],
      [29.5, 79.8], [31.6, 76.5], [33.6, 74.2], [35.6, 73.2],
    ]),
  },
  {
    id: 'thar-aeolian',
    kind: 'desert',
    path: coordsToSvgPath([
      [29.2, 72.1], [28.2, 74.8], [26.8, 75.7], [24.7, 73.1], [24.4, 70.9], [25.6, 70.1], [27.9, 70.1],
    ]),
  },
  {
    id: 'indo-gangetic-alluvial',
    kind: 'basin',
    path: coordsToSvgPath([
      [32.1, 74.8], [30.6, 77.6], [28.9, 80.3], [27.5, 83.2], [26.7, 87.8], [24.6, 88.5],
      [22.4, 88.3], [23.6, 85.4], [24.9, 82.2], [26.2, 78.8], [28.2, 76.4], [30.2, 74.2],
    ]),
  },
  {
    id: 'deccan-basalt',
    kind: 'deccan',
    path: coordsToSvgPath([
      [22.5, 74.2], [22.8, 78.5], [21.4, 81.3], [19.1, 80.2], [16.8, 79.3], [14.8, 77.8],
      [14.2, 75.4], [16.5, 74.0], [19.4, 73.4], [21.2, 73.6],
    ]),
  },
  {
    id: 'western-ghats',
    kind: 'ghats',
    path: coordsToSvgPath([
      [20.2, 73.2], [18.2, 73.4], [15.4, 74.1], [12.8, 75.2], [9.8, 76.8], [8.5, 77.3],
      [9.4, 77.7], [12.4, 75.9], [15.2, 74.8], [18.5, 74.1], [20.5, 73.9],
    ]),
  },
  {
    id: 'eastern-ghats',
    kind: 'ghats',
    path: coordsToSvgPath([
      [19.9, 85.2], [18.1, 83.1], [16.3, 80.5], [13.9, 79.6], [12.2, 79.0],
      [12.9, 78.3], [15.8, 79.7], [17.8, 82.1], [19.6, 84.3],
    ]),
  },
  {
    id: 'northeast-fold-belt',
    kind: 'northeast',
    path: coordsToSvgPath([
      [27.8, 92.2], [28.4, 97.0], [26.8, 96.4], [24.2, 94.4], [22.6, 92.8], [24.9, 92.1], [25.8, 90.2], [26.7, 91.5],
    ]),
  },
];

export const INDIA_TERRAIN_RIDGES: string[] = [
  coordsToSvgPath([[35.8, 74.3], [34.9, 76.2], [33.8, 77.8], [32.7, 78.7]], false),
  coordsToSvgPath([[34.4, 74.2], [33.2, 75.8], [32.1, 77.3], [30.9, 79.1]], false),
  coordsToSvgPath([[29.8, 80.4], [28.6, 83.5], [27.9, 86.8], [27.7, 91.8], [28.5, 95.6]], false),
  coordsToSvgPath([[23.1, 74.6], [22.9, 77.8], [22.6, 80.8], [23.8, 83.4]], false),
  coordsToSvgPath([[21.5, 74.8], [21.3, 77.6], [21.6, 80.3]], false),
  coordsToSvgPath([[19.5, 73.6], [17.1, 73.9], [14.6, 74.7], [11.9, 76.2], [9.6, 77.1]], false),
];

export const INDIA_RIVERS: string[] = [
  coordsToSvgPath([[30.9, 78.9], [29.9, 78.2], [27.2, 79.9], [25.4, 81.8], [25.6, 85.1], [24.6, 87.9], [22.3, 88.2]], false),
  coordsToSvgPath([[31.0, 78.4], [30.4, 77.6], [28.61, 77.23], [27.2, 78.0], [25.4, 81.8]], false),
  coordsToSvgPath([[28.9, 95.3], [27.4, 94.8], [26.2, 91.7], [26.0, 89.9]], false),
  coordsToSvgPath([[22.7, 81.7], [23.1, 79.8], [22.2, 76.1], [21.7, 72.7]], false),
  coordsToSvgPath([[19.9, 73.7], [19.1, 77.3], [18.7, 79.5], [16.9, 82.1]], false),
  coordsToSvgPath([[17.9, 73.7], [16.7, 75.8], [16.2, 78.9], [16.1, 80.9]], false),
  coordsToSvgPath([[12.4, 75.8], [11.8, 77.7], [10.8, 78.7], [11.1, 79.85]], false),
  coordsToSvgPath([[34.1, 74.8], [34.2, 74.1], [32.9, 74.9], [32.4, 74.4]], false),
];

export interface NetworkArc {
  id: string;
  path: string;
  from: ProjectedPoint;
  to: ProjectedPoint;
  regionFrom: string;
  regionTo: string;
}

export function buildCurvedGeoArc(a: ProjectedPoint, b: ProjectedPoint, lift = 0.22): string {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx, dy) || 1;
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const nx = -dy / dist;
  const ny = dx / dist;
  const sign = ny < 0 ? 1 : -1;
  const offset = Math.min(72, dist * lift) * sign;
  const cx = Number((mx + nx * offset).toFixed(1));
  const cy = Number((my + ny * offset).toFixed(1));
  return `M${a.x} ${a.y} Q${cx} ${cy} ${b.x} ${b.y}`;
}

export interface SatelliteTileSpec {
  key: string;
  z: number;
  tx: number;
  ty: number;
  x: number;
  y: number;
  width: number;
  height: number;
  url: string;
}

/**
 * Generates exact Web-Mercator (EPSG:3857) satellite tile rectangles mapped onto INDIA_VIEWBOX
 * so high-resolution Earth imagery aligns sub-pixel with Survey-of-India borders and store pins.
 */
export function getVisibleSatelliteTiles(
  vbX: number,
  vbY: number,
  vbW: number,
  vbH: number,
  cameraZoom: number,
  mode: 'satellite' | 'street' = 'satellite',
): SatelliteTileSpec[] {
  const z = cameraZoom >= 5.2 ? 9 : cameraZoom >= 2.8 ? 7 : cameraZoom >= 1.55 ? 6 : 5;
  const n = Math.pow(2, z);

  // Inverse of projectIndia for bounding Lon & Lat of current viewBox
  const minLonRad = (vbX - X_OFFSET) / MERC_SCALE + LON_MIN_R;
  const maxLonRad = (vbX + vbW - X_OFFSET) / MERC_SCALE + LON_MIN_R;
  const minLon = (minLonRad * 180) / Math.PI;
  const maxLon = (maxLonRad * 180) / Math.PI;

  const topMercY = MERC_Y_MAX - (vbY - Y_OFFSET) / MERC_SCALE;
  const botMercY = MERC_Y_MAX - (vbY + vbH - Y_OFFSET) / MERC_SCALE;
  const topLat = ((2 * Math.atan(Math.exp(topMercY)) - Math.PI / 2) * 180) / Math.PI;
  const botLat = ((2 * Math.atan(Math.exp(botMercY)) - Math.PI / 2) * 180) / Math.PI;

  const lon2tileX = (lon: number) => Math.max(0, Math.min(n - 1, Math.floor(((lon + 180) / 360) * n)));
  const lat2tileY = (lat: number) => {
    const r = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
    return Math.max(0, Math.min(n - 1, Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)));
  };

  const txMin = lon2tileX(minLon);
  const txMax = lon2tileX(maxLon);
  const tyMin = lat2tileY(topLat);
  const tyMax = lat2tileY(botLat);

  const tiles: SatelliteTileSpec[] = [];
  for (let tx = txMin; tx <= txMax; tx++) {
    const lonL = (tx / n) * 360 - 180;
    const lonR = ((tx + 1) / n) * 360 - 180;
    const x0 = X_OFFSET + (deg2rad(lonL) - LON_MIN_R) * MERC_SCALE;
    const x1 = X_OFFSET + (deg2rad(lonR) - LON_MIN_R) * MERC_SCALE;
    for (let ty = tyMin; ty <= tyMax; ty++) {
      const nTop = Math.PI - (2 * Math.PI * ty) / n;
      const nBot = Math.PI - (2 * Math.PI * (ty + 1)) / n;
      const latT = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(nTop) - Math.exp(-nTop)));
      const latB = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(nBot) - Math.exp(-nBot)));
      const y0 = Y_OFFSET + (MERC_Y_MAX - mercY(latT)) * MERC_SCALE;
      const y1 = Y_OFFSET + (MERC_Y_MAX - mercY(latB)) * MERC_SCALE;
      const url =
        mode === 'satellite'
          ? `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${ty}/${tx}`
          : `https://tile.openstreetmap.org/${z}/${tx}/${ty}.png`;
      tiles.push({
        key: `${mode}-${z}-${tx}-${ty}`,
        z,
        tx,
        ty,
        x: Number(x0.toFixed(2)),
        y: Number(y0.toFixed(2)),
        width: Number((x1 - x0).toFixed(2)),
        height: Number((y1 - y0).toFixed(2)),
        url,
      });
    }
  }
  return tiles;
}
