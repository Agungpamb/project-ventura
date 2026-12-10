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

function normalizeTowerToken(raw: string): { canonicalId: string; displayName: string; sortNum: number } | null {
  const s = String(raw || '').trim().toUpperCase();
  if (!s) return null;
  const tMatch = s.match(/^(?:TOWER\s*|T\.?\s*)(\d+)([A-Z]?)$/i);
  if (tMatch) {
    const num = parseInt(tMatch[1], 10);
    const suf = (tMatch[2] || '').toUpperCase();
    return { canonicalId: `T${num}${suf}`, displayName: `T.${num}${suf}`, sortNum: num };
  }
  const numOnly = s.match(/^(\d+)([A-Z]?)$/);
  if (numOnly) {
    const num = parseInt(numOnly[1], 10);
    const suf = (numOnly[2] || '').toUpperCase();
    return { canonicalId: `T${num}${suf}`, displayName: `T.${num}${suf}`, sortNum: num };
  }
  const cleanAlnum = s.replace(/[^A-Z0-9]/g, '');
  if (!cleanAlnum) return null;
  const embeddedNum = cleanAlnum.match(/(\d+)/);
  return {
    canonicalId: cleanAlnum,
    displayName: s,
    sortNum: embeddedNum ? parseInt(embeddedNum[1], 10) : 999999
  };
}

function parseSpanEndpoints(spanName: string): { canonicalId: string; displayName: string; sortNum: number }[] {
  if (!spanName) return [];
  const cleaned = String(spanName).trim().toUpperCase().replace(/^SPAN\s+/i, '');
  const parts = cleaned.split(/\s*(?:-|–|—|_|TO|KE|\/)\s*/i).map(p => p.trim()).filter(Boolean);
  const endpoints: { canonicalId: string; displayName: string; sortNum: number }[] = [];
  for (const part of parts) {
    const tok = normalizeTowerToken(part);
    if (tok && !endpoints.some(e => e.canonicalId === tok.canonicalId)) {
      endpoints.push(tok);
    }
  }
  return endpoints;
}

function extractFeatureTowerLabel(props: any, layer?: LoadedGeoJSON): string {
  if (!props) return '';
  if (layer?.fieldMapping?.nama && props[layer.fieldMapping.nama]) {
    return String(props[layer.fieldMapping.nama]).trim();
  }
  return (
    findPropCaseInsensitive(props, ['tower', 'no_tower', 'notower', 'tapak', 'tiang', 'kode_tower', 'name', 'nama', 'label', 'kode', 'no']) ||
    ''
  );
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

  // Build lookup map of DB records by normalized key for fast neighbor owner lookup
  const dbRecordLookup = useMemo(() => {
    const byDesaSpanNobid = new Map<string, LandRecord>();
    const byDesaNobid = new Map<string, LandRecord>();
    const byCode = new Map<string, LandRecord>();

    for (const r of records) {
      const nDesa = normalizeDesa(r.DESA || '');
      const nSpan = normalizeSpan(r.SPAN || '');
      const nNobid = normalizeNobid(r.NOBID || '');
      const nCode = String(r.CODE || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (nCode) byCode.set(nCode, r);
      if (nDesa && nSpan && nNobid) byDesaSpanNobid.set(`${nDesa}__${nSpan}__${nNobid}`, r);
      if (nDesa && nNobid && !byDesaNobid.has(`${nDesa}__${nNobid}`)) {
        byDesaNobid.set(`${nDesa}__${nNobid}`, r);
      }
    }
    return { byDesaSpanNobid, byDesaNobid, byCode };
  }, [records]);

  const activeDesaNorm = useMemo(() => normalizeDesa(activeRecord.DESA || ''), [activeRecord.DESA]);
  const activeSpanNorm = useMemo(() => normalizeSpan(activeRecord.SPAN || ''), [activeRecord.SPAN]);
  const activeNobidNorm = useMemo(() => normalizeNobid(activeRecord.NOBID || ''), [activeRecord.NOBID]);
  const activeCodeNorm = useMemo(
    () => String(activeRecord.CODE || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, ''),
    [activeRecord.CODE]
  );

  // Extract all polygon (bidang) features across loadedGeoJSONs with normalized metadata
  const indexedBidangFeatures = useMemo(() => {
    const list: Array<{
      uid: string;
      feature: any;
      layer: LoadedGeoJSON;
      desaRaw: string;
      spanRaw: string;
      nobidRaw: string;
      codeRaw: string;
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
        const desaRaw = fm.desa ? String(props[fm.desa] || '').trim() : findPropCaseInsensitive(props, ['desa', 'village', 'kelurahan', 'ds']);
        const spanRaw = fm.span ? String(props[fm.span] || '').trim() : findPropCaseInsensitive(props, ['span', 'section', 'jalur', 'tower']);
        const nobidRaw = fm.nobid ? String(props[fm.nobid] || '').trim() : findPropCaseInsensitive(props, ['nobid', 'no_bidang', 'no_persil', 'no_bid', 'nomor', 'no', 'bidang', 'fid', 'id']);
        const codeRaw = fm.code ? String(props[fm.code] || '').trim() : findPropCaseInsensitive(props, ['code', 'kode', 'id_unik']);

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

        list.push({
          uid: `${layer.id}_${lIdx}_${fIdx}`,
          feature: feat,
          layer,
          desaRaw,
          spanRaw,
          nobidRaw,
          codeRaw,
          desaNorm: normalizeDesa(desaRaw),
          spanNorm: normalizeSpan(spanRaw),
          nobidNorm: normalizeNobid(nobidRaw),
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
  }, [loadedGeoJSONs]);

  // Match the currently edited/selected parcel in FormInput
  const matchedActiveEntry = useMemo(() => {
    if (!activeDesaNorm && !activeSpanNorm && !activeNobidNorm && !activeCodeNorm) return null;
    if (indexedBidangFeatures.length === 0) return null;

    // 1. Exact CODE match
    if (activeCodeNorm) {
      const mCode = indexedBidangFeatures.find(item => item.codeNorm && item.codeNorm === activeCodeNorm);
      if (mCode) return mCode;
    }

    // 2. Exact DESA + SPAN + NOBID match
    if (activeDesaNorm && activeSpanNorm && activeNobidNorm) {
      const mExact = indexedBidangFeatures.find(
        item =>
          item.desaNorm === activeDesaNorm &&
          item.spanNorm === activeSpanNorm &&
          item.nobidNorm === activeNobidNorm
      );
      if (mExact) return mExact;
    }

    // 3. DESA + NOBID match (if span string slightly differs in GeoJSON)
    if (activeDesaNorm && activeNobidNorm) {
      const mDesaNobid = indexedBidangFeatures.find(
        item => item.desaNorm === activeDesaNorm && item.nobidNorm === activeNobidNorm
      );
      if (mDesaNobid) return mDesaNobid;
    }

    // 4. SPAN + NOBID match
    if (activeSpanNorm && activeNobidNorm) {
      const mSpanNobid = indexedBidangFeatures.find(
        item => item.spanNorm === activeSpanNorm && item.nobidNorm === activeNobidNorm
      );
      if (mSpanNobid) return mSpanNobid;
    }

    return null;
  }, [indexedBidangFeatures, activeDesaNorm, activeSpanNorm, activeNobidNorm, activeCodeNorm]);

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

  // Compute automatic horizontal rotation angle (Form Invent style: Tower Kecil Kiri -> Tower Besar Kanan)
  const autoRotationInfo = useMemo(() => {
    const targetSpanStr = activeRecord.SPAN || matchedActiveEntry?.spanRaw || '';
    const targetDesaNorm = activeDesaNorm || matchedActiveEntry?.desaNorm || '';
    const targetSpanNorm = activeSpanNorm || matchedActiveEntry?.spanNorm || '';

    // 1. Primary: Match Tower Kecil & Tower Besar from Point/Tower GeoJSON layers
    const endpoints = parseSpanEndpoints(targetSpanStr);
    if (endpoints.length >= 2) {
      const foundTowers: Array<{ canonicalId: string; displayName: string; sortNum: number; lat: number; lng: number }> = [];
      loadedGeoJSONs.forEach(layer => {
        if (!layer?.data?.features) return;
        const isTowerLayer = layer.type === 'tower' || /tower|tapak|tiang|titik/i.test(layer.name || '');
        if (!isTowerLayer) return;

        layer.data.features.forEach((f: any) => {
          const gType = f?.geometry?.type || '';
          if (gType === 'LineString' || gType === 'MultiLineString') return;
          const label = extractFeatureTowerLabel(f.properties, layer);
          const tok = normalizeTowerToken(label);
          if (!tok) return;
          const ep = endpoints.find(e => e.canonicalId === tok.canonicalId);
          if (!ep || foundTowers.some(ft => ft.canonicalId === ep.canonicalId)) return;

          const pts = collectFeatureLngLatCoords(f.geometry);
          const bb = getFeatureBBoxAndCentroid(pts);
          if (bb) {
            foundTowers.push({
              canonicalId: ep.canonicalId,
              displayName: ep.displayName,
              sortNum: ep.sortNum,
              lat: bb.centroid.lat,
              lng: bb.centroid.lng
            });
          }
        });
      });

      if (foundTowers.length >= 2) {
        foundTowers.sort((a, b) => a.sortNum - b.sortNum);
        const t1 = foundTowers[0];
        const t2 = foundTowers[foundTowers.length - 1];
        const m1 = wgs84ToWebMercator(t1.lat, t1.lng);
        const m2 = wgs84ToWebMercator(t2.lat, t2.lng);
        const dx = m2.x - m1.x;
        const dy = m2.y - m1.y;
        if (Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6) {
          const deg = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
          return { deg, label: `${t1.displayName} → ${t2.displayName}` };
        }
      }
    }

    // 2. Fallback: Nearest segment in Jalur ROW layer (excluding Line Tapak Tower ☒)
    if (matchedActiveEntry) {
      const cLng = matchedActiveEntry.bbox.centroid.lng;
      const cLat = matchedActiveEntry.bbox.centroid.lat;
      let bestSeg: { p1: [number, number]; p2: [number, number]; distSq: number } | null = null;

      loadedGeoJSONs.forEach(layer => {
        if (!layer?.data?.features) return;
        const isTapakLine = layer.type === 'jalur' && /tower|tapak|tiang/i.test(layer.name || '');
        const isJalur = (layer.type === 'jalur' && !isTapakLine) || (/jalur|as_tower|astower|koridor/i.test(layer.name || '') && !isTapakLine);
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
              const dx = Number(b[0]) - Number(a[0]);
              const dy = Number(b[1]) - Number(a[1]);
              const lenSq = dx * dx + dy * dy;
              if (lenSq < 1e-12) continue;
              const t = Math.max(0, Math.min(1, ((cLng - Number(a[0])) * dx + (cLat - Number(a[1])) * dy) / lenSq));
              const dSq = Math.pow(cLng - (Number(a[0]) + t * dx), 2) + Math.pow(cLat - (Number(a[1]) + t * dy), 2);
              if (!bestSeg || dSq < bestSeg.distSq) {
                bestSeg = { p1: [Number(a[0]), Number(a[1])], p2: [Number(b[0]), Number(b[1])], distSq: dSq };
              }
            }
          }
        });
      });

      if (bestSeg) {
        const seg = bestSeg as { p1: [number, number]; p2: [number, number]; distSq: number };
        const m1 = wgs84ToWebMercator(seg.p1[1], seg.p1[0]);
        const m2 = wgs84ToWebMercator(seg.p2[1], seg.p2[0]);
        const deg = ((Math.atan2(m2.y - m1.y, m2.x - m1.x) * 180) / Math.PI + 360) % 360;
        return { deg, label: 'Arah Jalur ROW' };
      }
    }

    // 3. Fallback: Principal axis of all parcels in the same Span
    const spanPts: { x: number; y: number }[] = [];
    if (targetSpanNorm) {
      indexedBidangFeatures.forEach(item => {
        if (item.spanNorm === targetSpanNorm && (!targetDesaNorm || item.desaNorm === targetDesaNorm)) {
          const m = wgs84ToWebMercator(item.bbox.centroid.lat, item.bbox.centroid.lng);
          spanPts.push(m);
        }
      });
    }
    // If span has <2 parcels, fall back to active parcel vertices
    if (spanPts.length < 2 && matchedActiveEntry) {
      matchedActiveEntry.pts.forEach(([lng, lat]) => {
        spanPts.push(wgs84ToWebMercator(lat, lng));
      });
    }

    if (spanPts.length >= 2) {
      let maxD = -1;
      let p1 = spanPts[0];
      let p2 = spanPts[1];
      const step = Math.max(1, Math.floor(spanPts.length / 80));
      for (let i = 0; i < spanPts.length; i += step) {
        for (let j = i + 1; j < spanPts.length; j += step) {
          const d = Math.hypot(spanPts[j].x - spanPts[i].x, spanPts[j].y - spanPts[i].y);
          if (d > maxD) {
            maxD = d;
            p1 = spanPts[i];
            p2 = spanPts[j];
          }
        }
      }
      if (maxD > 1e-6) {
        const deg = ((Math.atan2(p2.y - p1.y, p2.x - p1.x) * 180) / Math.PI + 360) % 360;
        return { deg, label: 'Sumbu Span' };
      }
    }

    return { deg: 0, label: 'Utara (0°)' };
  }, [activeRecord.SPAN, activeDesaNorm, activeSpanNorm, matchedActiveEntry, loadedGeoJSONs, indexedBidangFeatures]);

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

        // Cross-match with DB records for accurate owner NAMA & LUAS
        let matchedDbRec: LandRecord | null = null;
        if (item.codeNorm) {
          matchedDbRec = dbRecordLookup.byCode.get(item.codeNorm) || null;
        }
        if (!matchedDbRec && item.desaNorm && item.spanNorm && item.nobidNorm) {
          matchedDbRec = dbRecordLookup.byDesaSpanNobid.get(`${item.desaNorm}__${item.spanNorm}__${item.nobidNorm}`) || null;
        }
        if (!matchedDbRec && item.desaNorm && item.nobidNorm) {
          matchedDbRec = dbRecordLookup.byDesaNobid.get(`${item.desaNorm}__${item.nobidNorm}`) || null;
        }

        const props = item.feature.properties || {};
        const fallbackOwner = findPropCaseInsensitive(props, ['nama', 'pemilik', 'owner', 'name']);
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
          span: matchedDbRec?.SPAN || item.spanRaw || activeRecord.SPAN || '-',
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
  }, [matchedActiveEntry, indexedBidangFeatures, dbRecordLookup, effectiveRotationAngle, activeRecord.DESA, activeRecord.SPAN]);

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
      scrollWheelZoom: false
    });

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
          if (item.displayLabel && (isNeighbor || isSameSpan)) {
            const labelHtml = isNeighbor
              ? `<div style="transform: rotate(${-effectiveRotationAngle}deg); transform-origin: center; display: inline-block; white-space: nowrap;" class="px-1.5 py-0.5 rounded bg-sky-950/90 border border-sky-300/80 text-sky-200 font-black text-[10px] shadow-md leading-none">${item.displayLabel}</div>`
              : `<div style="transform: rotate(${-effectiveRotationAngle}deg); transform-origin: center; display: inline-block; white-space: nowrap;" class="px-1 py-0.5 rounded bg-slate-950/75 text-slate-200 font-bold text-[9px] leading-none">${item.displayLabel}</div>`;
            layerObj.bindTooltip(labelHtml, {
              permanent: true,
              direction: 'center',
              className: 'bg-transparent border-0 shadow-none p-0 pointer-events-none'
            });
          }

          layerObj.on('click', (e: any) => {
            if (e?.originalEvent) e.originalEvent.stopPropagation();
            const matchedNeighbor = adjacentNeighbors.find(n => n.id === item.uid);
            if (matchedNeighbor) {
              setSelectedNeighborPopup(matchedNeighbor);
              return;
            }
            // Also allow inspecting non-adjacent nearby parcels cleanly
            const dbRec =
              (item.codeNorm && dbRecordLookup.byCode.get(item.codeNorm)) ||
              (item.desaNorm && item.spanNorm && item.nobidNorm && dbRecordLookup.byDesaSpanNobid.get(`${item.desaNorm}__${item.spanNorm}__${item.nobidNorm}`)) ||
              (item.desaNorm && item.nobidNorm && dbRecordLookup.byDesaNobid.get(`${item.desaNorm}__${item.nobidNorm}`)) ||
              null;

            setSelectedNeighborPopup({
              id: item.uid,
              nobid: item.displayLabel || dbRec?.NOBID || '-',
              nama: dbRec?.NAMA || findPropCaseInsensitive(item.feature.properties, ['nama', 'pemilik', 'name']) || 'Bidang Sekitar',
              desa: dbRec?.DESA || item.desaRaw || '-',
              span: dbRec?.SPAN || item.spanRaw || '-',
              luas: dbRec?.LUAS || '',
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
                className: 'bg-transparent border-0',
                html: hasLineTapakTower
                  ? `<div style="transform: rotate(${-effectiveRotationAngle}deg); transform-origin: center;" class="flex items-center justify-center pointer-events-none"><span class="bg-red-600/95 text-white font-black text-[9px] px-1.5 py-0.5 rounded shadow border border-white whitespace-nowrap leading-none">${towerLabel}</span></div>`
                  : `<div style="transform: rotate(${-effectiveRotationAngle}deg); transform-origin: center;" class="flex flex-col items-center justify-center pointer-events-none"><span class="bg-red-600/95 text-white font-black text-[9px] px-1.5 py-0.5 rounded shadow border border-white whitespace-nowrap leading-none">${towerLabel}</span></div>`,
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
        onEachFeature: (_feat, layerObj) => {
          const activeLabel = activeRecord.NOBID || matchedActiveEntry.displayLabel || '?';
          const labelHtml = `<div style="transform: rotate(${-effectiveRotationAngle}deg); transform-origin: center; display: inline-block; white-space: nowrap;" class="px-2 py-0.5 rounded-md bg-amber-400 text-slate-950 font-black text-[11px] shadow-lg border-2 border-slate-950 leading-none">★ ${activeLabel}</div>`;
          layerObj.bindTooltip(labelHtml, {
            permanent: true,
            direction: 'center',
            className: 'bg-transparent border-0 shadow-none p-0 pointer-events-none'
          });
        }
      });
      activeLayer.addTo(group);
    }

    // Auto-zoom whenever the matched active parcel or rotation changes
    const autoZoomKey = `${matchedActiveEntry?.uid || 'none'}__${Math.round(effectiveRotationAngle)}`;
    if (matchedActiveEntry && lastAutoZoomKeyRef.current !== autoZoomKey) {
      lastAutoZoomKeyRef.current = autoZoomKey;
      setTimeout(() => zoomToActiveParcel(), 60);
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
    dbRecordLookup,
    zoomToActiveParcel
  ]);

  // Clear neighbor info popup when active parcel changes
  useEffect(() => {
    setSelectedNeighborPopup(null);
  }, [matchedActiveEntry?.uid]);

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
                  GIS: {activeGisAreaM2.toFixed(1)} m²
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
                className={`px-2 py-1 rounded-lg border text-[10px] font-bold flex items-center gap-1 transition-all cursor-pointer ${
                  autoRotateEnabled
                    ? 'bg-sky-500/20 border-sky-400/40 text-sky-200'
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
        <div className={`relative w-full ${mapViewportHeightClass} overflow-hidden flex items-center justify-center bg-slate-950`}>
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
                    <span className="px-1.5 py-0.5 rounded bg-sky-500/25 border border-sky-400/40 text-sky-200 font-black font-mono text-[10px]">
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
                  className="mt-2.5 w-full py-1.5 px-2.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-black text-[10px] flex items-center justify-center gap-1 transition-all cursor-pointer"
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
                  ? 'bg-rose-500/15 border-rose-400/35 text-rose-200 hover:bg-rose-500/25'
                  : nb.kind === 'water'
                  ? 'bg-cyan-500/15 border-cyan-400/35 text-cyan-200 hover:bg-cyan-500/25'
                  : isSelected
                  ? 'bg-sky-500 text-slate-950 border-sky-300 font-black'
                  : 'bg-sky-500/15 border-sky-400/35 text-sky-100 hover:bg-sky-500/25';
              return (
                <button
                  key={nb.id}
                  type="button"
                  onClick={() => {
                    setSelectedNeighborPopup(nb);
                    if (mapRef.current) {
                      mapRef.current.panTo([nb.centroid.lat, nb.centroid.lng], { animate: true });
                    }
                  }}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[10px] transition-all cursor-pointer ${chipColor}`}
                  title={`Klik untuk lihat info • ${nb.nobid} (${nb.nama}) · Arah ${nb.compassDir} (${nb.screenDir} di peta)`}
                >
                  <span className="font-mono font-black">
                    {nb.kind === 'parcel' ? `No.${nb.nobid}` : nb.nobid}
                  </span>
                  <span className="opacity-70">·</span>
                  <span className="font-bold max-w-[130px] truncate">{nb.nama}</span>
                  <span className="text-[9px] opacity-80 font-semibold">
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
