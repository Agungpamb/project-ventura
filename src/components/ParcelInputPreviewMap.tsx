import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import L from '../lib/leafletSetup';
import {
  Map as MapIcon,
  Layers,
  RotateCw,
  Pin,
  PinOff,
  Maximize2,
  Minimize2,
  ChevronDown,
  ChevronUp,
  Crosshair,
  ZoomIn,
  ZoomOut,
  ArrowUp,
  Users,
  Satellite,
  Eye,
  EyeOff,
  Loader2,
  AlertCircle,
  ExternalLink,
  RefreshCw
} from 'lucide-react';
import { type LandRecord, type ProjectConfig } from '../types';
import { calculateGeometryArea } from '../lib/geoUtils';
import { isBangkinangProjectName } from '../lib/supabaseGeoStorage';
import {
  CogDriveGridLayer,
  type CogLayerMetadata
} from '../lib/cogDriveLayer';
import {
  getLocalAerialCogConfig,
  getLocalCustomDriveApiKey,
  subscribeAerialCogConfig,
  type AerialCogConfig
} from '../lib/aerialCogStorage';

interface LoadedGeoJSON {
  id: string;
  name: string;
  type: 'bidang' | 'jalur' | 'tower';
  data: any;
  visible?: boolean;
  isDefault?: boolean;
  fieldMapping?: any;
  projectId?: string;
}

interface ParcelInputPreviewMapProps {
  activeRecord: LandRecord;
  records: LandRecord[];
  loadedGeoJSONs?: LoadedGeoJSON[];
  accessToken?: string | null;
  activeProjectId?: string;
  activeProjectName?: string;
  activeProject?: ProjectConfig | null;
  onSelectNeighborRecord?: (record: LandRecord) => void;
}

interface AdjacentNeighborInfo {
  id: string;
  nobid: string;
  nama: string;
  desa: string;
  span: string;
  luas: string;
  kind: 'parcel' | 'road' | 'water';
  compassDir: string;
  screenDir: string;
  distanceMeters: number;
  centroid: { lat: number; lng: number };
  matchedRecord: LandRecord | null;
  feature: any;
}

// ============================================================================
// GEOSPATIAL & MATCHING HELPERS (aligned with PetaBidangTanah.tsx)
// ============================================================================
function findPropCaseInsensitive(props: any, keys: string[]): string {
  if (!props || typeof props !== 'object') return '';
  const propKeys = Object.keys(props);
  for (const k of keys) {
    const kLower = k.toLowerCase();
    const matchKey = propKeys.find(pk => pk.toLowerCase() === kLower);
    if (matchKey && props[matchKey] !== undefined && props[matchKey] !== null && String(props[matchKey]).trim() !== '') {
      return String(props[matchKey]).trim();
    }
  }
  for (const k of keys) {
    const kLower = k.toLowerCase();
    const matchKey = propKeys.find(pk => pk.toLowerCase().includes(kLower));
    if (matchKey && props[matchKey] !== undefined && props[matchKey] !== null && String(props[matchKey]).trim() !== '') {
      return String(props[matchKey]).trim();
    }
  }
  return '';
}

function normalizeDesa(v: string): string {
  return String(v || '')
    .toUpperCase()
    .replace(/^(DESA|KELURAHAN|KEL\.?|DS\.?)\s+/i, '')
    .replace(/[^A-Z0-9]/g, '');
}

function normalizeSpan(v: string): string {
  return String(v || '')
    .toUpperCase()
    .replace(/^SPAN\s+/i, '')
    .replace(/[^A-Z0-9]/g, '');
}

function normalizeNobid(v: string): string {
  const cleaned = String(v || '')
    .trim()
    .toUpperCase()
    .replace(/^(NO\.?\s*|BIDANG\s*|PERSIL\s*|NO:\s*)/i, '')
    .trim();
  // Strip leading zeros on numeric prefix ("007" -> "7", "007A" -> "7A")
  return cleaned.replace(/^0+(?=\d)/, '');
}

function wgs84ToWebMercator(lat: number, lng: number): { x: number; y: number } {
  const R = 6378137.0;
  const x = (lng * Math.PI * R) / 180.0;
  const clampedLat = Math.max(-85.051129, Math.min(85.051129, lat));
  const y = Math.log(Math.tan(((90.0 + clampedLat) * Math.PI) / 360.0)) * R;
  return { x, y };
}

function normalizeTowerToken(raw: any): { canonicalId: string; displayName: string; sortNum: number; suffix: string } | null {
  if (raw === undefined || raw === null) return null;
  const str = String(raw).trim();
  if (!str) return null;

  // Check if Gardu Induk (GI)
  if (/\bgi\b/i.test(str)) {
    const cleanGi = str.replace(/\s+/g, ' ').trim();
    const upperGi = cleanGi.toUpperCase();
    const isStartGi = /jelok|awal|start/i.test(upperGi);
    return {
      canonicalId: 'GI_' + upperGi.replace(/[^A-Z0-9]/g, ''),
      displayName: upperGi,
      sortNum: isStartGi ? 0 : 99999,
      suffix: ''
    };
  }

  // Match T.40, T02, T-15A, Tower 15A, TWR 1, BP 18, BP.19, KP 12, or plain number 40
  const m = str.match(/^(?:([a-zA-Z]{1,6})[\.\-_\s]*)?0*(\d+)([a-zA-Z]?)$/);
  if (m) {
    const rawPrefix = (m[1] || '').toUpperCase();
    // Reject non-tower labels like "DESA 1", "BIDANG 3", "RT 2", "RW 1", "BLOK 4"
    if (rawPrefix && /^(DESA|BIDANG|PERSIL|LUAS|BLOK|RT|RW|NO|FID|ID|NOMOR|NOMER)$/.test(rawPrefix)) {
      return null;
    }
    const numVal = parseInt(m[2], 10);
    const numStr = String(isNaN(numVal) ? 0 : numVal);
    const suffix = (m[3] || '').toUpperCase();
    const isGenericTowerPrefix = !rawPrefix || /^(T|TOWER|TWR|TPK|TAPAK|TW)$/.test(rawPrefix);
    const displayName = isGenericTowerPrefix ? `T.${numStr}${suffix}` : `${rawPrefix} ${numStr}${suffix}`;
    return {
      // Numeric canonical ID so "BP 18", "T.18", "BP.018", and "18" all unify reliably
      canonicalId: `N${numStr}${suffix}`,
      displayName,
      sortNum: numVal,
      suffix
    };
  }

  return null;
}

function parseSpanEndpoints(spanName: string): { canonicalId: string; displayName: string; sortNum: number; suffix: string }[] {
  if (!spanName) return [];
  let target = String(spanName).trim().replace(/^span\s+/i, '').trim();
  if (!target) return [];

  // If the string is a compound code like "PASIR SIALANG_BP 15 - BP 16_11" or "KEBONDALEM_T.43-T.44_18"
  // or "KEBONDALEM/T.43-T.44", isolate the segment that actually contains the span separator
  // so trailing parcel numbers ("_11", "_18") are NEVER mistaken for a third tower!
  const primarySepRegex = /\s*(?:[-–—]|s\.?\s*\/?\s*d\.?|sampai|\bto\b|\bke\b)\s*/i;
  if (primarySepRegex.test(target)) {
    if (target.includes('_') || target.includes('/')) {
      const segments = target.split(/[\/_]+/).map(s => s.trim()).filter(Boolean);
      const spanSeg = segments.find(seg => primarySepRegex.test(seg));
      if (spanSeg) {
        target = spanSeg;
      }
    }
    const parts = target.split(primarySepRegex).map(p => p.trim()).filter(Boolean);
    if (parts.length !== 2) return [];
    const t1 = normalizeTowerToken(parts[0]);
    const t2 = normalizeTowerToken(parts[1]);
    if (!t1 || !t2 || t1.canonicalId === t2.canonicalId) return [];
    return [t1, t2].sort((a, b) => {
      if (a.sortNum !== b.sortNum) return a.sortNum - b.sortNum;
      return a.suffix.localeCompare(b.suffix);
    });
  }

  // Fallback for standalone 2-part span separated by "/" or "_" (e.g. "BP 15 / BP 16" or "BP15_BP16")
  const altParts = target.split(/\s*[\/_]\s*/).map(p => p.trim()).filter(Boolean);
  if (altParts.length === 2) {
    const t1 = normalizeTowerToken(altParts[0]);
    const t2 = normalizeTowerToken(altParts[1]);
    if (t1 && t2 && t1.canonicalId !== t2.canonicalId) {
      return [t1, t2].sort((a, b) => {
        if (a.sortNum !== b.sortNum) return a.sortNum - b.sortNum;
        return a.suffix.localeCompare(b.suffix);
      });
    }
  }

  return [];
}

/**
 * Extracts clean display text for a span (e.g. "PASIR SIALANG_BP 15 - BP 16_11" -> "BP 15 - BP 16").
 */
function extractCleanSpanLabel(raw: string): string {
  const eps = parseSpanEndpoints(raw);
  if (eps.length === 2) {
    return `${eps[0].displayName} - ${eps[1].displayName}`;
  }
  return raw.trim();
}

/**
 * Canonicalizes any valid 2-endpoint span format into a uniform key so "BP 18 - BP 19",
 * "BP 18-19", "BP 18_BP 19", "BP 19 - BP 18", "T.18 - T.19", and "18-19" all produce "N18__N19".
 * Returns empty string if the input is NOT a real 2-endpoint span (e.g. corridor name "SUTT 150 kV ...").
 */
function canonicalizeStrictSpanKey(spanStr: string): string {
  if (!spanStr) return '';
  const eps = parseSpanEndpoints(spanStr);
  if (eps.length >= 2) {
    return `${eps[0].canonicalId}__${eps[eps.length - 1].canonicalId}`;
  }
  return '';
}

function canonicalizeSpanKey(spanStr: string): string {
  if (!spanStr) return '';
  const strict = canonicalizeStrictSpanKey(spanStr);
  if (strict) return strict;
  return normalizeSpan(spanStr);
}

/**
 * Extracts a genuine Span string from GeoJSON parcel properties without being fooled
 * by corridor name fields (like JALUR = "SUTT 150 kV ...") or single tower fields.
 */
function parseCompoundCodeParts(raw: string): { desa: string; spanRaw: string; spanKey: string; nobid: string } | null {
  const s = String(raw || '').trim();
  if (!s || (!s.includes('_') && !s.includes('/'))) return null;
  const segments = s.split(/[\/_]+/).map(seg => seg.trim()).filter(Boolean);
  if (segments.length < 3) return null;

  const spanIdx = segments.findIndex(seg => parseSpanEndpoints(seg).length === 2);
  if (spanIdx > 0 && spanIdx < segments.length - 1) {
    const desa = segments.slice(0, spanIdx).join(' ');
    const spanSeg = segments[spanIdx];
    const spanEps = parseSpanEndpoints(spanSeg);
    const nobid = segments[segments.length - 1];
    return {
      desa,
      spanRaw: `${spanEps[0].displayName} - ${spanEps[1].displayName}`,
      spanKey: `${spanEps[0].canonicalId}__${spanEps[1].canonicalId}`,
      nobid
    };
  }
  return null;
}

function buildCanonicalTripleKey(desa: string, spanKey: string, nobid: string): string {
  const d = normalizeDesa(desa);
  const n = normalizeNobid(nobid);
  if (!d || !spanKey || !n) return '';
  return `${d}__${spanKey}__${n}`;
}

function extractValidSpanFromFeatureProps(props: any, fm?: any): { spanRaw: string; spanKey: string } {
  if (!props || typeof props !== 'object') return { spanRaw: '', spanKey: '' };

  const candidates: string[] = [];
  const pushVal = (v: any) => {
    if (v === undefined || v === null) return;
    const s = String(v).trim();
    if (s && !candidates.includes(s)) candidates.push(s);
  };

  if (fm?.span) pushVal(props[fm.span]);
  const propKeys = Object.keys(props);
  const directKeys = ['span', 'no_span', 'span_tower', 'section', 'segmen', 'ruas'];
  for (const k of directKeys) {
    const exact = propKeys.find(pk => pk.toLowerCase() === k);
    if (exact) pushVal(props[exact]);
  }
  for (const k of directKeys) {
    const partial = propKeys.find(pk => pk.toLowerCase().includes(k));
    if (partial) pushVal(props[partial]);
  }

  // 1. First pass: accept any direct span property that parses into 2 valid tower endpoints
  for (const c of candidates) {
    const strictKey = canonicalizeStrictSpanKey(c);
    if (strictKey) return { spanRaw: extractCleanSpanLabel(c), spanKey: strictKey };
  }

  // 2. Second pass: check compound fields (ngene, driven, code, jalur, tower) for an embedded 2-endpoint span pattern
  const compoundKeys = ['ngene', 'driven', 'code', 'kode', 'jalur', 'tower'];
  for (const k of compoundKeys) {
    const matchKey = propKeys.find(pk => pk.toLowerCase() === k || pk.toLowerCase().includes(k));
    if (!matchKey) continue;
    const raw = String(props[matchKey] || '').trim();
    if (!raw) continue;
    // Direct check first (parseSpanEndpoints safely isolates "BP 15 - BP 16" inside "PASIR SIALANG_BP 15 - BP 16_11")
    const directStrict = canonicalizeStrictSpanKey(raw);
    if (directStrict) return { spanRaw: extractCleanSpanLabel(raw), spanKey: directStrict };
    // Try extracting embedded span like "BP 18 - BP 19" or "T.43-T.44"
    const m = raw.match(/((?:[A-Za-z]{1,6}[\.\s]*)?\d+[A-Za-z]?\s*(?:[-–—]|s\.?d\.?|to|ke)\s*(?:[A-Za-z]{1,6}[\.\s]*)?\d+[A-Za-z]?)/i);
    if (m?.[1]) {
      const embStrict = canonicalizeStrictSpanKey(m[1]);
      if (embStrict) return { spanRaw: extractCleanSpanLabel(m[1]), spanKey: embStrict };
    }
  }

  // No genuine 2-endpoint span found -> return empty so geometric tower-segment inference runs!
  return { spanRaw: '', spanKey: '' };
}

function extractTowerCandidateValues(props: any, layer?: LoadedGeoJSON): string[] {
  if (!props || typeof props !== 'object') return [];
  const candidates: string[] = [];
  const pushVal = (v: any) => {
    if (v === undefined || v === null) return;
    const s = String(v).trim();
    if (s && !candidates.includes(s)) candidates.push(s);
  };

  if (layer?.fieldMapping?.tower) {
    pushVal(props[layer.fieldMapping.tower]);
  }

  const propKeys = Object.keys(props);
  // 1. Explicit tower name/number attributes (exact match first, then substring match; NEVER tapak foundation size or desa!)
  const explicitKeys = [
    'towernumb',
    'tower_numb',
    'no_tower',
    'tower_no',
    'notower',
    'id_tower',
    'nomor_tower',
    'kode_tower',
    'tower_id',
    'tower',
    'twr'
  ];
  for (const k of explicitKeys) {
    const exact = propKeys.find(pk => pk.toLowerCase() === k);
    if (exact) pushVal(props[exact]);
  }
  for (const k of explicitKeys) {
    const partial = propKeys.find(pk => pk.toLowerCase().includes(k) && !/luas|tapak|jarak|tinggi/i.test(pk));
    if (partial) pushVal(props[partial]);
  }

  // 2. Number / label / name attributes
  const secondaryKeys = ['nomer', 'nomor', 'no_twr', 'no', 'kode', 'label', 'namobj', 'nama', 'name'];
  for (const k of secondaryKeys) {
    const exact = propKeys.find(pk => pk.toLowerCase() === k);
    if (exact) pushVal(props[exact]);
  }

  return candidates;
}

function extractFeatureTowerLabel(props: any, layer?: LoadedGeoJSON): string {
  const candidates = extractTowerCandidateValues(props, layer);
  // Prefer the first candidate that parses as a real tower identifier (e.g. T.1, T.02A, GI ...)
  for (const val of candidates) {
    const tok = normalizeTowerToken(val);
    if (tok) return tok.displayName;
  }
  return candidates[0] || '';
}

function alignDirectionWithHint(deg: number, hintDeg: number | null): number {
  const norm = ((deg % 360) + 360) % 360;
  if (hintDeg === null) return norm;
  const diff = Math.abs((((norm - hintDeg) % 360) + 540) % 360 - 180);
  return diff > 90 ? (norm + 180) % 360 : norm;
}

function angleDiffMod180(a: number, b: number): number {
  const d = Math.abs((((a - b) % 180) + 180) % 180);
  return Math.min(d, 180 - d);
}

function collectFeatureLngLatCoords(geometry: any): [number, number][] {
  const pts: [number, number][] = [];
  if (!geometry?.coordinates) return pts;
  const walk = (c: any) => {
    if (Array.isArray(c) && typeof c[0] === 'number' && typeof c[1] === 'number') {
      pts.push([Number(c[0]), Number(c[1])]);
    } else if (Array.isArray(c)) {
      for (const child of c) walk(child);
    }
  };
  walk(geometry.coordinates);
  return pts;
}

function getFeatureBBoxAndCentroid(pts: [number, number][]): {
  minLng: number;
  maxLng: number;
  minLat: number;
  maxLat: number;
  centroid: { lat: number; lng: number };
} | null {
  if (pts.length === 0) return null;
  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let sumLng = 0;
  let sumLat = 0;
  for (const [lng, lat] of pts) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    sumLng += lng;
    sumLat += lat;
  }
  return {
    minLng,
    maxLng,
    minLat,
    maxLat,
    centroid: { lat: sumLat / pts.length, lng: sumLng / pts.length }
  };
}

function pointToSegmentDistMeters(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function computePolygonMinDistanceMeters(
  ptsA: [number, number][],
  ptsB: [number, number][],
  refLat: number,
  refLng: number
): number {
  const cosLat = Math.cos((refLat * Math.PI) / 180);
  const mPerDegLng = 111320 * cosLat;
  const mPerDegLat = 110540;

  const samplePts = (pts: [number, number][], maxCount: number): { x: number; y: number }[] => {
    const step = Math.max(1, Math.floor(pts.length / maxCount));
    const out: { x: number; y: number }[] = [];
    for (let i = 0; i < pts.length; i += step) {
      out.push({
        x: (pts[i][0] - refLng) * mPerDegLng,
        y: (pts[i][1] - refLat) * mPerDegLat
      });
    }
    return out;
  };

  const a = samplePts(ptsA, 90);
  const b = samplePts(ptsB, 90);
  if (a.length === 0 || b.length === 0) return Infinity;

  let minDist = Infinity;

  // Check vertices of A against edges of B
  for (let i = 0; i < a.length; i++) {
    const p = a[i];
    for (let j = 0; j < b.length; j++) {
      const q1 = b[j];
      const q2 = b[(j + 1) % b.length];
      const d = pointToSegmentDistMeters(p.x, p.y, q1.x, q1.y, q2.x, q2.y);
      if (d < minDist) {
        minDist = d;
        if (minDist < 0.2) return minDist;
      }
    }
  }

  // Check vertices of B against edges of A
  for (let i = 0; i < b.length; i++) {
    const p = b[i];
    for (let j = 0; j < a.length; j++) {
      const q1 = a[j];
      const q2 = a[(j + 1) % a.length];
      const d = pointToSegmentDistMeters(p.x, p.y, q1.x, q1.y, q2.x, q2.y);
      if (d < minDist) {
        minDist = d;
        if (minDist < 0.2) return minDist;
      }
    }
  }

  return minDist;
}

function getCompassDirection(dEast: number, dNorth: number): string {
  const angle = ((Math.atan2(dEast, dNorth) * 180) / Math.PI + 360) % 360;
  if (angle >= 337.5 || angle < 22.5) return 'Utara';
  if (angle < 67.5) return 'Timur Laut';
  if (angle < 112.5) return 'Timur';
  if (angle < 157.5) return 'Tenggara';
  if (angle < 202.5) return 'Selatan';
  if (angle < 247.5) return 'Barat Daya';
  if (angle < 292.5) return 'Barat';
  return 'Barat Laut';
}

function getRotatedScreenDirection(dEast: number, dNorth: number, rotationCwDeg: number): string {
  // On screen before rotation: +x = East, +y = South (-dNorth)
  // After CSS rotate(rotationCwDeg):
  const rad = (rotationCwDeg * Math.PI) / 180;
  const sx = dEast;
  const sy = -dNorth;
  const rx = sx * Math.cos(rad) - sy * Math.sin(rad);
  const ry = sx * Math.sin(rad) + sy * Math.cos(rad);
  if (Math.abs(rx) >= Math.abs(ry)) {
    return rx >= 0 ? 'Kanan' : 'Kiri';
  }
  return ry >= 0 ? 'Bawah' : 'Atas';
}

const PIN_STORAGE_KEY = 'ventura_form_input_map_pinned';

export default function ParcelInputPreviewMap({
  activeRecord,
  records,
  loadedGeoJSONs = [],
  accessToken = null,
  activeProjectId,
  activeProjectName,
  activeProject,
  onSelectNeighborRecord
}: ParcelInputPreviewMapProps) {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseTileLayerRef = useRef<L.TileLayer | null>(null);
  const cogLayerRef = useRef<CogDriveGridLayer | null>(null);
  const overlayGroupRef = useRef<L.LayerGroup | null>(null);
  const selectedHighlightRef = useRef<L.Layer | null>(null);
  const lastAutoZoomKeyRef = useRef<string>('');

  // UI states
  const [isExpanded, setIsExpanded] = useState<boolean>(true);
  const [isPinned, setIsPinned] = useState<boolean>(() => {
    try {
      return localStorage.getItem(PIN_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [isFullPage, setIsFullPage] = useState<boolean>(false);
  const [baseMapType, setBaseMapType] = useState<'satellite' | 'hybrid' | 'osm'>('satellite');
  const [autoRotateEnabled, setAutoRotateEnabled] = useState<boolean>(true);
  const [flip180, setFlip180] = useState<boolean>(false);
  const [selectedNeighborPopup, setSelectedNeighborPopup] = useState<AdjacentNeighborInfo | null>(null);
  const [showBoundaryFill, setShowBoundaryFill] = useState<boolean>(false);

  // Aerial COG state (synced per project, same storage as PetaBidangTanah & InteractiveMap)
  const cogProjectKey = activeProjectId || activeProjectName || 'default';
  const [cogConfig, setCogConfig] = useState<AerialCogConfig | null>(() => getLocalAerialCogConfig(cogProjectKey));
  const [customDriveApiKey, setCustomDriveApiKey] = useState<string>(() => getLocalCustomDriveApiKey());
  const [cogEnabled, setCogEnabled] = useState<boolean>(true);
  const [cogOpacity, setCogOpacity] = useState<number>(1);
  const [cogMeta, setCogMeta] = useState<CogLayerMetadata | null>(null);
  const [cogActiveTiles, setCogActiveTiles] = useState<number>(0);
  const [cogError, setCogError] = useState<string | null>(null);

  // Persist Pin preference
  const togglePin = () => {
    setIsPinned(prev => {
      const next = !prev;
      try {
        localStorage.setItem(PIN_STORAGE_KEY, String(next));
      } catch {}
      return next;
    });
  };

  // Escape key exits Full Page
  useEffect(() => {
    if (!isFullPage) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsFullPage(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullPage]);

  // Subscribe to per-project COG config from Firestore + fallback to project fields
  useEffect(() => {
    const localInit = getLocalAerialCogConfig(cogProjectKey);
    const fallbackFileId = activeProject?.aerialCogFileId || '';
    const fallbackCfg: AerialCogConfig | null =
      localInit ||
      (fallbackFileId
        ? {
            driveUrl: activeProject?.aerialCogUrl || fallbackFileId,
            fileId: fallbackFileId,
            enabled: true,
            opacity: 1,
            epsgOverride: activeProject?.aerialCogEpsg || ''
          }
        : null);

    setCogConfig(fallbackCfg);
    setCogEnabled(fallbackCfg ? fallbackCfg.enabled : true);
    setCogOpacity(fallbackCfg ? fallbackCfg.opacity : 1);
    setCogMeta(null);
    setCogError(null);

    const unsub = subscribeAerialCogConfig(cogProjectKey, (cloudCfg, cloudApiKey) => {
      setCustomDriveApiKey(cloudApiKey || getLocalCustomDriveApiKey());
      if (cloudCfg?.fileId) {
        setCogConfig(cloudCfg);
        setCogEnabled(cloudCfg.enabled ?? true);
        setCogOpacity(cloudCfg.opacity ?? 1);
      } else if (fallbackFileId) {
        setCogConfig({
          driveUrl: activeProject?.aerialCogUrl || fallbackFileId,
          fileId: fallbackFileId,
          enabled: true,
          opacity: 1,
          epsgOverride: activeProject?.aerialCogEpsg || ''
        });
      } else {
        setCogConfig(null);
        setCogMeta(null);
      }
    });

    return () => unsub();
  }, [cogProjectKey, activeProject?.aerialCogFileId, activeProject?.aerialCogUrl, activeProject?.aerialCogEpsg]);

  // Build lookup map of DB records using canonical Span keys (prevents cross-span mismatch like BP 18-19 -> BP 15-16!)
  const dbRecordLookup = useMemo(() => {
    const byDesaSpanNobid = new Map<string, LandRecord>();
    const bySpanNobid = new Map<string, LandRecord>();
    const byDesaNobidCounts = new Map<string, number>();
    const byDesaNobidFirst = new Map<string, LandRecord>();
    const byCode = new Map<string, LandRecord>();

    for (const r of records) {
      const nDesa = normalizeDesa(r.DESA || '');
      const nSpanKey = canonicalizeSpanKey(r.SPAN || '');
      const nNobid = normalizeNobid(r.NOBID || '');
      const nCode = String(r.CODE || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (nCode) byCode.set(nCode, r);
      if (nDesa && nSpanKey && nNobid) byDesaSpanNobid.set(`${nDesa}__${nSpanKey}__${nNobid}`, r);
      if (nSpanKey && nNobid && !bySpanNobid.has(`${nSpanKey}__${nNobid}`)) {
        bySpanNobid.set(`${nSpanKey}__${nNobid}`, r);
      }
      if (nDesa && nNobid) {
        const k = `${nDesa}__${nNobid}`;
        byDesaNobidCounts.set(k, (byDesaNobidCounts.get(k) || 0) + 1);
        if (!byDesaNobidFirst.has(k)) byDesaNobidFirst.set(k, r);
      }
    }

    // Only allow Desa+Nobid fallback when that (Desa, Nobid) is genuinely unique across the entire village
    const byDesaNobidUnique = new Map<string, LandRecord>();
    byDesaNobidFirst.forEach((rec, key) => {
      if ((byDesaNobidCounts.get(key) || 0) === 1) {
        byDesaNobidUnique.set(key, rec);
      }
    });

    return { byDesaSpanNobid, bySpanNobid, byDesaNobidUnique, byCode };
  }, [records]);

  const activeDesaNorm = useMemo(() => normalizeDesa(activeRecord.DESA || ''), [activeRecord.DESA]);
  const activeSpanNorm = useMemo(() => canonicalizeSpanKey(activeRecord.SPAN || ''), [activeRecord.SPAN]);
  const activeNobidNorm = useMemo(() => normalizeNobid(activeRecord.NOBID || ''), [activeRecord.NOBID]);
  const activeCodeTrimmedUpper = useMemo(() => String(activeRecord.CODE || '').trim().toUpperCase(), [activeRecord.CODE]);
  const activeCodeNorm = useMemo(
    () => String(activeRecord.CODE || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, ''),
    [activeRecord.CODE]
  );
  const activeTripleKey = useMemo(() => {
    const parsed = parseCompoundCodeParts(activeRecord.CODE || '');
    if (parsed) {
      return buildCanonicalTripleKey(parsed.desa, parsed.spanKey, parsed.nobid);
    }
    return buildCanonicalTripleKey(activeRecord.DESA || '', activeSpanNorm, activeRecord.NOBID || '');
  }, [activeRecord.CODE, activeRecord.DESA, activeSpanNorm, activeRecord.NOBID]);

  // Extract all tower features once (shared by geometric span inference & horizontal rotation!)
  const allTowerFeatures = useMemo(() => {
    const towers: Array<{
      lat: number;
      lng: number;
      merc: { x: number; y: number };
      candidates: string[];
      token: { canonicalId: string; displayName: string; sortNum: number; suffix: string } | null;
      orderIdx: number;
    }> = [];
    let towerOrder = 0;

    loadedGeoJSONs.forEach(layer => {
      if (!layer?.data?.features) return;
      const isTapakLine =
        layer.type === 'jalur' && /tower|tapak|tiang/i.test(`${layer.name || ''} ${layer.id || ''}`);
      if (isTapakLine) return;
      const isTowerLayer =
        layer.type === 'tower' ||
        /tower|tapak|tiang|titik|tw/i.test(layer.name || '') ||
        /tower|tapak|tw/i.test(layer.id || '');
      if (!isTowerLayer || (layer.type === 'bidang' && !isTowerLayer)) return;

      layer.data.features.forEach((f: any) => {
        const gType = f?.geometry?.type || '';
        if (gType === 'LineString' || gType === 'MultiLineString') return;
        const pts = collectFeatureLngLatCoords(f.geometry);
        const bb = getFeatureBBoxAndCentroid(pts);
        if (!bb) return;
        const candidates = extractTowerCandidateValues(f.properties, layer);
        let token: { canonicalId: string; displayName: string; sortNum: number; suffix: string } | null = null;
        for (const c of candidates) {
          const parsed = normalizeTowerToken(c);
          if (parsed) {
            token = parsed;
            break;
          }
        }
        towers.push({
          lat: bb.centroid.lat,
          lng: bb.centroid.lng,
          merc: wgs84ToWebMercator(bb.centroid.lat, bb.centroid.lng),
          candidates,
          token,
          orderIdx: towerOrder++
        });
      });
    });

    return towers;
  }, [loadedGeoJSONs]);

  // Build consecutive tower span segments (e.g. BP 18 - BP 19) for geometric span inference when a polygon lacks SPAN property
  const orderedTowerSegments = useMemo(() => {
    const byId = new Map<
      string,
      { canonicalId: string; displayName: string; sortNum: number; suffix: string; merc: { x: number; y: number } }
    >();
    for (const tf of allTowerFeatures) {
      if (!tf.token) continue;
      if (!byId.has(tf.token.canonicalId)) {
        byId.set(tf.token.canonicalId, {
          ...tf.token,
          merc: tf.merc
        });
      }
    }
    const sorted = Array.from(byId.values()).sort((a, b) => {
      if (a.sortNum !== b.sortNum) return a.sortNum - b.sortNum;
      return a.suffix.localeCompare(b.suffix);
    });

    const segments: Array<{
      p1: { x: number; y: number };
      p2: { x: number; y: number };
      lenM: number;
      spanKey: string;
      spanDisplay: string;
    }> = [];
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i];
      const b = sorted[i + 1];
      const lenM = Math.hypot(b.merc.x - a.merc.x, b.merc.y - a.merc.y);
      if (lenM < 15 || lenM > 5000) continue;
      segments.push({
        p1: a.merc,
        p2: b.merc,
        lenM,
        spanKey: `${a.canonicalId}__${b.canonicalId}`,
        spanDisplay: `${a.displayName} - ${b.displayName}`
      });
    }
    return segments;
  }, [allTowerFeatures]);

  // Extract all polygon (bidang) features across loadedGeoJSONs with canonical span & geometric fallback
  const indexedBidangFeatures = useMemo(() => {
    const inferSpanFromTowers = (lat: number, lng: number): { spanKey: string; spanDisplay: string } | null => {
      if (orderedTowerSegments.length === 0) return null;
      const m = wgs84ToWebMercator(lat, lng);
      let best: { score: number; spanKey: string; spanDisplay: string } | null = null;

      for (const seg of orderedTowerSegments) {
        const dx = seg.p2.x - seg.p1.x;
        const dy = seg.p2.y - seg.p1.y;
        const lenSq = dx * dx + dy * dy;
        if (lenSq < 1) continue;
        const tRaw = ((m.x - seg.p1.x) * dx + (m.y - seg.p1.y) * dy) / lenSq;
        if (tRaw < -0.15 || tRaw > 1.15) continue;
        const t = Math.max(0, Math.min(1, tRaw));
        const perpDistM = Math.hypot(m.x - (seg.p1.x + t * dx), m.y - (seg.p1.y + t * dy));
        if (perpDistM > 350) continue;
        // Prefer segments where the centroid falls strictly between the two endpoint towers (0 <= tRaw <= 1)
        const overshootPenalty =
          tRaw < 0 ? Math.abs(tRaw) * seg.lenM * 2 : tRaw > 1 ? (tRaw - 1) * seg.lenM * 2 : 0;
        const score = perpDistM + overshootPenalty;
        if (!best || score < best.score) {
          best = { score, spanKey: seg.spanKey, spanDisplay: seg.spanDisplay };
        }
      }
      return best ? { spanKey: best.spanKey, spanDisplay: best.spanDisplay } : null;
    };

    const list: Array<{
      uid: string;
      feature: any;
      layer: LoadedGeoJSON;
      desaRaw: string;
      spanRaw: string;
      spanDisplay: string;
      nobidRaw: string;
      codeRaw: string;
      codeUpper: string;
      drivenTripleKey: string;
      desaNorm: string;
      spanNorm: string;
      nobidNorm: string;
      codeNorm: string;
      isRoad: boolean;
      isWater: boolean;
      displayLabel: string;
      pts: [number, number][];
      bbox: { minLng: number; maxLng: number; minLat: number; maxLat: number; centroid: { lat: number; lng: number } };
    }> = [];

    loadedGeoJSONs.forEach((layer, lIdx) => {
      if (!layer?.data?.features || layer.type === 'jalur' || layer.type === 'tower') return;
      const fm = layer.fieldMapping || {};
      layer.data.features.forEach((feat: any, fIdx: number) => {
        const gType = feat?.geometry?.type || '';
        if (gType !== 'Polygon' && gType !== 'MultiPolygon') return;
        const pts = collectFeatureLngLatCoords(feat.geometry);
        const bbox = getFeatureBBoxAndCentroid(pts);
        if (!bbox) return;

        const props = feat.properties || {};
        const codeRaw = fm.code
          ? String(props[fm.code] || '').trim()
          : findPropCaseInsensitive(props, ['driven', 'code', 'kode', 'id_unik', 'kode_bidang', 'ngene', 'key', 'id_bidang']);
        const parsedCompound = parseCompoundCodeParts(codeRaw);

        let desaRaw = fm.desa
          ? String(props[fm.desa] || '').trim()
          : findPropCaseInsensitive(props, ['desa', 'nama_desa', 'kel_desa', 'desa_kel', 'village', 'kelurahan', 'ds']);
        if (!desaRaw && parsedCompound?.desa) {
          desaRaw = parsedCompound.desa;
        }

        const extractedSpan = extractValidSpanFromFeatureProps(props, fm);
        const spanRaw = extractedSpan.spanRaw || parsedCompound?.spanRaw || '';

        let nobidRaw = fm.nobid && !/^nobiddc$/i.test(fm.nobid)
          ? String(props[fm.nobid] || '').trim()
          : '';
        if (!nobidRaw) {
          nobidRaw = findPropCaseInsensitive(props, ['nobiddis', 'nobidis', 'nobid', 'nobiddc', 'no_bidang', 'no_persil', 'no_bid', 'persil', 'nomorbidang', 'nomerbidang', 'nib', 'nomor', 'nomer', 'no', 'bidang']);
        }
        if (!nobidRaw && parsedCompound?.nobid) {
          nobidRaw = parsedCompound.nobid;
        }

        const explicitSpanKey = extractedSpan.spanKey || parsedCompound?.spanKey || '';
        const inferred = !explicitSpanKey ? inferSpanFromTowers(bbox.centroid.lat, bbox.centroid.lng) : null;
        const resolvedSpanKey = explicitSpanKey || inferred?.spanKey || '';
        const resolvedSpanDisplay = spanRaw || inferred?.spanDisplay || '';

        const propsStr = JSON.stringify(props).toLowerCase();
        const isRoad = /\b(jalan|jln|road|gang|akses|street|sarana_jalan|sarana_jln)\b/i.test(propsStr);
        const isWater = /\b(sungai|kali|saluran|air|river|stream|drainase|parit|rawa|danau|badan_air|badan_sungai)\b/i.test(propsStr);

        const cleanNum = nobidRaw ? nobidRaw.replace(/^(no\.\s*|no\s+|bidang\s+|no:\s*)/i, '').trim() : '';
        let displayLabel = cleanNum;
        if (!displayLabel) {
          const other = findPropCaseInsensitive(props, ['nama', 'name', 'ket', 'objek', 'obyek']);
          if (other) displayLabel = other;
        }
        if (!displayLabel && isRoad) displayLabel = 'JALAN';
        if (!displayLabel && isWater) displayLabel = 'SUNGAI';

        const desaNormVal = normalizeDesa(desaRaw);
        const nobidNormVal = normalizeNobid(nobidRaw);
        const drivenTripleKey = parsedCompound
          ? buildCanonicalTripleKey(parsedCompound.desa, parsedCompound.spanKey, parsedCompound.nobid)
          : buildCanonicalTripleKey(desaRaw, resolvedSpanKey, nobidRaw);

        list.push({
          uid: `${layer.id}_${lIdx}_${fIdx}`,
          feature: feat,
          layer,
          desaRaw,
          spanRaw,
          spanDisplay: resolvedSpanDisplay,
          nobidRaw,
          codeRaw,
          codeUpper: codeRaw.trim().toUpperCase(),
          drivenTripleKey,
          desaNorm: desaNormVal,
          spanNorm: resolvedSpanKey,
          nobidNorm: nobidNormVal,
          codeNorm: codeRaw.toUpperCase().replace(/[^A-Z0-9]/g, ''),
          isRoad,
          isWater,
          displayLabel,
          pts,
          bbox
        });
      });
    });

    return list;
  }, [loadedGeoJSONs, orderedTowerSegments]);

  // Strict DB record resolver for any GeoJSON parcel feature (NEVER cross-matches a different Span!)
  const resolveDbRecordForFeature = useCallback(
    (item: { desaNorm: string; spanNorm: string; nobidNorm: string; codeNorm: string }): LandRecord | null => {
      // 1. Exact CODE match (only if span does not conflict when both are known)
      if (item.codeNorm) {
        const byCodeRec = dbRecordLookup.byCode.get(item.codeNorm) || null;
        if (byCodeRec) {
          const recSpanKey = canonicalizeSpanKey(byCodeRec.SPAN || '');
          if (!item.spanNorm || !recSpanKey || recSpanKey === item.spanNorm) {
            return byCodeRec;
          }
        }
      }

      // 2. Exact DESA + canonical SPAN + NOBID match
      if (item.desaNorm && item.spanNorm && item.nobidNorm) {
        const exact = dbRecordLookup.byDesaSpanNobid.get(`${item.desaNorm}__${item.spanNorm}__${item.nobidNorm}`);
        if (exact) return exact;
      }

      // 3. Canonical SPAN + NOBID match (handles minor village spelling variations without crossing spans)
      if (item.spanNorm && item.nobidNorm) {
        const bySpan = dbRecordLookup.bySpanNobid.get(`${item.spanNorm}__${item.nobidNorm}`);
        if (bySpan) return bySpan;
      }

      // 4. Only if feature has NO known span at all, fall back to unique (DESA, NOBID)
      if (!item.spanNorm && item.desaNorm && item.nobidNorm) {
        return dbRecordLookup.byDesaNobidUnique.get(`${item.desaNorm}__${item.nobidNorm}`) || null;
      }

      return null;
    },
    [dbRecordLookup]
  );

  // Active span's tower segment (if both endpoint towers exist in Tower layer) for rock-solid proximity matching & camera fallback
  const activeSpanTowerSegment = useMemo(() => {
    if (!activeSpanNorm) return null;
    const directSeg = orderedTowerSegments.find(s => s.spanKey === activeSpanNorm);
    if (directSeg) return directSeg;

    const eps = parseSpanEndpoints(activeRecord.SPAN || '');
    if (eps.length < 2) return null;
    const t1 = allTowerFeatures.find(tf => tf.token?.canonicalId === eps[0].canonicalId);
    const t2 = allTowerFeatures.find(tf => tf.token?.canonicalId === eps[eps.length - 1].canonicalId);
    if (!t1 || !t2) return null;
    return {
      p1: t1.merc,
      p2: t2.merc,
      lenM: Math.hypot(t2.merc.x - t1.merc.x, t2.merc.y - t1.merc.y),
      spanKey: activeSpanNorm,
      spanDisplay: activeRecord.SPAN || ''
    };
  }, [activeSpanNorm, activeRecord.SPAN, orderedTowerSegments, allTowerFeatures]);

  // Match the currently edited/selected parcel in FormInput (strictly respecting DRIVEN/CODE, canonical Desa+Span, & tower-segment proximity)
  const matchedActiveEntry = useMemo(() => {
    if (!activeDesaNorm && !activeSpanNorm && !activeNobidNorm && !activeCodeNorm) return null;
    if (indexedBidangFeatures.length === 0) return null;

    // 1A. Exact DRIVEN / CODE string match
    if (activeCodeTrimmedUpper) {
      const mExactCode = indexedBidangFeatures.find(
        item => item.codeUpper && item.codeUpper === activeCodeTrimmedUpper
      );
      if (mExactCode) return mExactCode;
    }

    // 1B. Canonical DRIVEN / CODE triple key match (DESA__CANONICAL_SPAN__NOBID)
    if (activeTripleKey) {
      const mTriple = indexedBidangFeatures.find(
        item => item.drivenTripleKey && item.drivenTripleKey === activeTripleKey
      );
      if (mTriple) return mTriple;
    }

    // 1C. Stripped alphanumeric CODE match ONLY when Desa & Span do not conflict
    if (activeCodeNorm) {
      const mCode = indexedBidangFeatures.find(
        item =>
          item.codeNorm &&
          item.codeNorm === activeCodeNorm &&
          (!activeDesaNorm || !item.desaNorm || item.desaNorm === activeDesaNorm) &&
          (!activeSpanNorm || !item.spanNorm || item.spanNorm === activeSpanNorm)
      );
      if (mCode) return mCode;
    }

    // 2. Exact DESA + canonical SPAN + NOBID match
    if (activeDesaNorm && activeSpanNorm && activeNobidNorm) {
      const mExact = indexedBidangFeatures.find(
        item =>
          item.desaNorm === activeDesaNorm &&
          item.spanNorm === activeSpanNorm &&
          item.nobidNorm === activeNobidNorm
      );
      if (mExact) return mExact;
    }

    // 3. Canonical SPAN + NOBID match (only when Desa is missing on one side or matches; never cross different villages!)
    if (activeSpanNorm && activeNobidNorm) {
      const mSpanNobid = indexedBidangFeatures.find(
        item =>
          item.spanNorm === activeSpanNorm &&
          item.nobidNorm === activeNobidNorm &&
          (!activeDesaNorm || !item.desaNorm || item.desaNorm === activeDesaNorm)
      );
      if (mSpanNobid) return mSpanNobid;
    }

    // 4. Tower-segment proximity match: among same-Desa (or unlabelled) polygons with matching NOBID & compatible Span, pick the one closest to active span towers!
    if (activeSpanTowerSegment && activeNobidNorm) {
      const compatibleCandidates = indexedBidangFeatures.filter(
        item =>
          item.nobidNorm === activeNobidNorm &&
          (!activeSpanNorm || !item.spanNorm || item.spanNorm === activeSpanNorm)
      );
      const sameDesaCandidates = compatibleCandidates.filter(
        item => !activeDesaNorm || !item.desaNorm || item.desaNorm === activeDesaNorm
      );
      const pool = sameDesaCandidates.length > 0 ? sameDesaCandidates : compatibleCandidates;
      let best: { item: (typeof indexedBidangFeatures)[0]; distM: number } | null = null;
      const seg = activeSpanTowerSegment;
      const dx = seg.p2.x - seg.p1.x;
      const dy = seg.p2.y - seg.p1.y;
      const lenSq = Math.max(1, dx * dx + dy * dy);

      for (const item of pool) {
        const m = wgs84ToWebMercator(item.bbox.centroid.lat, item.bbox.centroid.lng);
        const t = Math.max(0, Math.min(1, ((m.x - seg.p1.x) * dx + (m.y - seg.p1.y) * dy) / lenSq));
        const distM = Math.hypot(m.x - (seg.p1.x + t * dx), m.y - (seg.p1.y + t * dy));
        if (distM <= 450 && (!best || distM < best.distM)) {
          best = { item, distM };
        }
      }
      if (best) return best.item;
    }

    // 5. DESA + NOBID fallback ONLY when either activeRecord or feature lacks a Span (never cross-span!)
    if (activeDesaNorm && activeNobidNorm) {
      const mNoSpan = indexedBidangFeatures.find(
        item =>
          item.desaNorm === activeDesaNorm &&
          item.nobidNorm === activeNobidNorm &&
          (!activeSpanNorm || !item.spanNorm)
      );
      if (mNoSpan) return mNoSpan;
    }

    return null;
  }, [indexedBidangFeatures, activeDesaNorm, activeSpanNorm, activeNobidNorm, activeCodeTrimmedUpper, activeTripleKey, activeCodeNorm, activeSpanTowerSegment]);

  // Compute GIS polygon area (m²) for active parcel quick cross-check
  const activeGisAreaM2 = useMemo(() => {
    if (!matchedActiveEntry?.feature?.geometry) return null;
    try {
      const area = calculateGeometryArea(matchedActiveEntry.feature.geometry);
      return Number.isFinite(area) && area > 0 ? area : null;
    } catch {
      return null;
    }
  }, [matchedActiveEntry]);

  // Base GeoJSON Rotation from ArcGIS ROTATE / ROTASI attribute (same formula as PetaBidangTanah.tsx)
  const baseGeojsonRotasi = useMemo<number | null>(() => {
    const targetDesaNorm = activeDesaNorm || matchedActiveEntry?.desaNorm || '';
    const targetSpanNorm = activeSpanNorm || matchedActiveEntry?.spanNorm || '';

    const extractRot = (props: any, layer?: LoadedGeoJSON): number | null => {
      if (!props) return null;
      const rotKey = layer?.fieldMapping?.rotasi
        ? props[layer.fieldMapping.rotasi]
        : findPropCaseInsensitive(props, ['rotasi', 'rotate', 'rotation', 'angle', 'sudut']);
      if (rotKey === '' || rotKey === null || rotKey === undefined) return null;
      const rotNum = Number(rotKey);
      if (!isNaN(rotNum) && rotNum !== 0) {
        return ((360 - (rotNum % 360)) + 360) % 360;
      }
      return null;
    };

    // 1. Check matched active feature first
    if (matchedActiveEntry) {
      const direct = extractRot(matchedActiveEntry.feature?.properties, matchedActiveEntry.layer);
      if (direct !== null) return direct;
    }

    // 2. Check other features in the same Desa + Span
    if (targetDesaNorm || targetSpanNorm) {
      for (const item of indexedBidangFeatures) {
        if (
          (!targetDesaNorm || item.desaNorm === targetDesaNorm) &&
          (!targetSpanNorm || item.spanNorm === targetSpanNorm)
        ) {
          const rot = extractRot(item.feature?.properties, item.layer);
          if (rot !== null) return rot;
        }
      }
    }

    return null;
  }, [activeDesaNorm, activeSpanNorm, matchedActiveEntry, indexedBidangFeatures]);

  // Compute automatic horizontal rotation angle (exact PetaBidangTanah.tsx style: Tower Kecil Kiri -> Tower Besar Kanan)
  const autoRotationInfo = useMemo(() => {
    const targetSpanStr = activeRecord.SPAN || matchedActiveEntry?.spanRaw || '';
    const targetDesaNorm = activeDesaNorm || matchedActiveEntry?.desaNorm || '';
    const targetSpanNorm = activeSpanNorm || matchedActiveEntry?.spanNorm || '';

    // Precompute span parcels principal axis & centroid (used both for cross-line validation and fallback)
    const spanParcelEntries = targetSpanNorm
      ? indexedBidangFeatures.filter(
          item => item.spanNorm === targetSpanNorm && (!targetDesaNorm || item.desaNorm === targetDesaNorm)
        )
      : [];
    const effectiveSpanEntries =
      spanParcelEntries.length >= 2
        ? spanParcelEntries
        : targetSpanNorm
        ? indexedBidangFeatures.filter(item => item.spanNorm === targetSpanNorm)
        : matchedActiveEntry
        ? [matchedActiveEntry]
        : [];

    const spanVertsMerc: { x: number; y: number }[] = [];
    let sumLat = 0;
    let sumLng = 0;
    let centroidCount = 0;
    for (const item of effectiveSpanEntries) {
      sumLat += item.bbox.centroid.lat;
      sumLng += item.bbox.centroid.lng;
      centroidCount++;
      const step = Math.max(1, Math.floor(item.pts.length / 24));
      for (let i = 0; i < item.pts.length; i += step) {
        spanVertsMerc.push(wgs84ToWebMercator(item.pts[i][1], item.pts[i][0]));
      }
    }
    const refCenterLat =
      centroidCount > 0 ? sumLat / centroidCount : matchedActiveEntry?.bbox.centroid.lat ?? null;
    const refCenterLng =
      centroidCount > 0 ? sumLng / centroidCount : matchedActiveEntry?.bbox.centroid.lng ?? null;

    let spanAxisInfo: { deg: number; lengthM: number; aspectRatio: number } | null = null;
    if (spanVertsMerc.length >= 2) {
      let maxD = -1;
      let p1 = spanVertsMerc[0];
      let p2 = spanVertsMerc[1];
      const step = Math.max(1, Math.floor(spanVertsMerc.length / 100));
      for (let i = 0; i < spanVertsMerc.length; i += step) {
        for (let j = i + 1; j < spanVertsMerc.length; j += step) {
          const d = Math.hypot(spanVertsMerc[j].x - spanVertsMerc[i].x, spanVertsMerc[j].y - spanVertsMerc[i].y);
          if (d > maxD) {
            maxD = d;
            p1 = spanVertsMerc[i];
            p2 = spanVertsMerc[j];
          }
        }
      }
      if (maxD > 1e-3) {
        const ux = (p2.x - p1.x) / maxD;
        const uy = (p2.y - p1.y) / maxD;
        let minPerp = Infinity;
        let maxPerp = -Infinity;
        for (let i = 0; i < spanVertsMerc.length; i += step) {
          const perp = -(spanVertsMerc[i].x - p1.x) * uy + (spanVertsMerc[i].y - p1.y) * ux;
          if (perp < minPerp) minPerp = perp;
          if (perp > maxPerp) maxPerp = perp;
        }
        const widthM = Math.max(1, maxPerp - minPerp);
        const rawDeg = ((Math.atan2(p2.y - p1.y, p2.x - p1.x) * 180) / Math.PI + 360) % 360;
        spanAxisInfo = {
          deg: alignDirectionWithHint(rawDeg, baseGeojsonRotasi),
          lengthM: maxD,
          aspectRatio: maxD / widthM
        };
      }
    }

    // 1. Primary (PetaBidangTanah.tsx exact match): Match Tower Kecil & Tower Besar from Tower layers
    const endpoints = parseSpanEndpoints(targetSpanStr);
    if (endpoints.length >= 2 && allTowerFeatures.length >= 2) {
      const targetIds = new Set(endpoints.map(e => e.canonicalId));
      const foundTowersMap = new Map<
        string,
        { canonicalId: string; displayName: string; sortNum: number; suffix: string; merc: { x: number; y: number } }
      >();

      for (const tf of allTowerFeatures) {
        for (const rawVal of tf.candidates) {
          const tok = normalizeTowerToken(rawVal);
          if (!tok) continue;
          if (targetIds.has(tok.canonicalId) && !foundTowersMap.has(tok.canonicalId)) {
            foundTowersMap.set(tok.canonicalId, {
              canonicalId: tok.canonicalId,
              displayName: tok.displayName,
              sortNum: tok.sortNum,
              suffix: tok.suffix,
              merc: tf.merc
            });
            break;
          }
        }
      }

      if (foundTowersMap.size >= 2) {
        const foundTowers = Array.from(foundTowersMap.values()).sort((a, b) => {
          if (a.sortNum !== b.sortNum) return a.sortNum - b.sortNum;
          return a.suffix.localeCompare(b.suffix);
        });
        const t1 = foundTowers[0];
        const t2 = foundTowers[foundTowers.length - 1];
        const dx = t2.merc.x - t1.merc.x;
        const dy = t2.merc.y - t1.merc.y;
        if (Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6) {
          const deg = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
          return { deg, label: `${t1.displayName} → ${t2.displayName}` };
        }
      }
    }

    // 2. Fallback A: Nearest pair of tower points straddling the active parcel/span (works even when tower labels only store village names)
    if (refCenterLat !== null && refCenterLng !== null && allTowerFeatures.length >= 2) {
      const refMerc = wgs84ToWebMercator(refCenterLat, refCenterLng);
      const nearbyTowers = allTowerFeatures
        .map(tf => ({
          ...tf,
          distM: Math.hypot(tf.merc.x - refMerc.x, tf.merc.y - refMerc.y)
        }))
        .filter(tf => tf.distM <= 900)
        .sort((a, b) => a.distM - b.distM)
        .slice(0, 8);

      let bestPair: { a: (typeof nearbyTowers)[0]; b: (typeof nearbyTowers)[0]; score: number } | null = null;
      for (let i = 0; i < nearbyTowers.length; i++) {
        for (let j = i + 1; j < nearbyTowers.length; j++) {
          const a = nearbyTowers[i];
          const b = nearbyTowers[j];
          const pairDist = Math.hypot(b.merc.x - a.merc.x, b.merc.y - a.merc.y);
          if (pairDist < 40 || pairDist > 1200) continue;
          // Check that refMerc lies roughly between tower a and tower b
          const vax = a.merc.x - refMerc.x;
          const vay = a.merc.y - refMerc.y;
          const vbx = b.merc.x - refMerc.x;
          const vby = b.merc.y - refMerc.y;
          const dot = (vax * vbx + vay * vby) / (Math.max(1, a.distM) * Math.max(1, b.distM));
          if (dot > -0.35) continue; // Not on opposite sides of the span
          const score = a.distM + b.distM;
          if (!bestPair || score < bestPair.score) {
            bestPair = { a, b, score };
          }
        }
      }

      if (bestPair) {
        const first = bestPair.a.orderIdx <= bestPair.b.orderIdx ? bestPair.a : bestPair.b;
        const second = first === bestPair.a ? bestPair.b : bestPair.a;
        const rawDeg =
          ((Math.atan2(second.merc.y - first.merc.y, second.merc.x - first.merc.x) * 180) / Math.PI + 360) % 360;
        const deg = alignDirectionWithHint(rawDeg, baseGeojsonRotasi);
        return { deg, label: 'Arah Antar Tower' };
      }
    }

    // 3. Fallback B: Nearest long corridor segment in Jalur ROW layer (rejects short horizontal cross-lines / ROW endcaps!)
    if (refCenterLat !== null && refCenterLng !== null) {
      const refMerc = wgs84ToWebMercator(refCenterLat, refCenterLng);
      let bestLongSeg: { deg: number; distM: number; lenM: number } | null = null;
      let bestAnySeg: { deg: number; distM: number; lenM: number } | null = null;

      loadedGeoJSONs.forEach(layer => {
        if (!layer?.data?.features) return;
        const nameAndId = `${layer.name || ''} ${layer.id || ''}`;
        const isTapakLine = layer.type === 'jalur' && /tower|tapak|tiang/i.test(nameAndId);
        const isJalur =
          (layer.type === 'jalur' && !isTapakLine) ||
          (/jalur|as_tower|astower|koridor/i.test(nameAndId) && !isTapakLine);
        if (!isJalur) return;

        layer.data.features.forEach((f: any) => {
          const g = f?.geometry;
          if (!g?.coordinates) return;
          const lines: number[][][] =
            g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
          for (const line of lines) {
            for (let i = 0; i < line.length - 1; i++) {
              const a = line[i];
              const b = line[i + 1];
              if (!a || !b || a.length < 2 || b.length < 2) continue;
              const m1 = wgs84ToWebMercator(Number(a[1]), Number(a[0]));
              const m2 = wgs84ToWebMercator(Number(b[1]), Number(b[0]));
              const dx = m2.x - m1.x;
              const dy = m2.y - m1.y;
              const lenM = Math.hypot(dx, dy);
              if (lenM < 1) continue;

              const t = Math.max(0, Math.min(1, ((refMerc.x - m1.x) * dx + (refMerc.y - m1.y) * dy) / (lenM * lenM)));
              const distM = Math.hypot(refMerc.x - (m1.x + t * dx), refMerc.y - (m1.y + t * dy));
              const rawDeg = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;

              // Cross-check against elongated span parcels axis so a perpendicular endcap / cross-line is never picked
              if (spanAxisInfo && spanAxisInfo.lengthM >= 35 && spanAxisInfo.aspectRatio >= 1.55) {
                if (angleDiffMod180(rawDeg, spanAxisInfo.deg) > 55) {
                  continue;
                }
              }

              if (lenM >= 35 && (!bestLongSeg || distM < bestLongSeg.distM)) {
                bestLongSeg = { deg: rawDeg, distM, lenM };
              }
              if (!bestAnySeg || distM < bestAnySeg.distM) {
                bestAnySeg = { deg: rawDeg, distM, lenM };
              }
            }
          }
        });
      });

      const chosen = (bestLongSeg || bestAnySeg) as { deg: number; distM: number; lenM: number } | null;
      if (chosen && chosen.distM <= 500) {
        const deg = alignDirectionWithHint(chosen.deg, baseGeojsonRotasi);
        return { deg, label: 'Arah Jalur ROW' };
      }
    }

    // 4. Fallback C: Principal Axis of all parcels in the same Span (exact PetaBidangTanah.tsx SPAN_POLYGON_AXIS)
    if (spanAxisInfo && spanAxisInfo.lengthM > 5) {
      return { deg: spanAxisInfo.deg, label: 'Sumbu Span' };
    }

    // 5. Fallback D: GeoJSON ArcGIS ROTATE attribute
    if (baseGeojsonRotasi !== null) {
      return { deg: baseGeojsonRotasi, label: 'Rotasi GIS' };
    }

    return { deg: 0, label: 'Utara (0°)' };
  }, [
    activeRecord.SPAN,
    activeDesaNorm,
    activeSpanNorm,
    matchedActiveEntry,
    loadedGeoJSONs,
    allTowerFeatures,
    indexedBidangFeatures,
    baseGeojsonRotasi
  ]);

  const effectiveRotationAngle = useMemo(() => {
    if (!autoRotateEnabled) return 0;
    return ((autoRotationInfo.deg + (flip180 ? 180 : 0)) % 360 + 360) % 360;
  }, [autoRotateEnabled, autoRotationInfo.deg, flip180]);

  // Detect directly adjacent neighboring parcels (bersebelahan) + owner names from DB
  const adjacentNeighbors: AdjacentNeighborInfo[] = useMemo(() => {
    if (!matchedActiveEntry) return [];

    const activeBbox = matchedActiveEntry.bbox;
    const refLat = activeBbox.centroid.lat;
    const refLng = activeBbox.centroid.lng;
    // ~25m bounding box prefilter in degrees (~0.00025 deg)
    const padDeg = 0.0003;
    const cosLat = Math.cos((refLat * Math.PI) / 180);

    const neighbors: AdjacentNeighborInfo[] = [];

    for (const item of indexedBidangFeatures) {
      if (item.uid === matchedActiveEntry.uid) continue;

      // Fast bounding box pre-filter
      if (
        item.bbox.maxLng < activeBbox.minLng - padDeg ||
        item.bbox.minLng > activeBbox.maxLng + padDeg ||
        item.bbox.maxLat < activeBbox.minLat - padDeg ||
        item.bbox.minLat > activeBbox.maxLat + padDeg
      ) {
        continue;
      }

      const distMeters = computePolygonMinDistanceMeters(
        matchedActiveEntry.pts,
        item.pts,
        refLat,
        refLng
      );

      // Directly touching or separated by <= 12 meters (handles minor digitizing gaps / narrow path)
      if (distMeters <= 12) {
        const dEast = (item.bbox.centroid.lng - refLng) * 111320 * cosLat;
        const dNorth = (item.bbox.centroid.lat - refLat) * 110540;
        const compassDir = getCompassDirection(dEast, dNorth);
        const screenDir = getRotatedScreenDirection(dEast, dNorth, effectiveRotationAngle);

        // Cross-match with DB records strictly respecting canonical Span
        const matchedDbRec = resolveDbRecordForFeature(item);

        const props = item.feature.properties || {};
        const rawFallbackOwner = findPropCaseInsensitive(props, ['nama', 'pemilik', 'owner', 'name']);
        // Ignore GeoJSON NAME values that are actually a span label (e.g. "BP 15 - BP 16") rather than an owner's name
        const fallbackOwner = rawFallbackOwner && !canonicalizeStrictSpanKey(rawFallbackOwner) ? rawFallbackOwner : '';
        const kind: 'parcel' | 'road' | 'water' = item.isRoad ? 'road' : item.isWater ? 'water' : 'parcel';

        neighbors.push({
          id: item.uid,
          nobid: item.displayLabel || matchedDbRec?.NOBID || '-',
          nama:
            kind === 'road'
              ? fallbackOwner || 'Jalan / Akses'
              : kind === 'water'
              ? fallbackOwner || 'Sungai / Saluran Air'
              : matchedDbRec?.NAMA || fallbackOwner || 'Belum di DB',
          desa: matchedDbRec?.DESA || item.desaRaw || activeRecord.DESA || '-',
          span: matchedDbRec?.SPAN || item.spanDisplay || activeRecord.SPAN || '-',
          luas: matchedDbRec?.LUAS || '',
          kind,
          compassDir,
          screenDir,
          distanceMeters: distMeters,
          centroid: item.bbox.centroid,
          matchedRecord: matchedDbRec,
          feature: item.feature
        });
      }
    }

    // Sort: touching (<1m) first, then parcels before road/water, then left-to-right / compass order
    const dirOrder: Record<string, number> = { Kiri: 0, Atas: 1, Kanan: 2, Bawah: 3 };
    neighbors.sort((a, b) => {
      if (a.kind === 'parcel' && b.kind !== 'parcel') return -1;
      if (a.kind !== 'parcel' && b.kind === 'parcel') return 1;
      const dDiff = (dirOrder[a.screenDir] ?? 9) - (dirOrder[b.screenDir] ?? 9);
      if (dDiff !== 0) return dDiff;
      return a.distanceMeters - b.distanceMeters;
    });

    return neighbors;
  }, [matchedActiveEntry, indexedBidangFeatures, resolveDbRecordForFeature, effectiveRotationAngle, activeRecord.DESA, activeRecord.SPAN]);

  const adjacentUidSet = useMemo(() => new Set(adjacentNeighbors.map(n => n.id)), [adjacentNeighbors]);

  // Fit / zoom helper targeting active parcel + immediate neighbors
  const zoomToActiveParcel = useCallback(() => {
    const map = mapRef.current;
    if (!map || !matchedActiveEntry) return;

    try {
      const bounds = L.latLngBounds([]);
      matchedActiveEntry.pts.forEach(([lng, lat]) => bounds.extend([lat, lng]));

      // Include slightly padded surroundings (active parcel + a bit of immediate neighbor context)
      if (bounds.isValid()) {
        const padded = bounds.pad(0.85);
        // Because the inner Leaflet container is 320%x420% of the visible window (to allow rotation without black corners),
        // we compute the visible viewport center + zoom carefully!
        const center = bounds.getCenter();
        const outerEl = mapContainerRef.current?.parentElement?.parentElement;
        const visW = outerEl?.clientWidth || 800;
        const visH = outerEl?.clientHeight || 280;

        // Compute rotated pixel span of the parcel (+context) at zoom 18, then derive optimal zoom
        const refZoom = 18;
        const rad = (effectiveRotationAngle * Math.PI) / 180;
        const corners = [
          padded.getNorthWest(),
          padded.getNorthEast(),
          padded.getSouthEast(),
          padded.getSouthWest()
        ].map(ll => map.project(ll, refZoom));

        let minRx = Infinity;
        let maxRx = -Infinity;
        let minRy = Infinity;
        let maxRy = -Infinity;
        for (const p of corners) {
          const rx = p.x * Math.cos(rad) - p.y * Math.sin(rad);
          const ry = p.x * Math.sin(rad) + p.y * Math.cos(rad);
          if (rx < minRx) minRx = rx;
          if (rx > maxRx) maxRx = rx;
          if (ry < minRy) minRy = ry;
          if (ry > maxRy) maxRy = ry;
        }

        const spanW = Math.max(20, maxRx - minRx);
        const spanH = Math.max(20, maxRy - minRy);
        const scale = Math.min((visW * 0.72) / spanW, (visH * 0.72) / spanH);
        const targetZoom = Math.max(14, Math.min(20.5, refZoom + Math.log2(Math.max(0.01, scale))));

        map.setView(center, targetZoom, { animate: true });
      }
    } catch {}
  }, [matchedActiveEntry, effectiveRotationAngle]);

  // Initialize Leaflet Map instance when expanded
  useEffect(() => {
    if (!isExpanded || !mapContainerRef.current) return;

    if (mapRef.current) {
      mapRef.current.remove();
      mapRef.current = null;
    }

    const map = L.map(mapContainerRef.current, {
      center: [-7.284, 110.355],
      zoom: 17,
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      zoomControl: false, // We render upright custom controls outside the rotated container!
      attributionControl: false,
      scrollWheelZoom: false,
      keyboard: false // Prevent browser focus-scroll jumps inside oversized CSS-rotated container
    });
    // Strip tabindex on Leaflet container so clicking the map never triggers browser scroll-into-view
    try {
      map.getContainer().removeAttribute('tabindex');
    } catch {}

    const tileLayer = L.tileLayer('https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', {
      maxZoom: 21,
      maxNativeZoom: 20
    }).addTo(map);
    baseTileLayerRef.current = tileLayer;

    const overlayGroup = L.layerGroup().addTo(map);
    overlayGroupRef.current = overlayGroup;
    mapRef.current = map;

    return () => {
      if (cogLayerRef.current) {
        try {
          map.removeLayer(cogLayerRef.current);
        } catch {}
        cogLayerRef.current = null;
      }
      if (selectedHighlightRef.current) {
        try {
          map.removeLayer(selectedHighlightRef.current);
        } catch {}
        selectedHighlightRef.current = null;
      }
      try {
        map.stop();
        map.remove();
      } catch {}
      mapRef.current = null;
      baseTileLayerRef.current = null;
      overlayGroupRef.current = null;
    };
  }, [isExpanded]);

  // Update scrollWheelZoom & invalidateSize when FullPage / Pin / Expanded changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (isFullPage) {
      map.scrollWheelZoom.enable();
    } else {
      map.scrollWheelZoom.disable();
    }
    const timer = setTimeout(() => {
      try {
        map.invalidateSize();
        if (matchedActiveEntry) {
          zoomToActiveParcel();
        }
      } catch {}
    }, 180);
    return () => clearTimeout(timer);
  }, [isFullPage, isPinned, isExpanded, matchedActiveEntry, zoomToActiveParcel]);

  // Switch Base Map Tile Layer
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (baseTileLayerRef.current) {
      try {
        map.removeLayer(baseTileLayerRef.current);
      } catch {}
    }

    let url = 'https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}';
    let maxNativeZoom = 20;
    if (baseMapType === 'hybrid') {
      url = 'https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}';
    } else if (baseMapType === 'osm') {
      url = 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png';
      maxNativeZoom = 19;
    }

    baseTileLayerRef.current = L.tileLayer(url, {
      maxZoom: 21,
      maxNativeZoom
    }).addTo(map);
    baseTileLayerRef.current.bringToBack();
  }, [baseMapType, isExpanded]);

  // Attach / Update Google Drive Aerial Photo COG Layer
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !(map as any)._mapPane) return;

    if (cogLayerRef.current) {
      try {
        map.removeLayer(cogLayerRef.current);
      } catch {}
      cogLayerRef.current = null;
    }

    setCogActiveTiles(0);
    setCogError(null);

    if (!isExpanded || !cogConfig?.fileId || !cogEnabled) {
      return;
    }

    let cancelled = false;
    const layer = new CogDriveGridLayer({
      fileId: cogConfig.fileId,
      accessToken,
      googleApiKey: customDriveApiKey,
      epsgOverride: cogConfig.epsgOverride || '',
      opacity: cogOpacity,
      zIndex: 200,
      onMetadataLoaded: (meta) => {
        if (!cancelled) {
          setCogMeta(meta);
          setCogError(null);
        }
      },
      onError: (msg) => {
        if (!cancelled) {
          setCogError(msg);
        }
      },
      onTileActivity: (activeCount) => {
        if (!cancelled) {
          setCogActiveTiles(activeCount);
        }
      }
    });

    layer.addTo(map);
    cogLayerRef.current = layer;

    return () => {
      cancelled = true;
      if (cogLayerRef.current === layer) {
        try {
          map.removeLayer(layer);
        } catch {}
        cogLayerRef.current = null;
      }
    };
  }, [isExpanded, cogConfig?.fileId, cogConfig?.epsgOverride, cogEnabled, accessToken, customDriveApiKey]);

  // Sync COG Opacity smoothly without recreating tile layer
  useEffect(() => {
    if (cogLayerRef.current) {
      cogLayerRef.current.setOpacity(cogOpacity);
    }
  }, [cogOpacity]);

  // Render GeoJSON Parcels (Active Highlight + Neighbors + Surroundings) & Tower/Tapak Layers
  useEffect(() => {
    const map = mapRef.current;
    const group = overlayGroupRef.current;
    if (!map || !group || !isExpanded) return;

    group.clearLayers();

    const hasLineTapakTower = loadedGeoJSONs.some(
      l => l.type === 'jalur' && /tower|tapak|tiang/i.test(l.name || '')
    );

    const activeBbox = matchedActiveEntry?.bbox;
    // Show surrounding parcels within ~450m of active parcel (keeps canvas silky smooth!)
    const contextPadDeg = 0.0045;

    // 1. Render surrounding & neighbor parcels first (so active parcel renders cleanly on top!)
    for (const item of indexedBidangFeatures) {
      if (matchedActiveEntry && item.uid === matchedActiveEntry.uid) continue;

      const isNeighbor = adjacentUidSet.has(item.uid);
      const isSameSpan = Boolean(activeSpanNorm && item.spanNorm === activeSpanNorm && (!activeDesaNorm || item.desaNorm === activeDesaNorm));

      // Filter distant features when we have an active parcel match
      if (activeBbox && !isNeighbor && !isSameSpan) {
        if (
          item.bbox.maxLng < activeBbox.minLng - contextPadDeg ||
          item.bbox.minLng > activeBbox.maxLng + contextPadDeg ||
          item.bbox.maxLat < activeBbox.minLat - contextPadDeg ||
          item.bbox.minLat > activeBbox.maxLat + contextPadDeg
        ) {
          continue;
        }
      }

      // If no active parcel is matched yet, only render features of activeDesaNorm (or up to 150 features)
      if (!activeBbox && activeDesaNorm && item.desaNorm && item.desaNorm !== activeDesaNorm) {
        continue;
      }

      let style: L.PathOptions;
      if (item.isRoad) {
        style = {
          color: '#f87171',
          weight: isNeighbor ? 2.2 : 1.3,
          fillColor: '#dc2626',
          fillOpacity: showBoundaryFill ? 0.35 : 0.12
        };
      } else if (item.isWater) {
        style = {
          color: '#38bdf8',
          weight: isNeighbor ? 2.2 : 1.3,
          fillColor: '#0284c7',
          fillOpacity: showBoundaryFill ? 0.35 : 0.12
        };
      } else if (isNeighbor) {
        // Adjacent neighbor: crisp cyan outline + light fill so COG remains super clear
        style = {
          color: '#38bdf8',
          weight: 2.3,
          fillColor: '#0ea5e9',
          fillOpacity: showBoundaryFill ? 0.25 : 0.07
        };
      } else if (isSameSpan) {
        style = {
          color: '#e2e8f0',
          weight: 1.4,
          fillColor: '#94a3b8',
          fillOpacity: showBoundaryFill ? 0.14 : 0.03
        };
      } else {
        style = {
          color: '#cbd5e1',
          weight: 1,
          opacity: 0.65,
          fillColor: '#64748b',
          fillOpacity: 0.02
        };
      }

      const geoLayer = L.geoJSON(item.feature, {
        style: () => style,
        onEachFeature: (_feat, layerObj) => {
          // Prevent Leaflet's default tabindex="0" on SVG paths from triggering browser focus-scroll jumps
          layerObj.on('add', () => {
            try {
              const el = (layerObj as any).getElement?.();
              if (el) el.removeAttribute('tabindex');
            } catch {}
          });
          if (item.displayLabel && (isNeighbor || isSameSpan)) {
            const labelHtml = isNeighbor
              ? `<div style="transform: rotate(${-effectiveRotationAngle}deg); transform-origin: center; display: inline-block; white-space: nowrap; background: rgba(7, 89, 133, 0.94); color: #f0f9ff; border: 1.5px solid #7dd3fc;" class="px-1.5 py-0.5 rounded font-black text-[10px] shadow-md leading-none">${item.displayLabel}</div>`
              : `<div style="transform: rotate(${-effectiveRotationAngle}deg); transform-origin: center; display: inline-block; white-space: nowrap; background: rgba(15, 23, 42, 0.84); color: #f1f5f9; border: 1px solid rgba(226, 232, 240, 0.45);" class="px-1 py-0.5 rounded font-bold text-[9px] leading-none">${item.displayLabel}</div>`;
            layerObj.bindTooltip(labelHtml, {
              permanent: true,
              direction: 'center',
              className: 'preview-map-clean-tooltip pointer-events-none'
            });
          }

          layerObj.on('click', (e: any) => {
            if (e?.originalEvent) e.originalEvent.stopPropagation();
            const matchedNeighbor = adjacentNeighbors.find(n => n.id === item.uid);
            if (matchedNeighbor) {
              setSelectedNeighborPopup(matchedNeighbor);
              return;
            }
            // Also allow inspecting non-adjacent nearby parcels strictly matching their own Span!
            const dbRec = resolveDbRecordForFeature(item);
            let fallbackGisArea = '';
            if (!dbRec?.LUAS && item.feature?.geometry) {
              try {
                const a = calculateGeometryArea(item.feature.geometry);
                if (Number.isFinite(a) && a > 0) fallbackGisArea = `GIS ${a.toFixed(isBangkinangProjectName(activeProjectName) ? 2 : 1)}`;
              } catch {}
            }

            const rawFallbackOwner = findPropCaseInsensitive(item.feature.properties, ['nama', 'pemilik', 'name']);
            const fallbackOwner = rawFallbackOwner && !canonicalizeStrictSpanKey(rawFallbackOwner) ? rawFallbackOwner : '';

            setSelectedNeighborPopup({
              id: item.uid,
              nobid: item.displayLabel || dbRec?.NOBID || '-',
              nama: dbRec?.NAMA || fallbackOwner || 'Belum di DB',
              desa: dbRec?.DESA || item.desaRaw || '-',
              span: dbRec?.SPAN || item.spanDisplay || '-',
              luas: dbRec?.LUAS || fallbackGisArea,
              kind: item.isRoad ? 'road' : item.isWater ? 'water' : 'parcel',
              compassDir: 'Sekitar',
              screenDir: '-',
              distanceMeters: 99,
              centroid: item.bbox.centroid,
              matchedRecord: dbRec,
              feature: item.feature
            });
          });
        }
      });

      geoLayer.addTo(group);
    }

    // 2. Render Line Tapak Tower (☒) & Point Titik Tower (transparent label-only)
    loadedGeoJSONs.forEach(layer => {
      if (!layer?.data?.features) return;
      const isTapakLine = layer.type === 'jalur' && /tower|tapak|tiang/i.test(layer.name || '');
      const isTower = layer.type === 'tower' || (!isTapakLine && /tower|tapak|tiang/i.test(layer.name || ''));
      if (!isTapakLine && !isTower) return;

      layer.data.features.forEach((feat: any) => {
        const gType = feat?.geometry?.type || '';
        const pts = collectFeatureLngLatCoords(feat.geometry);
        const bb = getFeatureBBoxAndCentroid(pts);
        if (!bb) return;

        // Context distance filter (~600m) when active parcel is focused
        if (activeBbox) {
          const towerPad = 0.006;
          if (
            bb.maxLng < activeBbox.minLng - towerPad ||
            bb.minLng > activeBbox.maxLng + towerPad ||
            bb.maxLat < activeBbox.minLat - towerPad ||
            bb.minLat > activeBbox.maxLat + towerPad
          ) {
            return;
          }
        }

        if (isTapakLine) {
          L.geoJSON(feat, {
            style: () => ({
              color: '#ef4444',
              weight: 2.2,
              opacity: 0.95,
              fillOpacity: 0
            })
          }).addTo(group);
        } else if (gType === 'Point' || gType === 'MultiPoint') {
          const towerLabel = extractFeatureTowerLabel(feat.properties, layer) || 'TOWER';
          L.geoJSON(feat, {
            pointToLayer: (_f, latlng) => {
              const icon = L.divIcon({
                className: 'preview-map-clean-divicon',
                html: hasLineTapakTower
                  ? `<div style="transform: rotate(${-effectiveRotationAngle}deg); transform-origin: center;" class="flex items-center justify-center pointer-events-none"><span style="color: #ffffff;" class="bg-red-600/95 text-white-keep font-black text-[9px] px-1.5 py-0.5 rounded shadow border border-white whitespace-nowrap leading-none">${towerLabel}</span></div>`
                  : `<div style="transform: rotate(${-effectiveRotationAngle}deg); transform-origin: center;" class="flex flex-col items-center justify-center pointer-events-none"><span style="color: #ffffff;" class="bg-red-600/95 text-white-keep font-black text-[9px] px-1.5 py-0.5 rounded shadow border border-white whitespace-nowrap leading-none">${towerLabel}</span></div>`,
                iconSize: [44, 18],
                iconAnchor: [22, 9]
              });
              return L.marker(latlng, { icon, interactive: false });
            }
          }).addTo(group);
        }
      });
    });

    // 3. Render ACTIVE PARCEL on top with bold highlight & clear COG visibility inside
    if (matchedActiveEntry) {
      const activeLayer = L.geoJSON(matchedActiveEntry.feature, {
        style: () => ({
          color: '#facc15', // Electric yellow border (high contrast over aerial COG & satellite)
          weight: 3.5,
          opacity: 1,
          fillColor: '#f59e0b',
          fillOpacity: showBoundaryFill ? 0.28 : 0.1
        }),
        interactive: false,
        onEachFeature: (_feat, layerObj) => {
          const activeLabel = activeRecord.NOBID || matchedActiveEntry.displayLabel || '?';
          const labelHtml = `<div style="transform: rotate(${-effectiveRotationAngle}deg); transform-origin: center; display: inline-block; white-space: nowrap; background: #fbbf24; color: #020617; border: 2px solid #020617;" class="px-2 py-0.5 rounded-md font-black text-[11px] shadow-lg leading-none">★ ${activeLabel}</div>`;
          layerObj.bindTooltip(labelHtml, {
            permanent: true,
            direction: 'center',
            className: 'preview-map-clean-tooltip pointer-events-none'
          });
        }
      });
      activeLayer.addTo(group);
    }

    // Auto-zoom whenever the matched active parcel or rotation changes
    const autoZoomKey = `${matchedActiveEntry?.uid || activeSpanNorm || 'none'}__${Math.round(effectiveRotationAngle)}`;
    if (matchedActiveEntry && lastAutoZoomKeyRef.current !== autoZoomKey) {
      lastAutoZoomKeyRef.current = autoZoomKey;
      setTimeout(() => zoomToActiveParcel(), 60);
    } else if (!matchedActiveEntry && activeSpanTowerSegment && lastAutoZoomKeyRef.current !== autoZoomKey) {
      // Even if a specific parcel isn't matched in GeoJSON yet, center directly on the active Span's tower midpoint!
      const eps = parseSpanEndpoints(activeRecord.SPAN || '');
      const t1 = eps.length >= 2 ? allTowerFeatures.find(tf => tf.token?.canonicalId === eps[0].canonicalId) : null;
      const t2 = eps.length >= 2 ? allTowerFeatures.find(tf => tf.token?.canonicalId === eps[eps.length - 1].canonicalId) : null;
      if (t1 && t2) {
        lastAutoZoomKeyRef.current = autoZoomKey;
        map.setView([(t1.lat + t2.lat) / 2, (t1.lng + t2.lng) / 2], 17.5, { animate: true });
      }
    } else if (!matchedActiveEntry && indexedBidangFeatures.length > 0 && lastAutoZoomKeyRef.current !== 'fallback_all') {
      // Fit to Desa or project overview when no specific parcel is selected yet
      const desaFeatures = activeDesaNorm
        ? indexedBidangFeatures.filter(f => f.desaNorm === activeDesaNorm)
        : indexedBidangFeatures.slice(0, 60);
      if (desaFeatures.length > 0) {
        const b = L.latLngBounds([]);
        desaFeatures.slice(0, 60).forEach(f => b.extend([f.bbox.centroid.lat, f.bbox.centroid.lng]));
        if (b.isValid()) {
          lastAutoZoomKeyRef.current = 'fallback_all';
          map.setView(b.getCenter(), 16, { animate: false });
        }
      }
    }
  }, [
    isExpanded,
    indexedBidangFeatures,
    matchedActiveEntry,
    adjacentUidSet,
    adjacentNeighbors,
    loadedGeoJSONs,
    activeDesaNorm,
    activeSpanNorm,
    activeRecord.NOBID,
    effectiveRotationAngle,
    showBoundaryFill,
    resolveDbRecordForFeature,
    activeSpanTowerSegment,
    activeRecord.SPAN,
    allTowerFeatures,
    zoomToActiveParcel
  ]);

  // Clear neighbor info popup when active parcel changes
  useEffect(() => {
    setSelectedNeighborPopup(null);
  }, [matchedActiveEntry?.uid]);

  // Highlight clicked neighbor parcel cleanly on map without moving/jumping the camera
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (selectedHighlightRef.current) {
      try {
        map.removeLayer(selectedHighlightRef.current);
      } catch {}
      selectedHighlightRef.current = null;
    }

    if (!isExpanded || !selectedNeighborPopup?.feature) return;

    try {
      const hl = L.geoJSON(selectedNeighborPopup.feature, {
        interactive: false,
        style: () => ({
          color: '#ffffff',
          weight: 4,
          opacity: 1,
          dashArray: '6 4',
          fillColor: '#38bdf8',
          fillOpacity: 0.24
        })
      }).addTo(map);
      selectedHighlightRef.current = hl;
    } catch {}

    return () => {
      if (selectedHighlightRef.current && mapRef.current) {
        try {
          mapRef.current.removeLayer(selectedHighlightRef.current);
        } catch {}
        selectedHighlightRef.current = null;
      }
    };
  }, [isExpanded, selectedNeighborPopup]);

  const hasAnyGeoJSON = loadedGeoJSONs.some(l => Array.isArray(l?.data?.features) && l.data.features.length > 0);
  const parcelNeighborsOnly = adjacentNeighbors.filter(n => n.kind === 'parcel');
  const infraNeighborsOnly = adjacentNeighbors.filter(n => n.kind !== 'parcel');

  const wrapperClass = isFullPage
    ? 'fixed inset-0 z-[9999] bg-slate-950 flex flex-col p-3 sm:p-4 animate-fadeIn'
    : `${
        isPinned ? 'sticky top-[68px] z-30 shadow-2xl shadow-slate-950/90 ring-1 ring-amber-400/40' : 'relative'
      } rounded-2xl border border-amber-500/30 bg-slate-900/95 backdrop-blur-md overflow-hidden transition-all`;

  const mapViewportHeightClass = isFullPage
    ? 'flex-1 min-h-[360px]'
    : isPinned
    ? 'h-[225px] sm:h-[255px]'
    : 'h-[280px] sm:h-[330px]';

  return (
    <div className={wrapperClass}>
      <style>{`
        .preview-map-clean-tooltip {
          background: transparent !important;
          border: none !important;
          box-shadow: none !important;
          padding: 0 !important;
        }
        .preview-map-clean-tooltip::before {
          display: none !important;
        }
        .preview-map-clean-divicon {
          background: transparent !important;
          border: none !important;
          box-shadow: none !important;
        }
        .preview-map-viewport .leaflet-interactive:focus,
        .preview-map-viewport .leaflet-container:focus {
          outline: none !important;
        }
      `}</style>
      {/* Compact Header Toolbar */}
      <div className="px-3.5 py-2.5 bg-slate-950/90 border-b border-white/10 flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-amber-500/15 border border-amber-500/35 flex items-center justify-center text-amber-400 shrink-0">
            <MapIcon className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-black text-white tracking-tight">
                Peta Bidang &amp; Citra COG
              </span>
              {matchedActiveEntry ? (
                <span className="px-2 py-0.5 rounded-md bg-amber-400 text-slate-950 text-[10px] font-black font-mono">
                  ★ No. {activeRecord.NOBID || matchedActiveEntry.displayLabel}
                  {activeRecord.NAMA ? ` · ${activeRecord.NAMA}` : ''}
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-md bg-slate-800 text-slate-300 text-[10px] font-semibold">
                  {activeRecord.NOBID
                    ? `Belum cocok di GeoJSON (${activeRecord.DESA || '-'} / No.${activeRecord.NOBID})`
                    : 'Pilih bidang untuk highlight otomatis'}
                </span>
              )}
              {activeGisAreaM2 !== null && (
                <span className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[10px] font-mono font-bold">
                  GIS: {activeGisAreaM2.toFixed(isBangkinangProjectName(activeProjectName) ? 2 : 1)} m²
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Action Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Base map quick switcher */}
          {isExpanded && (
            <div className="inline-flex rounded-lg bg-slate-900 border border-white/10 p-0.5 text-[10px] font-bold">
              <button
                type="button"
                onClick={() => setBaseMapType('satellite')}
                className={`px-2 py-1 rounded-md transition-all cursor-pointer ${
                  baseMapType === 'satellite' ? 'bg-amber-500 text-slate-950 font-black' : 'text-slate-300 hover:text-white'
                }`}
              >
                Satelit
              </button>
              <button
                type="button"
                onClick={() => setBaseMapType('hybrid')}
                className={`px-2 py-1 rounded-md transition-all cursor-pointer ${
                  baseMapType === 'hybrid' ? 'bg-amber-500 text-slate-950 font-black' : 'text-slate-300 hover:text-white'
                }`}
              >
                Hybrid
              </button>
              <button
                type="button"
                onClick={() => setBaseMapType('osm')}
                className={`px-2 py-1 rounded-md transition-all cursor-pointer ${
                  baseMapType === 'osm' ? 'bg-amber-500 text-slate-950 font-black' : 'text-slate-300 hover:text-white'
                }`}
              >
                Sket
              </button>
            </div>
          )}

          {/* Citra COG Toggle + Opacity */}
          {isExpanded && cogConfig?.fileId && (
            <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-slate-900 border border-emerald-500/30">
              <button
                type="button"
                onClick={() => setCogEnabled(prev => !prev)}
                className={`inline-flex items-center gap-1 text-[10px] font-black cursor-pointer ${
                  cogEnabled ? 'text-emerald-300' : 'text-slate-400'
                }`}
                title="Aktifkan / Matikan Citra Foto Udara COG"
              >
                {cogActiveTiles > 0 ? (
                  <Loader2 className="w-3 h-3 animate-spin text-emerald-400" />
                ) : (
                  <Satellite className="w-3 h-3" />
                )}
                <span>COG {cogEnabled ? 'ON' : 'OFF'}</span>
              </button>
              {cogEnabled && (
                <input
                  type="range"
                  min={0.2}
                  max={1}
                  step={0.1}
                  value={cogOpacity}
                  onChange={(e) => setCogOpacity(parseFloat(e.target.value))}
                  className="w-12 h-1 accent-emerald-400 cursor-pointer"
                  title={`Transparansi COG: ${Math.round(cogOpacity * 100)}%`}
                />
              )}
            </div>
          )}

          {/* Auto-Rotate Horizontal Toggle & 180° Flip */}
          {isExpanded && (
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                onClick={() => setAutoRotateEnabled(prev => !prev)}
                className={`px-2 py-1 rounded-lg border text-[10px] font-extrabold flex items-center gap-1 transition-all cursor-pointer ${
                  autoRotateEnabled
                    ? 'bg-sky-500/15 border-sky-500/45 text-sky-300'
                    : 'bg-slate-900 border-white/10 text-slate-400 hover:text-white'
                }`}
                title={`Auto-Rotasi Horizontal ala Form Invent (${autoRotationInfo.label}: ${effectiveRotationAngle.toFixed(0)}°)`}
              >
                <RotateCw className="w-3 h-3" />
                <span>{autoRotateEnabled ? `Datar (${effectiveRotationAngle.toFixed(0)}°)` : 'Utara (0°)'}</span>
              </button>
              {autoRotateEnabled && (
                <button
                  type="button"
                  onClick={() => setFlip180(prev => !prev)}
                  className="px-1.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-white/10 text-slate-300 hover:text-white text-[10px] font-bold cursor-pointer"
                  title="Balik Arah Peta 180°"
                >
                  180°
                </button>
              )}
            </div>
          )}

          {/* Fill Opacity Toggle (Batas Saja vs Isi Tipis) */}
          {isExpanded && (
            <button
              type="button"
              onClick={() => setShowBoundaryFill(prev => !prev)}
              className={`px-2 py-1 rounded-lg border text-[10px] font-bold flex items-center gap-1 transition-all cursor-pointer ${
                showBoundaryFill
                  ? 'bg-amber-500/20 border-amber-400/40 text-amber-200'
                  : 'bg-slate-900 border-white/10 text-slate-300 hover:text-white'
              }`}
              title="Ubah ketebalan warna isian bidang agar citra COG terlihat jelas"
            >
              {showBoundaryFill ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
              <span className="hidden md:inline">{showBoundaryFill ? 'Isi Warna' : 'Batas Saja'}</span>
            </button>
          )}

          {/* Pin Peta (Sticky saat scroll form) */}
          {!isFullPage && (
            <button
              type="button"
              onClick={togglePin}
              className={`px-2.5 py-1 rounded-lg border text-[10px] font-black flex items-center gap-1 transition-all cursor-pointer ${
                isPinned
                  ? 'bg-amber-500 text-slate-950 border-amber-300 shadow-md shadow-amber-500/25'
                  : 'bg-slate-900 hover:bg-slate-800 border-white/15 text-slate-200'
              }`}
              title={isPinned ? 'Lepas Pin (Peta ikut ter-scroll)' : 'Pin Peta di atas saat scroll pengisian form'}
            >
              {isPinned ? <Pin className="w-3 h-3" /> : <PinOff className="w-3 h-3" />}
              <span>{isPinned ? 'Di-Pin' : 'Pin Peta'}</span>
            </button>
          )}

          {/* Full Page Toggle */}
          {isExpanded && (
            <button
              type="button"
              onClick={() => setIsFullPage(prev => !prev)}
              className={`px-2 py-1 rounded-lg border text-[10px] font-bold flex items-center gap-1 transition-all cursor-pointer ${
                isFullPage
                  ? 'bg-rose-500 hover:bg-rose-400 text-white border-rose-400'
                  : 'bg-slate-900 hover:bg-slate-800 border-white/10 text-slate-200'
              }`}
              title={isFullPage ? 'Keluar Layar Penuh (Esc)' : 'Perbesar Peta Layar Penuh'}
            >
              {isFullPage ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{isFullPage ? 'Minimize (Esc)' : 'Penuh'}</span>
            </button>
          )}

          {/* Collapse / Expand Toggle */}
          {!isFullPage && (
            <button
              type="button"
              onClick={() => setIsExpanded(prev => !prev)}
              className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-white/10 text-slate-200 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
              title={isExpanded ? 'Lipat Peta sementara' : 'Tampilkan Peta'}
            >
              {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              <span>{isExpanded ? 'Lipat' : 'Buka Peta'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Map Body */}
      {isExpanded && (
        <div
          className={`preview-map-viewport relative w-full ${mapViewportHeightClass} flex items-center justify-center bg-slate-950`}
          style={{ overflow: 'clip' }}
        >
          {/* Oversized Rotated Container (exact Form Invent horizontal alignment pattern) */}
          <div
            className="w-[340%] h-[460%] shrink-0 transition-transform duration-300 origin-center flex items-center justify-center"
            style={{ transform: `rotate(${effectiveRotationAngle}deg)` }}
          >
            <div ref={mapContainerRef} className="w-full h-full z-0" />
          </div>

          {/* Upright Floating Compass Arrow (Top-Left) */}
          <div className="absolute top-2.5 left-2.5 z-[450] flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-slate-950/85 border border-white/15 backdrop-blur-md shadow-lg pointer-events-none">
            <div
              className="w-6 h-6 rounded-full border border-white/30 bg-slate-900 flex items-center justify-center transition-transform duration-300"
              style={{ transform: `rotate(${effectiveRotationAngle}deg)` }}
            >
              <ArrowUp className="w-3.5 h-3.5 text-rose-400" />
            </div>
            <div className="leading-tight">
              <div className="text-[9px] font-black text-white uppercase tracking-wider">Utara (N)</div>
              <div className="text-[9px] font-mono text-slate-300">
                {autoRotateEnabled ? `${autoRotationInfo.label}` : '0° Normal'}
              </div>
            </div>
          </div>

          {/* Upright Custom Zoom & Recenter Controls (Top-Right) */}
          <div className="absolute top-2.5 right-2.5 z-[450] flex flex-col gap-1.5">
            {isFullPage && (
              <button
                type="button"
                onClick={() => setIsFullPage(false)}
                className="px-2.5 py-1.5 rounded-xl bg-rose-600/95 hover:bg-rose-500 text-white text-[11px] font-black shadow-lg flex items-center gap-1.5 cursor-pointer border border-rose-300/40"
              >
                <Minimize2 className="w-3.5 h-3.5" />
                <span>Minimize (Esc)</span>
              </button>
            )}
            <div className="flex flex-col rounded-xl bg-slate-950/85 border border-white/15 backdrop-blur-md shadow-lg overflow-hidden self-end">
              <button
                type="button"
                onClick={() => mapRef.current?.zoomIn(0.75)}
                className="p-2 text-slate-200 hover:bg-white/10 hover:text-white border-b border-white/10 cursor-pointer"
                title="Perbesar (+)"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => mapRef.current?.zoomOut(0.75)}
                className="p-2 text-slate-200 hover:bg-white/10 hover:text-white border-b border-white/10 cursor-pointer"
                title="Perkecil (-)"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => zoomToActiveParcel()}
                disabled={!matchedActiveEntry}
                className="p-2 text-amber-400 hover:bg-amber-500/20 disabled:opacity-40 cursor-pointer"
                title="Fokus & Zoom ke Bidang yang Sedang Diisi"
              >
                <Crosshair className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* COG Status / Error / Hint Pill (Bottom-Left) */}
          <div className="absolute bottom-2.5 left-2.5 z-[450] flex flex-wrap items-center gap-1.5 max-w-[75%]">
            {cogError ? (
              <div className="px-2.5 py-1 rounded-lg bg-rose-950/90 border border-rose-400/40 text-rose-200 text-[10px] font-semibold flex items-center gap-1.5 shadow-md">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">COG: {cogError}</span>
              </div>
            ) : cogConfig?.fileId && cogEnabled && cogMeta ? (
              <div className="px-2 py-0.5 rounded-lg bg-emerald-950/85 border border-emerald-400/35 text-emerald-200 text-[9px] font-bold flex items-center gap-1 shadow">
                <Satellite className="w-3 h-3 text-emerald-400" />
                <span>Citra COG Aktif ({cogMeta.width}×{cogMeta.height}px)</span>
              </div>
            ) : !cogConfig?.fileId ? (
              <div className="px-2 py-0.5 rounded-lg bg-slate-950/80 border border-white/10 text-slate-300 text-[9px] font-medium">
                Citra COG belum diatur untuk jalur ini (memakai Satelit)
              </div>
            ) : null}

            {!hasAnyGeoJSON && (
              <div className="px-2.5 py-1 rounded-lg bg-amber-950/90 border border-amber-400/40 text-amber-200 text-[10px] font-semibold">
                Layer GeoJSON bidang belum dimuat untuk jalur ini.
              </div>
            )}
          </div>

          {/* Interactive Neighbor Info Popover (Bottom-Right when clicking a neighbor on map or chip) */}
          {selectedNeighborPopup && (
            <div className="absolute bottom-2.5 right-2.5 z-[460] w-64 max-w-[85vw] p-3 rounded-xl bg-slate-950/95 border border-sky-400/50 shadow-2xl backdrop-blur-md text-xs animate-fadeIn">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/40 text-sky-300 font-black font-mono text-[10px]">
                      No. {selectedNeighborPopup.nobid}
                    </span>
                    <span className="text-[10px] font-bold text-slate-400">
                      {selectedNeighborPopup.compassDir}
                      {selectedNeighborPopup.screenDir !== '-' ? ` (${selectedNeighborPopup.screenDir})` : ''}
                    </span>
                  </div>
                  <div className="font-extrabold text-white mt-1 truncate">
                    {selectedNeighborPopup.nama}
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">
                    Desa {selectedNeighborPopup.desa} · {selectedNeighborPopup.span}
                    {selectedNeighborPopup.luas ? ` · ${selectedNeighborPopup.luas} m²` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedNeighborPopup(null)}
                  className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
                >
                  ×
                </button>
              </div>
              {selectedNeighborPopup.matchedRecord && onSelectNeighborRecord && (
                <button
                  type="button"
                  onClick={() => {
                    const target = selectedNeighborPopup.matchedRecord!;
                    const ok = window.confirm(
                      `Buka bidang tetangga No. ${target.NOBID} (${target.NAMA}) ke Formulir Edit?\n\nPastikan perubahan pada bidang saat ini sudah disimpan terlebih dahulu.`
                    );
                    if (ok) {
                      onSelectNeighborRecord(target);
                      setSelectedNeighborPopup(null);
                    }
                  }}
                  className="mt-2.5 w-full py-1.5 px-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white-keep font-black text-[10px] flex items-center justify-center gap-1 transition-all cursor-pointer shadow-sm"
                >
                  <ExternalLink className="w-3 h-3" />
                  <span>Buka Bidang Ini di Form</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Compact Note Tetangga Bidang (Always visible right below map or even when collapsed!) */}
      <div className="px-3.5 py-2 bg-slate-950/85 border-t border-white/10 flex flex-wrap items-center gap-1.5 text-[11px] shrink-0">
        <div className="inline-flex items-center gap-1.5 font-extrabold text-sky-300 shrink-0 mr-1">
          <Users className="w-3.5 h-3.5 text-sky-400" />
          <span>
            Tetangga Bersebelahan
            {matchedActiveEntry ? ` (${parcelNeighborsOnly.length}${infraNeighborsOnly.length > 0 ? `+${infraNeighborsOnly.length}` : ''})` : ''}:
          </span>
        </div>

        {!matchedActiveEntry ? (
          <span className="text-slate-400 text-[11px] italic">
            Pilih bidang (atau isi Desa, Span &amp; No. Bidang) untuk melihat nomor bidang &amp; pemilik yang bersebelahan.
          </span>
        ) : adjacentNeighbors.length === 0 ? (
          <span className="text-slate-400 text-[11px] italic">
            Tidak terdeteksi bidang tetangga yang menempel langsung (radius ≤12m) pada GeoJSON.
          </span>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            {adjacentNeighbors.map((nb) => {
              const isSelected = selectedNeighborPopup?.id === nb.id;
              const chipColor =
                nb.kind === 'road'
                  ? 'bg-rose-500/15 border-rose-500/45 text-rose-300 hover:bg-rose-500/25'
                  : nb.kind === 'water'
                  ? 'bg-cyan-500/15 border-cyan-500/45 text-cyan-300 hover:bg-cyan-500/25'
                  : isSelected
                  ? 'bg-sky-600 text-white-keep border-sky-400 ring-2 ring-sky-400/50 shadow-sm'
                  : 'bg-sky-500/15 border-sky-500/45 text-sky-300 hover:bg-sky-500/25';
              return (
                <button
                  key={nb.id}
                  type="button"
                  onClick={() => {
                    setSelectedNeighborPopup(prev => (prev?.id === nb.id ? null : nb));
                  }}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] transition-colors cursor-pointer ${chipColor}`}
                  title={`Klik untuk sorot & lihat info • ${nb.nobid} (${nb.nama}) · Arah ${nb.compassDir} (${nb.screenDir} di peta)`}
                >
                  <span className="font-mono font-black">
                    {nb.kind === 'parcel' ? `No.${nb.nobid}` : nb.nobid}
                  </span>
                  <span className="opacity-75">·</span>
                  <span className="font-extrabold max-w-[160px] truncate">{nb.nama}</span>
                  <span className="text-[10px] opacity-85 font-bold">
                    ({nb.compassDir})
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
