import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import L from 'leaflet';
import {
  Scissors,
  Combine,
  Wand2,
  History,
  UploadCloud,
  MousePointerClick,
  PenTool,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Trash2,
  RotateCcw,
  Save,
  Eye,
  EyeOff,
  Crosshair,
  Info,
  Sparkles,
  Image as ImageIcon,
  Filter,
  Tag,
  MessageSquare,
  CheckSquare,
  Pentagon,
  ChevronLeft,
  ChevronRight,
  X,
  Copy,
  Check,
  ClipboardPaste,
  Magnet,
  Maximize2,
  Minimize2,
  PanelLeft,
  PanelRight,
  Layers,
  Undo2
} from 'lucide-react';
import { CogDriveGridLayer } from '../lib/cogDriveLayer';
import {
  getLocalAerialCogConfig,
  getLocalCustomDriveApiKey,
  subscribeAerialCogConfig,
  type AerialCogConfig
} from '../lib/aerialCogStorage';
import {
  DEFAULT_BANGKINANG_SUPABASE_TABLE,
  isBangkinangProjectName,
  listSupabasePostgisLayers,
  previewSplitPostgisPolygons,
  commitSplitPostgisPolygons,
  commitMergePostgisPolygons,
  deletePostgisPolygons,
  updatePostgisPolygonAttrs,
  autoNumberPostgisKoridor,
  spatialJoinAnnotationsToPostgis,
  listPostgisEditHistory,
  undoPostgisEdit,
  normalizeUploadedGeoJSONToWgs84,
  type SupabasePostgisTableInfo,
  type SplitPreviewPiece,
  type KoridorNumberingResult,
  type AnnotationJoinResult,
  type PostgisEditHistoryEntry
} from '../lib/supabaseGeoStorage';

interface LoadedGeoJSONLike {
  id: string;
  name: string;
  type: 'bidang' | 'jalur' | 'tower';
  data: any;
  visible?: boolean;
  source?: string;
  supabaseTable?: string | null;
  fieldMapping?: Record<string, string>;
}

interface PostgisMapEditorPanelProps {
  activeProjectId: string;
  activeProjectName?: string;
  loadedGeoJSONs?: LoadedGeoJSONLike[];
  accessToken?: string;
  onRefreshSupabaseGeo?: () => Promise<void>;
}

type EditorTab = 'SPLIT' | 'MERGE_ATTR' | 'TOOLBOX_NOMOR' | 'HISTORY';
type MapToolMode = 'SELECT_POLYGON' | 'SELECT_BY_POLYGON' | 'POPUP_EDIT' | 'SELECT_LINE' | 'DRAW_LINE';
type BasemapId = 'GOOGLE_SAT' | 'ESRI_SAT' | 'OSM' | 'DARK';

interface EditableSplitPiece extends SplitPreviewPiece {
  uid: string;
  desa: string;
  span: string;
  nobiddis: string;
  nobiddc: string;
  driven: string;
  symbology: string;
  namaawal: string;
  namafinal: string;
  ket: string;
  jenisbang: string;
  kecamatan: string;
  kabupaten: string;
  rotate: string;
}

type ArcGisSnapKind = 'POINT' | 'END' | 'VERTEX' | 'EDGE' | 'INTERSECTION' | 'MIDPOINT';

interface ArcGisSnapModes {
  POINT: boolean;
  END: boolean;
  VERTEX: boolean;
  EDGE: boolean;
  INTERSECTION: boolean;
  MIDPOINT: boolean;
}

interface SnapResult {
  lat: number;
  lng: number;
  kind: ArcGisSnapKind | null;
  label: string;
}

const SNAP_KIND_META: Record<ArcGisSnapKind, { label: string; glyph: string; color: string; bg: string }> = {
  INTERSECTION: { label: 'Intersection', glyph: '✕', color: '#e879f9', bg: '#701a75' },
  END: { label: 'Endpoint', glyph: '⊡', color: '#22d3ee', bg: '#164e63' },
  POINT: { label: 'Point', glyph: '⊙', color: '#facc15', bg: '#713f12' },
  MIDPOINT: { label: 'Midpoint', glyph: '△', color: '#fb923c', bg: '#7c2d12' },
  VERTEX: { label: 'Vertex', glyph: '□', color: '#34d399', bg: '#064e3b' },
  EDGE: { label: 'Edge', glyph: '╱', color: '#38bdf8', bg: '#0c4a6e' },
};

function parseFiniteNum(v: any): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function getPropNumCI(props: any, keys: string[]): number | null {
  if (!props || typeof props !== 'object') return null;
  const allKeys = Object.keys(props);
  for (const k of keys) {
    const match = allKeys.find(ak => ak.toLowerCase() === k.toLowerCase());
    if (match) {
      const n = parseFiniteNum(props[match]);
      if (n !== null) return n;
    }
  }
  return null;
}

interface UploadedLineItem {
  uid: string;
  label: string;
  layerName: string;
  geometry: any;
  props: Record<string, any>;
}

interface RawAnnotationItem {
  uid: string;
  lng: number;
  lat: number;
  props: Record<string, any>;
  cadLayer: string;
}

const PREVIEW_PIECE_COLORS = [
  '#a855f7',
  '#06b6d4',
  '#22c55e',
  '#f97316',
  '#ec4899',
  '#eab308',
  '#3b82f6',
  '#ef4444'
];

const CRS_UPLOAD_OPTIONS = [
  { value: '', label: 'Deteksi Otomatis (Disarankan)' },
  { value: 'EPSG:23867', label: 'DGN95 / UTM Zone 47N (EPSG:23867 — Bangkinang)' },
  { value: 'EPSG:32647', label: 'WGS84 / UTM Zone 47N (EPSG:32647)' },
  { value: 'EPSG:32648', label: 'WGS84 / UTM Zone 48N (EPSG:32648)' },
  { value: 'EPSG:32747', label: 'WGS84 / UTM Zone 47S (EPSG:32747)' },
  { value: 'EPSG:32748', label: 'WGS84 / UTM Zone 48S (EPSG:32748)' },
  { value: 'EPSG:32749', label: 'WGS84 / UTM Zone 49S (EPSG:32749)' },
  { value: 'EPSG:4326', label: 'Geografis WGS84 (EPSG:4326)' }
];

const ANNOTATION_PREFERRED_TEXT_KEYS = [
  'Text', 'TEXT', 'TxtMemo', 'TextString', 'TEXTSTRING', 'MText',
  'Label', 'LABEL', 'Name', 'NAME', 'nama', 'Nama', 'Ket', 'KET', 'EntityText', 'Content'
];

const EMPTY_DESA_TOKEN = '__EMPTY_DESA__';
const EMPTY_SPAN_TOKEN = '__EMPTY_SPAN__';

function getPropCI(props: any, keys: string[]): string {
  if (!props || typeof props !== 'object') return '';
  const allKeys = Object.keys(props);
  for (const k of keys) {
    const match = allKeys.find(ak => ak.toLowerCase() === k.toLowerCase());
    if (match && props[match] !== undefined && props[match] !== null && String(props[match]).trim() !== '') {
      return String(props[match]).trim();
    }
  }
  return '';
}

function buildDrivenString(desa: string, span: string, nobiddis: string): string {
  const d = String(desa || '').trim().toUpperCase();
  const s = String(span || '').trim().toUpperCase();
  const n = String(nobiddis || '').trim();
  if (!s || !n) return '';
  return `${d}_${s}_${n}`;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  const value = String(text || '');
  if (!value) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fallback to textarea execCommand below
  }
  try {
    if (typeof document !== 'undefined') {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    }
  } catch {
    // ignore
  }
  return false;
}

function parseNumericFromTowerLabel(raw: any): number | null {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) {
    const v = parseFloat(s);
    return Number.isFinite(v) ? v : null;
  }
  const m = s.match(/0*(\d+)\s*([A-Za-z]?)$/);
  if (m) {
    const base = parseInt(m[1], 10);
    const suf = (m[2] || '').toUpperCase();
    if (!isNaN(base)) {
      if (!suf) return base;
      const offset = (suf.charCodeAt(0) - 64) * 0.1;
      return Math.round((base + offset) * 100) / 100;
    }
  }
  return null;
}

function computeGeometryCenterLatLng(geometry: any): [number, number] | null {
  if (!geometry) return null;
  if (geometry.type === 'Point' && Array.isArray(geometry.coordinates)) {
    const lng = Number(geometry.coordinates[0]);
    const lat = Number(geometry.coordinates[1]);
    return Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null;
  }
  const pts: [number, number][] = [];
  const walk = (c: any) => {
    if (!Array.isArray(c)) return;
    if (typeof c[0] === 'number' && typeof c[1] === 'number') {
      pts.push([c[1], c[0]]);
    } else {
      c.forEach(walk);
    }
  };
  walk(geometry?.coordinates);
  if (pts.length === 0) return null;
  let latSum = 0;
  let lngSum = 0;
  pts.forEach(([lat, lng]) => {
    latSum += lat;
    lngSum += lng;
  });
  return [latSum / pts.length, lngSum / pts.length];
}

function isPureMeasurementOrAreaText(text: string): boolean {
  const s = String(text || '').trim();
  if (!s) return true;
  // Skip pure numbers or area/length labels like "1234.56", "450 m2", "12,5 m", "NO. 5" if option is enabled
  if (/^\d+(?:[.,]\d+)?\s*(?:m2|m²|ha|m|cm)?$/i.test(s)) return true;
  if (/^(?:bp|t|twr|no)\.?\s*\d+(?:\s*-\s*(?:bp|t|twr)?\.?\s*\d+)?$/i.test(s)) return true;
  return false;
}

// 2D Ray-casting Point-in-Ring (points as [lat, lng], GeoJSON ring as [lng, lat])
function isLatLngInLatLngRing(lat: number, lng: number, ringLatLng: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = ringLatLng.length - 1; i < ringLatLng.length; j = i++) {
    const xi = ringLatLng[i][1];
    const yi = ringLatLng[i][0];
    const xj = ringLatLng[j][1];
    const yj = ringLatLng[j][0];
    const intersect = yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function segmentsIntersectLatLng(
  a: [number, number],
  b: [number, number],
  c: [number, number],
  d: [number, number]
): boolean {
  const ccw = (p1: [number, number], p2: [number, number], p3: [number, number]) =>
    (p3[0] - p1[0]) * (p2[1] - p1[1]) > (p2[0] - p1[0]) * (p3[1] - p1[1]);
  return ccw(a, c, d) !== ccw(b, c, d) && ccw(a, b, c) !== ccw(a, b, d);
}

function doesPolygonGeomIntersectLasso(
  featureGeom: any,
  center: [number, number] | null,
  lassoLatLng: Array<[number, number]>
): boolean {
  if (!featureGeom || lassoLatLng.length < 3) return false;
  if (center && isLatLngInLatLngRing(center[0], center[1], lassoLatLng)) return true;

  let lMinLat = Infinity, lMaxLat = -Infinity, lMinLng = Infinity, lMaxLng = -Infinity;
  lassoLatLng.forEach(([lat, lng]) => {
    if (lat < lMinLat) lMinLat = lat;
    if (lat > lMaxLat) lMaxLat = lat;
    if (lng < lMinLng) lMinLng = lng;
    if (lng > lMaxLng) lMaxLng = lng;
  });

  const rings: Array<Array<[number, number]>> = [];
  const collectRing = (r: any[]) => {
    if (!Array.isArray(r) || r.length < 3) return;
    const conv: Array<[number, number]> = [];
    r.forEach(c => {
      if (typeof c?.[0] === 'number' && typeof c?.[1] === 'number') conv.push([c[1], c[0]]);
    });
    if (conv.length >= 3) rings.push(conv);
  };
  if (featureGeom.type === 'Polygon') (featureGeom.coordinates || []).forEach(collectRing);
  else if (featureGeom.type === 'MultiPolygon') (featureGeom.coordinates || []).forEach((p: any[]) => p.forEach(collectRing));

  for (const ring of rings) {
    let fMinLat = Infinity, fMaxLat = -Infinity, fMinLng = Infinity, fMaxLng = -Infinity;
    for (const [lat, lng] of ring) {
      if (lat < fMinLat) fMinLat = lat;
      if (lat > fMaxLat) fMaxLat = lat;
      if (lng < fMinLng) fMinLng = lng;
      if (lng > fMaxLng) fMaxLng = lng;
      if (isLatLngInLatLngRing(lat, lng, lassoLatLng)) return true;
    }
    if (fMaxLat < lMinLat || fMinLat > lMaxLat || fMaxLng < lMinLng || fMinLng > lMaxLng) continue;
    for (const [lLat, lLng] of lassoLatLng) {
      if (isLatLngInLatLngRing(lLat, lLng, ring)) return true;
    }
    for (let i = 0; i < ring.length - 1; i++) {
      for (let j = 0; j < lassoLatLng.length; j++) {
        const nextJ = (j + 1) % lassoLatLng.length;
        if (segmentsIntersectLatLng(ring[i], ring[i + 1], lassoLatLng[j], lassoLatLng[nextJ])) {
          return true;
        }
      }
    }
  }
  return false;
}

function doesLineGeomIntersectLasso(lineGeom: any, lassoLatLng: Array<[number, number]>): boolean {
  if (!lineGeom || lassoLatLng.length < 3) return false;
  const lines: Array<Array<[number, number]>> = [];
  const collectLine = (arr: any[]) => {
    const pts: Array<[number, number]> = [];
    (arr || []).forEach(c => {
      if (typeof c?.[0] === 'number' && typeof c?.[1] === 'number') pts.push([c[1], c[0]]);
    });
    if (pts.length >= 2) lines.push(pts);
  };
  if (lineGeom.type === 'LineString') collectLine(lineGeom.coordinates);
  else if (lineGeom.type === 'MultiLineString') (lineGeom.coordinates || []).forEach(collectLine);

  for (const pts of lines) {
    for (let i = 0; i < pts.length; i++) {
      if (isLatLngInLatLngRing(pts[i][0], pts[i][1], lassoLatLng)) return true;
      if (i < pts.length - 1) {
        for (let j = 0; j < lassoLatLng.length; j++) {
          const nextJ = (j + 1) % lassoLatLng.length;
          if (segmentsIntersectLatLng(pts[i], pts[i + 1], lassoLatLng[j], lassoLatLng[nextJ])) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

function findMatchingAnnotationTextsForGeom(
  featureGeom: any,
  annotations: Array<{ lat: number; lng: number; text: string }>
): string[] {
  if (!featureGeom || annotations.length === 0) return [];
  const outerRings: Array<Array<[number, number]>> = [];
  if (featureGeom.type === 'Polygon' && Array.isArray(featureGeom.coordinates?.[0])) {
    outerRings.push(featureGeom.coordinates[0].map((c: any) => [Number(c[1]), Number(c[0])]));
  } else if (featureGeom.type === 'MultiPolygon') {
    (featureGeom.coordinates || []).forEach((p: any[]) => {
      if (Array.isArray(p?.[0])) {
        outerRings.push(p[0].map((c: any) => [Number(c[1]), Number(c[0])]));
      }
    });
  }
  if (outerRings.length === 0) return [];
  const found: string[] = [];
  annotations.forEach(a => {
    if (outerRings.some(ring => isLatLngInLatLngRing(a.lat, a.lng, ring))) {
      if (!found.includes(a.text)) found.push(a.text);
    }
  });
  return found;
}

export default function PostgisMapEditorPanel({
  activeProjectId,
  activeProjectName,
  loadedGeoJSONs = [],
  accessToken,
  onRefreshSupabaseGeo
}: PostgisMapEditorPanelProps) {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseLayerRef = useRef<L.TileLayer | null>(null);
  const cogLayerRef = useRef<CogDriveGridLayer | null>(null);
  const polyLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const labelLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const annotationLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const cutterLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const previewLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const drawLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const lassoLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const snapLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const rubberbandLineRef = useRef<L.Polyline | null>(null);
  const towerLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const cursorCoordsElRef = useRef<HTMLSpanElement | null>(null);
  const ribbonUploadInputRef = useRef<HTMLInputElement | null>(null);

  const [isFullscreenPro, setIsFullscreenPro] = useState<boolean>(true);
  const [ribbonTab, setRibbonTab] = useState<'MAP' | 'SPLIT' | 'MERGE_ATTR' | 'TOOLBOX_NOMOR' | 'HISTORY'>('SPLIT');
  const [isContentsOpen, setIsContentsOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );
  const [isRightDockOpen, setIsRightDockOpen] = useState<boolean>(true);
  const [showPolysOnMap, setShowPolysOnMap] = useState<boolean>(true);
  const [showBuildingsOnMap, setShowBuildingsOnMap] = useState<boolean>(true);
  const [showTowersOnMap, setShowTowersOnMap] = useState<boolean>(true);
  const [showCuttersOnMap, setShowCuttersOnMap] = useState<boolean>(true);

  const [editorTab, setEditorTab] = useState<EditorTab>('SPLIT');

  // Sinkronkan tab Ribbon atas setiap kali editorTab berubah dari aksi di peta/query
  useEffect(() => {
    setRibbonTab(editorTab);
  }, [editorTab]);
  const [toolMode, setToolMode] = useState<MapToolMode>('SELECT_POLYGON');
  const [basemap, setBasemap] = useState<BasemapId>('GOOGLE_SAT');
  const [showLabels, setShowLabels] = useState<boolean>(true);
  const [showAnnotations, setShowAnnotations] = useState<boolean>(true);
  const [annotationStyleMode, setAnnotationStyleMode] = useState<'DWG_TRUE' | 'BADGE'>('DWG_TRUE');
  const [mapZoom, setMapZoom] = useState<number>(14);
  const [showCog, setShowCog] = useState<boolean>(true);

  // COG Streaming state
  const cogProjectKey = activeProjectId || activeProjectName || 'default';
  const [cogConfig, setCogConfig] = useState<AerialCogConfig | null>(() => getLocalAerialCogConfig(cogProjectKey));
  const [customDriveApiKey, setCustomDriveApiKey] = useState<string>(() => getLocalCustomDriveApiKey());

  // Target PostGIS Table
  const [postgisTables, setPostgisTables] = useState<SupabasePostgisTableInfo[]>([]);
  const detectedSupabaseLayer = useMemo(() => {
    return loadedGeoJSONs.find(l => (l.type === 'bidang' || !l.type) && l.source === 'supabase' && l.supabaseTable) || null;
  }, [loadedGeoJSONs]);

  const [selectedTableName, setSelectedTableName] = useState<string>(() => {
    if (detectedSupabaseLayer?.supabaseTable) return detectedSupabaseLayer.supabaseTable;
    if (isBangkinangProjectName(activeProjectName)) return DEFAULT_BANGKINANG_SUPABASE_TABLE;
    return DEFAULT_BANGKINANG_SUPABASE_TABLE;
  });

  useEffect(() => {
    if (detectedSupabaseLayer?.supabaseTable) {
      setSelectedTableName(detectedSupabaseLayer.supabaseTable);
    } else if (isBangkinangProjectName(activeProjectName)) {
      setSelectedTableName(DEFAULT_BANGKINANG_SUPABASE_TABLE);
    }
  }, [detectedSupabaseLayer?.supabaseTable, activeProjectName]);

  useEffect(() => {
    listSupabasePostgisLayers()
      .then((tables) => setPostgisTables(tables))
      .catch(() => {});
  }, []);

  // Active polygons from loaded Supabase layer matching selectedTableName
  const postgisFeatures = useMemo(() => {
    const matchLayer =
      loadedGeoJSONs.find(l => l.supabaseTable === selectedTableName) ||
      detectedSupabaseLayer ||
      loadedGeoJSONs.find(l => l.type === 'bidang' && Array.isArray(l.data?.features));

    const feats: any[] = Array.isArray(matchLayer?.data?.features) ? matchLayer.data.features : [];
    return feats
      .map((feat, idx) => {
        const props = feat?.properties || {};
        const rawId = props.id ?? props.gid ?? feat.id;
        const pid = rawId !== undefined && rawId !== null && /^\d+$/.test(String(rawId).trim())
          ? parseInt(String(rawId).trim(), 10)
          : null;
        if (pid === null) return null;
        const desa = getPropCI(props, ['desa', 'nama_desa', 'kelurahan']);
        const span = getPropCI(props, ['Nama_Span', 'span', 'no_span']);
        const nobiddis = getPropCI(props, ['nobiddis', 'nobidis', 'nobid', 'NOBIDDC']);
        const nobiddc = getPropCI(props, ['NOBIDDC']);
        const driven = getPropCI(props, ['DRIVEN', 'CODE', 'code']);
        const symbology = getPropCI(props, ['symbology', 'simbologi']);
        const namaawal = getPropCI(props, ['namaawal', 'nama_awal']);
        const namafinal = getPropCI(props, ['namafinal', 'nama_final']);
        const areaRaw = getPropCI(props, ['Shape_Area', 'luas']);
        const isBuilding = /bangunan/i.test(symbology);
        return {
          idx,
          id: pid,
          feature: feat,
          props,
          desa,
          span,
          nobiddis,
          nobiddc,
          driven,
          symbology,
          namaawal,
          namafinal,
          areaRaw,
          isBuilding,
          center: computeGeometryCenterLatLng(feat.geometry)
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [loadedGeoJSONs, selectedTableName, detectedSupabaseLayer]);

  const [desaFilter, setDesaFilter] = useState<string>('__ALL__');
  const [spanFilter, setSpanFilter] = useState<string>('__ALL__');

  // Query Builder ("Select By Attributes") states
  const [showQueryBuilder, setShowQueryBuilder] = useState<boolean>(false);
  const [queryDesas, setQueryDesas] = useState<Set<string>>(new Set());
  const [querySpans, setQuerySpans] = useState<Set<string>>(new Set());
  const [queryNamaAwalCond, setQueryNamaAwalCond] = useState<'ALL' | 'EMPTY' | 'FILLED' | 'CONTAINS'>('ALL');
  const [queryNamaAwalText, setQueryNamaAwalText] = useState<string>('');
  const [queryNobidCond, setQueryNobidCond] = useState<'ALL' | 'EMPTY' | 'ALPHA'>('ALL');
  const [queryTypeCond, setQueryTypeCond] = useState<'ALL' | 'LAND' | 'BUILDING'>('ALL');
  const [queryDrivenCond, setQueryDrivenCond] = useState<'ALL' | 'EMPTY'>('ALL');
  const [querySearchText, setQuerySearchText] = useState<string>('');

  const desaOptions = useMemo(() => {
    const s = new Set<string>();
    postgisFeatures.forEach(f => {
      if (f.desa) s.add(f.desa.toUpperCase());
    });
    return Array.from(s).sort();
  }, [postgisFeatures]);

  const emptyDesaCount = useMemo(
    () => postgisFeatures.filter(f => !f.desa).length,
    [postgisFeatures]
  );

  const emptySpanCount = useMemo(
    () => postgisFeatures.filter(f => !f.span).length,
    [postgisFeatures]
  );

  const spanOptions = useMemo(() => {
    const s = new Set<string>();
    postgisFeatures.forEach(f => {
      if (desaFilter !== '__ALL__' && desaFilter !== EMPTY_DESA_TOKEN && f.desa.toUpperCase() !== desaFilter) return;
      if (desaFilter === EMPTY_DESA_TOKEN && f.desa) return;
      if (f.span) s.add(f.span);
    });
    return Array.from(s).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }, [postgisFeatures, desaFilter]);

  const allSpanOptions = useMemo(() => {
    const s = new Set<string>();
    postgisFeatures.forEach(f => {
      if (f.span) s.add(f.span);
    });
    return Array.from(s).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }, [postgisFeatures]);

  const filteredPolygons = useMemo(() => {
    return postgisFeatures.filter((f) => {
      if (desaFilter === EMPTY_DESA_TOKEN) {
        if (f.desa) return false;
      } else if (desaFilter !== '__ALL__' && f.desa.toUpperCase() !== desaFilter) {
        return false;
      }
      if (spanFilter === EMPTY_SPAN_TOKEN) {
        if (f.span) return false;
      } else if (spanFilter !== '__ALL__' && f.span !== spanFilter) {
        return false;
      }
      return true;
    });
  }, [postgisFeatures, desaFilter, spanFilter]);

  // Query Builder matching polygons
  const queryMatchedPolygons = useMemo(() => {
    const qTxt = querySearchText.trim().toLowerCase();
    const naTxt = queryNamaAwalText.trim().toLowerCase();

    return postgisFeatures.filter((f) => {
      if (queryDesas.size > 0) {
        const desaUpper = f.desa ? f.desa.toUpperCase() : EMPTY_DESA_TOKEN;
        if (!queryDesas.has(desaUpper)) return false;
      }
      if (querySpans.size > 0) {
        const spanKey = f.span || EMPTY_SPAN_TOKEN;
        if (!querySpans.has(spanKey)) return false;
      }
      if (queryNamaAwalCond === 'EMPTY' && f.namaawal) return false;
      if (queryNamaAwalCond === 'FILLED' && !f.namaawal) return false;
      if (queryNamaAwalCond === 'CONTAINS' && naTxt && !f.namaawal.toLowerCase().includes(naTxt)) return false;
      if (queryNobidCond === 'EMPTY' && f.nobiddis) return false;
      if (queryNobidCond === 'ALPHA' && !/\d+[A-Za-z]+$/i.test(f.nobiddis)) return false;
      if (queryTypeCond === 'LAND' && f.isBuilding) return false;
      if (queryTypeCond === 'BUILDING' && !f.isBuilding) return false;
      if (queryDrivenCond === 'EMPTY' && f.driven) return false;
      if (qTxt) {
        const hay = `${f.id} ${f.desa} ${f.span} ${f.nobiddis} ${f.namaawal} ${f.namafinal} ${f.driven}`.toLowerCase();
        if (!hay.includes(qTxt)) return false;
      }
      return true;
    });
  }, [
    postgisFeatures,
    queryDesas,
    querySpans,
    queryNamaAwalCond,
    queryNamaAwalText,
    queryNobidCond,
    queryTypeCond,
    queryDrivenCond,
    querySearchText
  ]);

  // Selection states
  const [selectedPolyIds, setSelectedPolyIds] = useState<Set<number>>(new Set());
  const selectedPolygonsList = useMemo(
    () => postgisFeatures.filter(f => selectedPolyIds.has(f.id)),
    [postgisFeatures, selectedPolyIds]
  );

  // Uploaded GeoJSON Cutter Lines + CAD Annotations (DWG -> GeoJSON)
  const [uploadEpsgHint, setUploadEpsgHint] = useState<string>('');
  const [uploadedLines, setUploadedLines] = useState<UploadedLineItem[]>([]);
  const [selectedLineUids, setSelectedLineUids] = useState<Set<string>>(new Set());
  const [uploadInfoBanner, setUploadInfoBanner] = useState<string | null>(null);

  // AutoCAD Annotation Layer states
  const [rawAnnotations, setRawAnnotations] = useState<RawAnnotationItem[]>([]);
  const [annotationTextField, setAnnotationTextField] = useState<string>('__AUTO__');
  const [annotationLayerFilter, setAnnotationLayerFilter] = useState<string>('__ALL__');
  const [annotationTargetCol, setAnnotationTargetCol] = useState<'namaawal' | 'namafinal' | 'ket' | 'desa' | 'Nama_Span'>('namaawal');
  const [annotationOnlyFillEmpty, setAnnotationOnlyFillEmpty] = useState<boolean>(true);
  const [annotationSkipNumbers, setAnnotationSkipNumbers] = useState<boolean>(true);
  const [annotationScope, setAnnotationScope] = useState<'SELECTED' | 'FILTERED'>('SELECTED');
  const [annotationToleranceM, setAnnotationToleranceM] = useState<number>(1.0);
  const [annotationPreviewResult, setAnnotationPreviewResult] = useState<AnnotationJoinResult | null>(null);

  const annotationFieldOptions = useMemo(() => {
    const keys = new Set<string>();
    rawAnnotations.slice(0, 40).forEach(a => {
      Object.keys(a.props || {}).forEach(k => keys.add(k));
    });
    return Array.from(keys);
  }, [rawAnnotations]);

  const annotationCadLayers = useMemo(() => {
    const set = new Set<string>();
    rawAnnotations.forEach(a => {
      if (a.cadLayer) set.add(a.cadLayer);
    });
    return Array.from(set).sort();
  }, [rawAnnotations]);

  const resolvedAnnotations = useMemo(() => {
    return rawAnnotations
      .filter(a => annotationLayerFilter === '__ALL__' || a.cadLayer === annotationLayerFilter)
      .map(a => {
        let textVal = '';
        if (annotationTextField && annotationTextField !== '__AUTO__' && a.props[annotationTextField] !== undefined) {
          textVal = String(a.props[annotationTextField] || '').trim();
        } else {
          textVal = getPropCI(a.props, ANNOTATION_PREFERRED_TEXT_KEYS);
          if (!textVal) {
            const firstStr = Object.entries(a.props || {}).find(
              ([k, v]) => !/^(id|fid|gid|handle|color|elevation|angle|height|scale|layer)$/i.test(k) && typeof v === 'string' && v.trim() !== ''
            );
            if (firstStr) textVal = String(firstStr[1]).trim();
          }
        }
        const heightRaw = getPropNumCI(a.props, ['_cad_height_m', 'Height', 'TxtHeight', 'TextHeight', 'Size']);
        const angleRaw = getPropNumCI(a.props, ['_cad_angle_deg', 'Angle', 'Rotation', 'Rot', 'ROTATE']);
        return {
          ...a,
          text: textVal,
          heightMeters: heightRaw !== null && heightRaw > 0 ? heightRaw : null,
          angleDeg: angleRaw !== null ? angleRaw : null,
        };
      })
      .filter(a => {
        if (!a.text) return false;
        if (annotationSkipNumbers && isPureMeasurementOrAreaText(a.text)) return false;
        return true;
      });
  }, [rawAnnotations, annotationTextField, annotationLayerFilter, annotationSkipNumbers]);

  // Manual Draw Line state ([lat, lng]) & ArcGIS Pro Snapping state
  const [drawnLinePts, setDrawnLinePts] = useState<Array<[number, number]>>([]);
  const [completedDrawnLines, setCompletedDrawnLines] = useState<Array<Array<[number, number]>>>([]);
  const [snapEnabled, setSnapEnabled] = useState<boolean>(true);
  const [snapPanelOpen, setSnapPanelOpen] = useState<boolean>(false);
  const [snapTolerancePx, setSnapTolerancePx] = useState<number>(14);
  const [snapModes, setSnapModes] = useState<ArcGisSnapModes>({
    POINT: true,
    END: true,
    VERTEX: true,
    EDGE: true,
    INTERSECTION: true,
    MIDPOINT: true,
  });
  const [lassoPts, setLassoPts] = useState<Array<[number, number]>>([]);

  // Map Floating Popup & Preview Batch Edit states
  const [activePopupPolyId, setActivePopupPolyId] = useState<number | null>(null);
  const [activePreviewPopupUid, setActivePreviewPopupUid] = useState<string | null>(null);
  const [selectedPreviewUids, setSelectedPreviewUids] = useState<Set<string>>(new Set());
  const [previewBatchOpen, setPreviewBatchOpen] = useState<boolean>(false);
  const [previewBatchDesa, setPreviewBatchDesa] = useState<string>('');
  const [previewBatchSpan, setPreviewBatchSpan] = useState<string>('');
  const [previewBatchSymbology, setPreviewBatchSymbology] = useState<string>('');
  const [previewBatchNamaAwal, setPreviewBatchNamaAwal] = useState<string>('');

  // Quick Floating Map Batch Bar when >=2 saved polygons are selected
  const [quickBatchOpen, setQuickBatchOpen] = useState<boolean>(false);
  const [quickBatchDesa, setQuickBatchDesa] = useState<string>('');
  const [quickBatchSpan, setQuickBatchSpan] = useState<string>('');
  const [quickBatchSymbology, setQuickBatchSymbology] = useState<string>('');
  const [quickBatchNamaAwal, setQuickBatchNamaAwal] = useState<string>('');

  // Copied CAD Annotation state (for instant clipboard copy + 1-click paste)
  const [copiedAnnotation, setCopiedAnnotation] = useState<{ text: string; cadLayer?: string; copiedOk: boolean } | null>(null);
  const [copyJustTriggered, setCopyJustTriggered] = useState<boolean>(false);
  const copyPulseTimerRef = useRef<number | null>(null);

  const handleCopyAnnotationText = useCallback(async (rawText: string, cadLayer?: string): Promise<boolean> => {
    const clean = String(rawText || '').trim();
    if (!clean) return false;
    const ok = await copyTextToClipboard(clean);
    setCopiedAnnotation({ text: clean, cadLayer, copiedOk: ok });
    setCopyJustTriggered(true);
    if (copyPulseTimerRef.current) {
      window.clearTimeout(copyPulseTimerRef.current);
    }
    copyPulseTimerRef.current = window.setTimeout(() => {
      setCopyJustTriggered(false);
    }, 1800);
    return ok;
  }, []);

  // Split parameters & Preview Pieces (default 0m = exact line geometry without artificial extension)
  const [extendMeters, setExtendMeters] = useState<number>(0);
  const [snapMeters, setSnapMeters] = useState<number>(0);
  const [splitPreviewPieces, setSplitPreviewPieces] = useState<EditableSplitPiece[]>([]);
  const [splitStatsText, setSplitStatsText] = useState<string | null>(null);

  // Merge & Attr Editor states
  const [mergeInheritSourceId, setMergeInheritSourceId] = useState<number | null>(null);
  const [attrForm, setAttrForm] = useState({
    desa: '',
    Nama_Span: '',
    nobiddis: '',
    NOBIDDC: '',
    DRIVEN: '',
    symbology: '1',
    namaawal: '',
    namafinal: '',
    ket: '',
    jenisbang: '',
    KECAMATAN: '',
    KABUPATEN: '',
    Bts_Utara: '',
    Bts_Timur: '',
    Bts_Selatn: '',
    Bts_Barat: '',
    ROTATE: ''
  });
  // Safe Batch Checkbox Map (only checked fields are written when >1 polygon selected)
  const [batchCheckedFields, setBatchCheckedFields] = useState<Set<string>>(new Set());

  // Toolbox Penomoran Koridor states
  const [customTowerGeoJson, setCustomTowerGeoJson] = useState<any | null>(null);
  const [customTowerName, setCustomTowerName] = useState<string>('');
  const [towerUrutField, setTowerUrutField] = useState<string>('__AUTO__');
  const [koridorAlsoDriven, setKoridorAlsoDriven] = useState<boolean>(true);
  const [koridorScopeMode, setKoridorScopeMode] = useState<'SELECTED' | 'FILTER' | 'ALL'>('FILTER');
  const [koridorPreviewResult, setKoridorPreviewResult] = useState<KoridorNumberingResult | null>(null);

  // History / Undo states
  const [editHistory, setEditHistory] = useState<PostgisEditHistoryEntry[]>([]);

  // Busy & Feedback states
  const [isBusy, setIsBusy] = useState<boolean>(false);
  const [isRefreshingMap, setIsRefreshingMap] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  // Pre-fill attrForm when 1 polygon is selected; reset batch checkboxes when switching single <-> multi
  useEffect(() => {
    if (selectedPolygonsList.length === 0) return;
    const first = selectedPolygonsList[0];
    if (mergeInheritSourceId === null || !selectedPolyIds.has(mergeInheritSourceId)) {
      setMergeInheritSourceId(first.id);
    }
    if (selectedPolygonsList.length === 1) {
      const p = first.props;
      setAttrForm({
        desa: getPropCI(p, ['desa']),
        Nama_Span: getPropCI(p, ['Nama_Span', 'span']),
        nobiddis: getPropCI(p, ['nobiddis', 'nobidis']),
        NOBIDDC: getPropCI(p, ['NOBIDDC']),
        DRIVEN: getPropCI(p, ['DRIVEN', 'CODE']),
        symbology: getPropCI(p, ['symbology']) || '1',
        namaawal: getPropCI(p, ['namaawal']),
        namafinal: getPropCI(p, ['namafinal']),
        ket: getPropCI(p, ['ket']),
        jenisbang: getPropCI(p, ['jenisbang']),
        KECAMATAN: getPropCI(p, ['KECAMATAN']),
        KABUPATEN: getPropCI(p, ['KABUPATEN']),
        Bts_Utara: getPropCI(p, ['Bts_Utara', 'batas_utara']),
        Bts_Timur: getPropCI(p, ['Bts_Timur', 'batas_timur']),
        Bts_Selatn: getPropCI(p, ['Bts_Selatn', 'bts_selatan', 'batas_selatan']),
        Bts_Barat: getPropCI(p, ['Bts_Barat', 'batas_barat']),
        ROTATE: getPropCI(p, ['ROTATE'])
      });
    }
  }, [selectedPolygonsList, selectedPolyIds, mergeInheritSourceId]);

  const loadHistory = useCallback(async () => {
    if (!selectedTableName) return;
    try {
      const rows = await listPostgisEditHistory({ tableName: selectedTableName, limit: 25 });
      setEditHistory(rows);
    } catch {
      // ignore initial history load error
    }
  }, [selectedTableName]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  // Subscribe to COG Config
  useEffect(() => {
    const local = getLocalAerialCogConfig(cogProjectKey);
    setCogConfig(local);
    const unsub = subscribeAerialCogConfig(cogProjectKey, (cloudCfg, apiKey) => {
      setCustomDriveApiKey(apiKey || '');
      setCogConfig(cloudCfg);
    });
    return () => unsub();
  }, [cogProjectKey]);

  // Extract Tower points
  const towerSourceInfo = useMemo(() => {
    let rawFeatures: any[] = [];
    let sourceLabel = 'Layer Tower Proyek';
    if (customTowerGeoJson && Array.isArray(customTowerGeoJson.features)) {
      rawFeatures = customTowerGeoJson.features;
      sourceLabel = `Upload: ${customTowerName || 'Tower GeoJSON'}`;
    } else {
      const tLayers = loadedGeoJSONs.filter(l => l.type === 'tower' && Array.isArray(l.data?.features));
      tLayers.forEach(tl => {
        rawFeatures = rawFeatures.concat(tl.data.features);
      });
      if (tLayers.length > 0) sourceLabel = `Layer Proyek (${tLayers.map(t => t.name).join(', ')})`;
    }

    const fieldSet = new Set<string>();
    rawFeatures.slice(0, 20).forEach((f) => {
      Object.keys(f?.properties || {}).forEach(k => fieldSet.add(k));
    });
    const availableFields = Array.from(fieldSet);

    const points: Array<{ urut: number; lng: number; lat: number; label: string }> = [];
    rawFeatures.forEach((f, idx) => {
      const g = f?.geometry;
      if (!g) return;
      const c = computeGeometryCenterLatLng(g);
      if (!c) return;
      const [lat, lng] = c;

      const props = f.properties || {};
      let urutVal: number | null = null;
      if (towerUrutField && towerUrutField !== '__AUTO__' && props[towerUrutField] !== undefined) {
        urutVal = parseNumericFromTowerLabel(props[towerUrutField]);
      }
      if (urutVal === null) {
        const candidateKeys = ['urut', 'no_urut', 'seq', 'order', 'no_tower', 'tower', 'nama_tower', 'name', 'nama', 'no', 'fid', 'id'];
        for (const ck of candidateKeys) {
          const val = getPropCI(props, [ck]);
          if (val) {
            const parsed = parseNumericFromTowerLabel(val);
            if (parsed !== null) {
              urutVal = parsed;
              break;
            }
          }
        }
      }
      if (urutVal === null) urutVal = idx + 1;
      const lbl = getPropCI(props, ['nama_tower', 'tower', 'name', 'nama', 'no_tower']) || `T.${urutVal}`;
      points.push({ urut: urutVal, lng, lat, label: lbl });
    });

    points.sort((a, b) => a.urut - b.urut);
    return { sourceLabel, availableFields, points };
  }, [customTowerGeoJson, customTowerName, loadedGeoJSONs, towerUrutField]);

  // ArcGIS Pro-style Snapping Engine (Point, End, Vertex, Edge, Intersection, Midpoint)
  const findArcGisSnapPoint = useCallback(
    (latlng: L.LatLng): SnapResult => {
      const map = mapRef.current;
      const fallback: SnapResult = { lat: latlng.lat, lng: latlng.lng, kind: null, label: '' };
      if (!snapEnabled || !map) return fallback;

      const tol = Math.max(4, snapTolerancePx);
      const targetPx = map.latLngToLayerPoint(latlng);
      const viewBounds = map.getBounds().pad(0.2);

      interface SegRec {
        groupId: number;
        segIdx: number;
        ax: number; ay: number; aLat: number; aLng: number; aIsEnd: boolean;
        bx: number; by: number; bLat: number; bLng: number; bIsEnd: boolean;
      }

      const nearbySegs: SegRec[] = [];
      let nextGroupId = 1;

      const collectRingOrPolyline = (ptsLngLat: Array<[number, number]>, isClosedRing: boolean) => {
        if (!Array.isArray(ptsLngLat) || ptsLngLat.length < 2) return;
        let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
        for (let i = 0; i < ptsLngLat.length; i++) {
          const [lng, lat] = ptsLngLat[i];
          if (lat < minLat) minLat = lat;
          if (lat > maxLat) maxLat = lat;
          if (lng < minLng) minLng = lng;
          if (lng > maxLng) maxLng = lng;
        }
        if (
          maxLat < viewBounds.getSouth() || minLat > viewBounds.getNorth() ||
          maxLng < viewBounds.getWest() || minLng > viewBounds.getEast()
        ) {
          return;
        }

        const gid = nextGroupId++;
        for (let i = 0; i < ptsLngLat.length - 1; i++) {
          const c1 = ptsLngLat[i];
          const c2 = ptsLngLat[i + 1];
          const aLat = Number(c1?.[1]), aLng = Number(c1?.[0]);
          const bLat = Number(c2?.[1]), bLng = Number(c2?.[0]);
          if (!Number.isFinite(aLat) || !Number.isFinite(aLng) || !Number.isFinite(bLat) || !Number.isFinite(bLng)) continue;

          const p1 = map.latLngToLayerPoint([aLat, aLng]);
          const p2 = map.latLngToLayerPoint([bLat, bLng]);

          const segMinX = Math.min(p1.x, p2.x) - tol - 4;
          const segMaxX = Math.max(p1.x, p2.x) + tol + 4;
          const segMinY = Math.min(p1.y, p2.y) - tol - 4;
          const segMaxY = Math.max(p1.y, p2.y) + tol + 4;
          if (targetPx.x < segMinX || targetPx.x > segMaxX || targetPx.y < segMinY || targetPx.y > segMaxY) {
            continue;
          }

          nearbySegs.push({
            groupId: gid,
            segIdx: i,
            ax: p1.x, ay: p1.y, aLat, aLng, aIsEnd: !isClosedRing && i === 0,
            bx: p2.x, by: p2.y, bLat, bLng, bIsEnd: !isClosedRing && i === ptsLngLat.length - 2
          });
        }
      };

      // 1. Uploaded GeoJSON CAD Cutter Lines (LineString / MultiLineString)
      uploadedLines.forEach((lineItem) => {
        const g = lineItem.geometry;
        if (!g) return;
        if (g.type === 'LineString' && Array.isArray(g.coordinates)) {
          collectRingOrPolyline(g.coordinates, false);
        } else if (g.type === 'MultiLineString' && Array.isArray(g.coordinates)) {
          g.coordinates.forEach((part: any[]) => collectRingOrPolyline(part, false));
        }
      });

      // 2. Manual Completed Lines & Active Drawing Line
      completedDrawnLines.forEach((pts) => {
        collectRingOrPolyline(pts.map(([lt, ln]) => [ln, lt] as [number, number]), false);
      });
      if (drawnLinePts.length >= 2) {
        collectRingOrPolyline(drawnLinePts.map(([lt, ln]) => [ln, lt] as [number, number]), false);
      }

      // 3. PostGIS Polygons
      const polyList = selectedPolygonsList.length > 0 ? selectedPolygonsList : filteredPolygons;
      polyList.forEach((p) => {
        const g = p.feature?.geometry;
        if (!g) return;
        if (g.type === 'Polygon') {
          (g.coordinates || []).forEach((ring: any[]) => collectRingOrPolyline(ring, true));
        } else if (g.type === 'MultiPolygon') {
          (g.coordinates || []).forEach((poly: any[]) => poly.forEach((ring: any[]) => collectRingOrPolyline(ring, true)));
        }
      });

      const bestByKind: Partial<Record<ArcGisSnapKind, { dist: number; lat: number; lng: number }>> = {};
      const recordCandidate = (kind: ArcGisSnapKind, dist: number, lat: number, lng: number) => {
        if (dist > tol) return;
        const curr = bestByKind[kind];
        if (!curr || dist < curr.dist) {
          bestByKind[kind] = { dist, lat, lng };
        }
      };

      // Check END, VERTEX, MIDPOINT, EDGE on nearby segments
      for (let i = 0; i < nearbySegs.length; i++) {
        const s = nearbySegs[i];
        const da = Math.hypot(targetPx.x - s.ax, targetPx.y - s.ay);
        const db = Math.hypot(targetPx.x - s.bx, targetPx.y - s.by);

        if (snapModes.END) {
          if (s.aIsEnd) recordCandidate('END', da, s.aLat, s.aLng);
          if (s.bIsEnd) recordCandidate('END', db, s.bLat, s.bLng);
        }
        if (snapModes.VERTEX) {
          recordCandidate('VERTEX', da, s.aLat, s.aLng);
          recordCandidate('VERTEX', db, s.bLat, s.bLng);
        }
        if (snapModes.MIDPOINT) {
          const mx = (s.ax + s.bx) * 0.5;
          const my = (s.ay + s.by) * 0.5;
          const dm = Math.hypot(targetPx.x - mx, targetPx.y - my);
          if (dm <= tol) {
            const mLL = map.layerPointToLatLng(L.point(mx, my));
            recordCandidate('MIDPOINT', dm, mLL.lat, mLL.lng);
          }
        }
        if (snapModes.EDGE) {
          const dx = s.bx - s.ax;
          const dy = s.by - s.ay;
          const lenSq = dx * dx + dy * dy;
          if (lenSq > 0) {
            const t = Math.max(0, Math.min(1, ((targetPx.x - s.ax) * dx + (targetPx.y - s.ay) * dy) / lenSq));
            const px = s.ax + t * dx;
            const py = s.ay + t * dy;
            const dEdge = Math.hypot(targetPx.x - px, targetPx.y - py);
            if (dEdge <= tol) {
              const eLL = map.layerPointToLatLng(L.point(px, py));
              recordCandidate('EDGE', dEdge, eLL.lat, eLL.lng);
            }
          }
        }
      }

      // Check INTERSECTION among nearby segments (capped at 40 segs for microsecond responsiveness)
      if (snapModes.INTERSECTION && nearbySegs.length >= 2) {
        const cap = Math.min(nearbySegs.length, 40);
        for (let i = 0; i < cap; i++) {
          const s1 = nearbySegs[i];
          for (let j = i + 1; j < cap; j++) {
            const s2 = nearbySegs[j];
            if (s1.groupId === s2.groupId && Math.abs(s1.segIdx - s2.segIdx) <= 1) continue;
            const x1 = s1.ax, y1 = s1.ay, x2 = s1.bx, y2 = s1.by;
            const x3 = s2.ax, y3 = s2.ay, x4 = s2.bx, y4 = s2.by;
            const denom = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
            if (Math.abs(denom) < 1e-6) continue;
            const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / denom;
            const u = -((x1 - x2) * (y1 - y3) - (y1 - y2) * (x1 - x3)) / denom;
            if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
              const ix = x1 + t * (x2 - x1);
              const iy = y1 + t * (y2 - y1);
              const di = Math.hypot(targetPx.x - ix, targetPx.y - iy);
              if (di <= tol) {
                const iLL = map.layerPointToLatLng(L.point(ix, iy));
                recordCandidate('INTERSECTION', di, iLL.lat, iLL.lng);
              }
            }
          }
        }
      }

      // Check POINT (Towers + CAD Annotations)
      if (snapModes.POINT) {
        towerSourceInfo.points.forEach((tp) => {
          if (!viewBounds.contains([tp.lat, tp.lng])) return;
          const pPx = map.latLngToLayerPoint([tp.lat, tp.lng]);
          recordCandidate('POINT', Math.hypot(targetPx.x - pPx.x, targetPx.y - pPx.y), tp.lat, tp.lng);
        });
        resolvedAnnotations.slice(0, 400).forEach((ann) => {
          if (!viewBounds.contains([ann.lat, ann.lng])) return;
          const pPx = map.latLngToLayerPoint([ann.lat, ann.lng]);
          recordCandidate('POINT', Math.hypot(targetPx.x - pPx.x, targetPx.y - pPx.y), ann.lat, ann.lng);
        });
      }

      // ArcGIS Pro Snap Priority Order
      const priority: ArcGisSnapKind[] = ['INTERSECTION', 'END', 'POINT', 'MIDPOINT', 'VERTEX', 'EDGE'];
      for (const kind of priority) {
        const hit = bestByKind[kind];
        if (hit) {
          return { lat: hit.lat, lng: hit.lng, kind, label: SNAP_KIND_META[kind].label };
        }
      }

      return fallback;
    },
    [snapEnabled, snapTolerancePx, snapModes, uploadedLines, completedDrawnLines, drawnLinePts, selectedPolygonsList, filteredPolygons, towerSourceInfo.points, resolvedAnnotations]
  );

  // Initialize Leaflet Map once
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    const map = L.map(mapContainerRef.current, {
      center: [0.33, 101.02],
      zoom: 14,
      maxZoom: 22,
      doubleClickZoom: false
    });
    mapRef.current = map;

    polyLayerGroupRef.current = L.layerGroup().addTo(map);
    labelLayerGroupRef.current = L.layerGroup().addTo(map);
    towerLayerGroupRef.current = L.layerGroup().addTo(map);
    cutterLayerGroupRef.current = L.layerGroup().addTo(map);
    annotationLayerGroupRef.current = L.layerGroup().addTo(map);
    previewLayerGroupRef.current = L.layerGroup().addTo(map);
    drawLayerGroupRef.current = L.layerGroup().addTo(map);
    lassoLayerGroupRef.current = L.layerGroup().addTo(map);
    snapLayerGroupRef.current = L.layerGroup().addTo(map);

    const handleZoom = () => setMapZoom(map.getZoom());
    const handleLiveCoords = (ev: L.LeafletMouseEvent) => {
      if (cursorCoordsElRef.current) {
        cursorCoordsElRef.current.textContent = `${ev.latlng.lat.toFixed(6)}, ${ev.latlng.lng.toFixed(6)}`;
      }
    };
    map.on('zoomend', handleZoom);
    map.on('mousemove', handleLiveCoords);

    return () => {
      map.off('zoomend', handleZoom);
      map.off('mousemove', handleLiveCoords);
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Re-calculate Leaflet map size whenever Fullscreen / Side Docks toggle
  useEffect(() => {
    const t = window.setTimeout(() => {
      try {
        mapRef.current?.invalidateSize({ animate: false });
      } catch {
        // ignore
      }
    }, 120);
    return () => window.clearTimeout(t);
  }, [isFullscreenPro, isContentsOpen, isRightDockOpen]);

  // Update Basemap tiles
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (baseLayerRef.current) {
      map.removeLayer(baseLayerRef.current);
      baseLayerRef.current = null;
    }
    const defs: Record<BasemapId, { url: string; attr: string }> = {
      GOOGLE_SAT: { url: 'https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', attr: 'Google Satellite' },
      ESRI_SAT: { url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', attr: 'ESRI World Imagery' },
      OSM: { url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', attr: 'OpenStreetMap' },
      DARK: { url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', attr: 'CartoDB Dark' }
    };
    const cfg = defs[basemap];
    baseLayerRef.current = L.tileLayer(cfg.url, {
      attribution: cfg.attr,
      maxZoom: 22,
      maxNativeZoom: basemap === 'GOOGLE_SAT' ? 21 : 19
    }).addTo(map);
    baseLayerRef.current.bringToBack();
  }, [basemap]);

  // Attach / Update Aerial COG Streaming Layer
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (cogLayerRef.current) {
      map.removeLayer(cogLayerRef.current);
      cogLayerRef.current = null;
    }
    if (!cogConfig?.fileId || !showCog) return;

    const layer = new CogDriveGridLayer({
      fileId: cogConfig.fileId,
      accessToken,
      googleApiKey: customDriveApiKey,
      epsgOverride: cogConfig.epsgOverride || '',
      opacity: cogConfig.opacity ?? 1,
      zIndex: 200
    });
    layer.addTo(map);
    cogLayerRef.current = layer;

    return () => {
      if (cogLayerRef.current && mapRef.current) {
        mapRef.current.removeLayer(cogLayerRef.current);
        cogLayerRef.current = null;
      }
    };
  }, [cogConfig?.fileId, cogConfig?.epsgOverride, cogConfig?.opacity, showCog, accessToken, customDriveApiKey]);

  const applyLassoToPolygons = useCallback(
    (pts: Array<[number, number]>, additive: boolean) => {
      if (pts.length < 3) return;

      // When split preview pieces are active, lasso selects preview pieces for quick Batch Fill!
      if (splitPreviewPieces.length > 0) {
        const hitUids: string[] = [];
        splitPreviewPieces.forEach((pc) => {
          const pcCenter = computeGeometryCenterLatLng(pc.geometry_4326);
          if (doesPolygonGeomIntersectLasso(pc.geometry_4326, pcCenter, pts)) {
            hitUids.push(pc.uid);
          }
        });
        setSelectedPreviewUids((prev) => {
          const next = additive ? new Set(prev) : new Set<string>();
          hitUids.forEach(u => next.add(u));
          return next;
        });
        setActivePreviewPopupUid(null);
        setLassoPts([]);
        if (hitUids.length > 0) {
          setPreviewBatchOpen(true);
        }
        setFeedback({
          type: hitUids.length > 0 ? 'success' : 'info',
          text: hitUids.length > 0
            ? `${hitUids.length} pecahan preview di dalam poligon seleksi terpilih! Isi Desa / Span / Symbology / Nama Awal Batch di panel kanan.`
            : 'Tidak ada pecahan preview yang menyentuh poligon seleksi.'
        });
        return;
      }

      const hitIds: number[] = [];
      filteredPolygons.forEach((pf) => {
        if (doesPolygonGeomIntersectLasso(pf.feature?.geometry, pf.center, pts)) {
          hitIds.push(pf.id);
        }
      });
      setSelectedPolyIds((prev) => {
        const next = additive ? new Set(prev) : new Set<number>();
        hitIds.forEach(id => next.add(id));
        return next;
      });
      setActivePopupPolyId(null);
      setLassoPts([]);
      if (hitIds.length >= 2) {
        setQuickBatchOpen(true);
      }
      setFeedback({
        type: hitIds.length > 0 ? 'success' : 'info',
        text: hitIds.length > 0
          ? `${hitIds.length} poligon di dalam poligon seleksi berhasil dipilih! Kamu bisa langsung isi Desa/Span secara batch.`
          : 'Tidak ada poligon yang menyentuh poligon seleksi tersebut.'
      });
    },
    [filteredPolygons, splitPreviewPieces]
  );

  const applyLassoToLines = useCallback(
    (pts: Array<[number, number]>, additive: boolean) => {
      if (pts.length < 3 || uploadedLines.length === 0) return;
      const hitUids: string[] = [];
      uploadedLines.forEach((lineItem) => {
        if (doesLineGeomIntersectLasso(lineItem.geometry, pts)) {
          hitUids.push(lineItem.uid);
        }
      });
      setSelectedLineUids((prev) => {
        const next = additive ? new Set(prev) : new Set<string>();
        hitUids.forEach(u => next.add(u));
        return next;
      });
      setLassoPts([]);
      setFeedback({
        type: hitUids.length > 0 ? 'success' : 'info',
        text: hitUids.length > 0
          ? `${hitUids.length} garis pemotong GeoJSON di dalam area terpilih!`
          : 'Tidak ada garis GeoJSON di dalam area seleksi tersebut.'
      });
    },
    [uploadedLines]
  );

  // Map Click, Double-Click & Live Magnet Snap Preview handler for Manual Drawing & Lasso
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const container = map.getContainer();
    container.style.cursor = toolMode === 'DRAW_LINE' || toolMode === 'SELECT_BY_POLYGON' ? 'crosshair' : '';

    const clearSnapVisuals = () => {
      snapLayerGroupRef.current?.clearLayers();
      if (rubberbandLineRef.current) {
        try {
          rubberbandLineRef.current.remove();
        } catch {
          // ignore
        }
        rubberbandLineRef.current = null;
      }
    };

    if (toolMode !== 'DRAW_LINE' && toolMode !== 'SELECT_BY_POLYGON') {
      clearSnapVisuals();
    }

    const handleMouseMove = (e: L.LeafletMouseEvent) => {
      if (toolMode !== 'DRAW_LINE' && toolMode !== 'SELECT_BY_POLYGON') return;
      const snap = findArcGisSnapPoint(e.latlng);
      const sGroup = snapLayerGroupRef.current;
      if (sGroup) {
        sGroup.clearLayers();
        if (snap.kind) {
          const meta = SNAP_KIND_META[snap.kind];
          L.marker([snap.lat, snap.lng], {
            interactive: false,
            icon: L.divIcon({
              className: 'arcgis-snap-indicator',
              html: `<div style="position:relative;transform:translate(-50%,-50%);pointer-events:none;">
                <div style="width:14px;height:14px;border:2px solid ${meta.color};background:${meta.bg}cc;border-radius:${snap.kind === 'POINT' ? '999px' : '2px'};display:flex;align-items:center;justify-content:center;color:#fff;font-size:10px;font-weight:900;box-shadow:0 0 8px ${meta.color};">${meta.glyph}</div>
                <div style="position:absolute;left:16px;top:-4px;background:rgba(2,6,23,0.92);color:${meta.color};border:1px solid ${meta.color};border-radius:4px;padding:1px 5px;font-size:9.5px;font-weight:800;white-space:nowrap;">${meta.label}</div>
              </div>`,
              iconSize: [0, 0]
            })
          }).addTo(sGroup);
        }
      }

      if (toolMode === 'DRAW_LINE' && drawnLinePts.length > 0) {
        const lastPt = drawnLinePts[drawnLinePts.length - 1];
        const nextPts: [number, number][] = [lastPt, [snap.lat, snap.lng]];
        if (!rubberbandLineRef.current) {
          rubberbandLineRef.current = L.polyline(nextPts, {
            color: snap.kind ? '#22d3ee' : '#fda4af',
            weight: 2.5,
            dashArray: '4 4',
            interactive: false
          }).addTo(map);
        } else {
          rubberbandLineRef.current.setLatLngs(nextPts);
          rubberbandLineRef.current.setStyle({ color: snap.kind ? '#22d3ee' : '#fda4af' });
        }
      } else if (rubberbandLineRef.current) {
        rubberbandLineRef.current.remove();
        rubberbandLineRef.current = null;
      }
    };

    const handleClick = (e: L.LeafletMouseEvent) => {
      if (toolMode === 'DRAW_LINE') {
        const snap = findArcGisSnapPoint(e.latlng);
        setDrawnLinePts(prev => [...prev, [snap.lat, snap.lng]]);
      } else if (toolMode === 'SELECT_BY_POLYGON') {
        const snap = snapEnabled ? findArcGisSnapPoint(e.latlng) : { lat: e.latlng.lat, lng: e.latlng.lng };
        setLassoPts(prev => [...prev, [snap.lat, snap.lng]]);
      }
    };

    const handleDblClick = (e: L.LeafletMouseEvent) => {
      if (toolMode === 'DRAW_LINE') {
        L.DomEvent.stop(e);
        setDrawnLinePts(prev => {
          if (prev.length >= 2) {
            setCompletedDrawnLines(lines => [...lines, prev]);
            return [];
          }
          return prev;
        });
      } else if (toolMode === 'SELECT_BY_POLYGON') {
        L.DomEvent.stop(e);
        setLassoPts(prev => {
          if (prev.length >= 3) {
            applyLassoToPolygons(prev, false);
            return [];
          }
          return prev;
        });
      }
    };

    map.on('mousemove', handleMouseMove);
    map.on('mouseout', clearSnapVisuals);
    map.on('click', handleClick);
    map.on('dblclick', handleDblClick);
    return () => {
      container.style.cursor = '';
      clearSnapVisuals();
      map.off('mousemove', handleMouseMove);
      map.off('mouseout', clearSnapVisuals);
      map.off('click', handleClick);
      map.off('dblclick', handleDblClick);
    };
  }, [toolMode, snapEnabled, drawnLinePts, findArcGisSnapPoint, applyLassoToPolygons]);

  // Render Lasso Selection Polygon on Map
  useEffect(() => {
    const lGroup = lassoLayerGroupRef.current;
    if (!lGroup) return;
    lGroup.clearLayers();
    if (lassoPts.length === 0) return;

    if (lassoPts.length >= 3) {
      L.polygon(lassoPts, {
        color: '#a855f7',
        weight: 2.5,
        dashArray: '6 4',
        fillColor: '#a855f7',
        fillOpacity: 0.2,
        interactive: false
      }).addTo(lGroup);
    } else {
      L.polyline(lassoPts, { color: '#a855f7', weight: 2.5, dashArray: '6 4', interactive: false }).addTo(lGroup);
    }
    lassoPts.forEach((pt) => {
      L.circleMarker(pt, {
        radius: 4,
        color: '#fff',
        weight: 2,
        fillColor: '#a855f7',
        fillOpacity: 1,
        interactive: false
      }).addTo(lGroup);
    });
  }, [lassoPts]);

  // Render PostGIS Polygons + Labels
  useEffect(() => {
    const group = polyLayerGroupRef.current;
    const lblGroup = labelLayerGroupRef.current;
    if (!group || !lblGroup) return;
    group.clearLayers();
    lblGroup.clearLayers();

    filteredPolygons.forEach((pf) => {
      if (pf.isBuilding && !showBuildingsOnMap) return;
      if (!pf.isBuilding && !showPolysOnMap) return;
      const isSelected = selectedPolyIds.has(pf.id);
      const isPopupFocused = activePopupPolyId === pf.id;
      const color = isPopupFocused ? '#f97316' : isSelected ? '#10b981' : pf.isBuilding ? '#f59e0b' : '#38bdf8';
      const fillOpacity = isSelected || isPopupFocused ? 0.48 : pf.isBuilding ? 0.35 : 0.22;
      const allowPolyClick = toolMode === 'SELECT_POLYGON' || toolMode === 'POPUP_EDIT';

      const geoLayer = L.geoJSON(pf.feature, {
        style: {
          color,
          weight: isPopupFocused ? 4 : isSelected ? 3 : 1.5,
          fillColor: color,
          fillOpacity
        },
        interactive: allowPolyClick
      });

      geoLayer.on('click', (ev) => {
        if (!allowPolyClick) return;
        L.DomEvent.stopPropagation(ev);
        if (toolMode === 'POPUP_EDIT') {
          setSelectedPolyIds(new Set([pf.id]));
          setActivePopupPolyId(pf.id);
          setActivePreviewPopupUid(null);
          setQuickBatchOpen(false);
          return;
        }
        setSelectedPolyIds((prev) => {
          const next = new Set(prev);
          if (next.has(pf.id)) next.delete(pf.id);
          else next.add(pf.id);
          if (next.size < 2) setQuickBatchOpen(false);
          return next;
        });
      });

      geoLayer.bindTooltip(
        `<div class="text-[11px] font-sans">
          <div><b>PG #${pf.id}</b> &bull; No. <b>${pf.nobiddis || '-'}</b> ${pf.isBuilding ? '(BANGUNAN)' : ''}</div>
          <div>${pf.desa || '(Desa Kosong)'} &bull; ${pf.span || '(Span Kosong)'}</div>
          <div>Nama Awal: <b>${pf.namaawal || '-'}</b> | Luas: ${pf.areaRaw || '-'} m²</div>
        </div>`,
        { sticky: true }
      );
      geoLayer.addTo(group);

      if (showLabels && pf.center && (pf.nobiddis || pf.namaawal)) {
        const badge = L.marker(pf.center, {
          interactive: false,
          icon: L.divIcon({
            className: 'postgis-editor-nobid-label',
            html: `<div style="background:${isSelected ? '#065f46' : pf.isBuilding ? '#78350f' : 'rgba(15,23,42,0.82)'};color:#fff;border:1px solid ${isSelected ? '#34d399' : '#94a3b8'};border-radius:6px;padding:1px 5px;font-size:10px;font-weight:800;white-space:nowrap;transform:translate(-50%,-50%);display:inline-block;">${pf.nobiddis || '?'}${pf.namaawal ? ` · ${pf.namaawal.slice(0, 14)}` : ''}</div>`,
            iconSize: [0, 0]
          })
        });
        badge.addTo(lblGroup);
      }
    });
  }, [filteredPolygons, selectedPolyIds, activePopupPolyId, toolMode, showLabels, showPolysOnMap, showBuildingsOnMap]);

  // Zoom to any list of polygons
  const zoomMapToPolygonList = useCallback((items: typeof postgisFeatures) => {
    const map = mapRef.current;
    if (!map || items.length === 0) return;
    const bounds = L.latLngBounds([]);
    items.forEach((pf) => {
      try {
        const b = L.geoJSON(pf.feature).getBounds();
        if (b.isValid()) bounds.extend(b);
      } catch {
        // ignore invalid geometry bounds
      }
    });
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [32, 32], maxZoom: 19 });
    }
  }, []);

  const handleZoomToFiltered = useCallback(() => {
    zoomMapToPolygonList(filteredPolygons);
  }, [filteredPolygons, zoomMapToPolygonList]);

  useEffect(() => {
    if (filteredPolygons.length > 0) {
      handleZoomToFiltered();
    }
  }, [desaFilter, spanFilter]);

  // Render Tower Markers
  useEffect(() => {
    const tGroup = towerLayerGroupRef.current;
    if (!tGroup) return;
    tGroup.clearLayers();
    if (!showTowersOnMap) return;
    towerSourceInfo.points.forEach((tp) => {
      const m = L.circleMarker([tp.lat, tp.lng], {
        radius: 5,
        color: '#ef4444',
        weight: 2,
        fillColor: '#fef08a',
        fillOpacity: 0.9,
        interactive: true
      });
      m.bindTooltip(`Tower #${tp.urut} (${tp.label})`, { direction: 'top' });
      m.addTo(tGroup);
    });
  }, [towerSourceInfo.points, showTowersOnMap]);

  // Render CAD Annotation Labels on Map (supports True DWG Height + Rotation + Center, or Fixed Badge)
  useEffect(() => {
    const aGroup = annotationLayerGroupRef.current;
    if (!aGroup) return;
    aGroup.clearLayers();
    if (!showAnnotations || resolvedAnnotations.length === 0) return;

    // Cap rendered DOM markers to prevent browser slowdown on huge DXF dumps (spatial join still uses ALL points!)
    const displayList = resolvedAnnotations.slice(0, 600);
    displayList.forEach((ann) => {
      const escaped = ann.text.replace(/</g, '&lt;').replace(/>/g, '&gt;');
      let html = '';

      if (annotationStyleMode === 'DWG_TRUE') {
        const latRad = (ann.lat * Math.PI) / 180;
        const metersPerPx = (156543.03392 * Math.cos(latRad)) / Math.pow(2, mapZoom);
        const hMeters = ann.heightMeters || 2.0;
        const fontPx = Math.max(4, Math.min(48, (hMeters / Math.max(0.01, metersPerPx)) * 1.15));
        const cssRotate = ann.angleDeg ? -ann.angleDeg : 0;
        const opacity = fontPx < 5.5 ? 0.55 : 0.96;
        html = `<div style="transform:translate(-50%,-50%) rotate(${cssRotate.toFixed(2)}deg);transform-origin:center center;color:#fef08a;font-size:${fontPx.toFixed(1)}px;line-height:1.05;font-weight:700;font-family:Arial,sans-serif;white-space:nowrap;text-shadow:-1px -1px 0 rgba(0,0,0,0.92),1px -1px 0 rgba(0,0,0,0.92),-1px 1px 0 rgba(0,0,0,0.92),1px 1px 0 rgba(0,0,0,0.92);cursor:pointer;opacity:${opacity};user-select:none;">${escaped}</div>`;
      } else {
        html = `<div style="background:rgba(254,240,138,0.92);color:#422006;border:1px solid #eab308;border-radius:4px;padding:1px 4px;font-size:9.5px;font-weight:800;white-space:nowrap;transform:translate(-50%,-50%);box-shadow:0 1px 4px rgba(0,0,0,0.5);cursor:pointer;">${escaped}</div>`;
      }

      const marker = L.marker([ann.lat, ann.lng], {
        interactive: toolMode !== 'DRAW_LINE',
        icon: L.divIcon({
          className: 'cad-annotation-label',
          html,
          iconSize: [0, 0]
        })
      });

      marker.on('click', async (ev) => {
        L.DomEvent.stopPropagation(ev);
        const copiedOk = await handleCopyAnnotationText(ann.text, ann.cadLayer);
        const clipboardNote = copiedOk ? 'Tersalin otomatis ke clipboard (siap Ctrl+V)!' : 'Siap disalin lewat tombol Copy.';

        if (selectedPolygonsList.length === 1 && activePopupPolyId === null && !activePreviewPopupUid) {
          setAttrForm(f => ({ ...f, namaawal: ann.text }));
          setEditorTab('MERGE_ATTR');
          setFeedback({
            type: 'success',
            text: `Anotasi "${ann.text}" tersalin ke clipboard & diisi ke Nama Awal PG #${selectedPolygonsList[0].id}.`
          });
        } else {
          setFeedback({
            type: copiedOk ? 'success' : 'info',
            text: `Anotasi CAD [${ann.cadLayer || 'TEXT'}]: "${ann.text}" — ${clipboardNote}`
          });
        }
      });

      const metaExtra = ann.heightMeters || ann.angleDeg
        ? `<br/><span style="color:#94a3b8;font-size:10px;">Tinggi: ${ann.heightMeters ? `${ann.heightMeters} m` : '-'} | Rotasi: ${ann.angleDeg ?? 0}°</span>`
        : '';
      marker.bindTooltip(`Anotasi CAD (${ann.cadLayer || '-'}): <b>${escaped}</b>${metaExtra}<br/><i>Klik untuk copy nama ke clipboard</i>`);
      marker.addTo(aGroup);
    });
  }, [resolvedAnnotations, showAnnotations, annotationStyleMode, mapZoom, toolMode, selectedPolygonsList, activePopupPolyId, activePreviewPopupUid, handleCopyAnnotationText]);

  // Render Uploaded GeoJSON Cutter Lines
  useEffect(() => {
    const cGroup = cutterLayerGroupRef.current;
    if (!cGroup) return;
    cGroup.clearLayers();
    if (!showCuttersOnMap) return;

    uploadedLines.forEach((lineItem) => {
      const isSelected = selectedLineUids.has(lineItem.uid);
      const lyr = L.geoJSON(
        { type: 'Feature', geometry: lineItem.geometry, properties: lineItem.props } as any,
        {
          style: {
            color: isSelected ? '#ec4899' : '#facc15',
            weight: isSelected ? 5 : 3,
            dashArray: isSelected ? undefined : '6 4',
            opacity: isSelected ? 1 : 0.85
          },
          interactive: toolMode !== 'DRAW_LINE'
        }
      );

      lyr.on('click', (ev) => {
        if (toolMode === 'DRAW_LINE') return;
        L.DomEvent.stopPropagation(ev);
        setSelectedLineUids((prev) => {
          const next = new Set(prev);
          if (next.has(lineItem.uid)) next.delete(lineItem.uid);
          else next.add(lineItem.uid);
          return next;
        });
      });

      lyr.bindTooltip(
        `<div class="text-[11px]"><b>Garis Potong:</b> ${lineItem.label}<br/><i>Klik untuk ${isSelected ? 'batalkan pilih' : 'pilih garis ini'}</i></div>`,
        { sticky: true }
      );
      lyr.addTo(cGroup);
    });
  }, [uploadedLines, selectedLineUids, toolMode, showCuttersOnMap]);

  // Render Manual Drawn Line
  useEffect(() => {
    const dGroup = drawLayerGroupRef.current;
    if (!dGroup) return;
    dGroup.clearLayers();

    completedDrawnLines.forEach((pts, idx) => {
      L.polyline(pts, { color: '#ec4899', weight: 4 }).bindTooltip(`Garis Manual #${idx + 1}`).addTo(dGroup);
    });
    if (drawnLinePts.length > 0) {
      L.polyline(drawnLinePts, { color: '#f43f5e', weight: 3, dashArray: '5 5' }).addTo(dGroup);
      drawnLinePts.forEach((pt) => {
        L.circleMarker(pt, { radius: 4, color: '#fff', weight: 2, fillColor: '#f43f5e', fillOpacity: 1 }).addTo(dGroup);
      });
    }
  }, [drawnLinePts, completedDrawnLines]);

  // Render Split Preview Pieces (clicking any piece opens Floating Popup Edit right on map!)
  useEffect(() => {
    const pGroup = previewLayerGroupRef.current;
    if (!pGroup) return;
    pGroup.clearLayers();

    splitPreviewPieces.forEach((piece, idx) => {
      const color = PREVIEW_PIECE_COLORS[idx % PREVIEW_PIECE_COLORS.length];
      const isFocused = activePreviewPopupUid === piece.uid;
      const isBatchChecked = selectedPreviewUids.has(piece.uid);
      const lyr = L.geoJSON(
        { type: 'Feature', geometry: piece.geometry_4326, properties: {} } as any,
        {
          style: {
            color: isFocused ? '#ffffff' : isBatchChecked ? '#fde047' : color,
            weight: isFocused ? 4.5 : isBatchChecked ? 3.5 : 2.5,
            fillColor: color,
            fillOpacity: isFocused ? 0.68 : 0.45
          },
          interactive: toolMode !== 'DRAW_LINE' && toolMode !== 'SELECT_BY_POLYGON'
        }
      );
      lyr.on('click', (ev) => {
        if (toolMode === 'DRAW_LINE' || toolMode === 'SELECT_BY_POLYGON') return;
        L.DomEvent.stopPropagation(ev);
        setActivePreviewPopupUid(piece.uid);
        setActivePopupPolyId(null);
      });
      lyr.bindTooltip(
        `<b>Pecahan #${idx + 1}</b> (Klik untuk Popup Edit)<br/>Desa: ${piece.desa || '-'} | No: ${piece.nobiddis || '-'}<br/>Nama Awal: <b>${piece.namaawal || '-'}</b> | Luas: <b>${piece.area_m2.toFixed(2)} m²</b>`,
        { sticky: true }
      );
      lyr.addTo(pGroup);
    });
  }, [splitPreviewPieces, activePreviewPopupUid, selectedPreviewUids, toolMode]);

  // Handlers
  const handleRefreshAll = async () => {
    if (isRefreshingMap) return;
    setIsRefreshingMap(true);
    try {
      if (onRefreshSupabaseGeo) await onRefreshSupabaseGeo();
      await loadHistory();
    } finally {
      setIsRefreshingMap(false);
    }
  };

  /**
   * Parses an uploaded GeoJSON (exported from DWG/AutoCAD) and extracts:
   * - Cutter Lines (LineString / MultiLineString / Polygon ring boundary)
   * - CAD Annotation Points (Point / MultiPoint / Text centroids)
   */
  const parseCadGeoJSONUpload = async (file: File, mode: 'COMBINED' | 'ANNOTATION_ONLY') => {
    const txt = await file.text();
    const rawJson = JSON.parse(txt);
    const { geojson, detectedEpsg, reprojected } = normalizeUploadedGeoJSONToWgs84(rawJson, uploadEpsgHint || undefined);

    const extractedLines: UploadedLineItem[] = [];
    const extractedAnnots: RawAnnotationItem[] = [];

    const inspectFeatureGeom = (geom: any, props: any, idxLabel: number) => {
      if (!geom || !geom.type) return;
      const gType = geom.type;
      const cadLayer = getPropCI(props, ['layer', 'Layer', 'LAYER', 'RefName', 'Entity']) || '';

      if (gType === 'Point' && Array.isArray(geom.coordinates)) {
        const lng = Number(geom.coordinates[0]);
        const lat = Number(geom.coordinates[1]);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          extractedAnnots.push({
            uid: `ann_${Date.now()}_${extractedAnnots.length}`,
            lng,
            lat,
            props: props || {},
            cadLayer
          });
        }
      } else if (gType === 'MultiPoint' && Array.isArray(geom.coordinates)) {
        geom.coordinates.forEach((coord: any) => {
          const lng = Number(coord?.[0]);
          const lat = Number(coord?.[1]);
          if (Number.isFinite(lat) && Number.isFinite(lng)) {
            extractedAnnots.push({
              uid: `ann_${Date.now()}_${extractedAnnots.length}`,
              lng,
              lat,
              props: props || {},
              cadLayer
            });
          }
        });
      } else if ((gType === 'LineString' || gType === 'MultiLineString') && mode === 'COMBINED') {
        const lbl = getPropCI(props, ['layer', 'name', 'nama', 'ket', 'entity', 'handle']) || `Garis #${idxLabel}`;
        extractedLines.push({
          uid: `line_${Date.now()}_${extractedLines.length}`,
          label: lbl,
          layerName: cadLayer || '-',
          geometry: geom,
          props: props || {}
        });
      } else if ((gType === 'Polygon' || gType === 'MultiPolygon') && Array.isArray(geom.coordinates)) {
        if (mode === 'ANNOTATION_ONLY') {
          const c = computeGeometryCenterLatLng(geom);
          if (c) {
            extractedAnnots.push({
              uid: `ann_${Date.now()}_${extractedAnnots.length}`,
              lat: c[0],
              lng: c[1],
              props: props || {},
              cadLayer
            });
          }
        } else {
          const rings: any[] = gType === 'Polygon' ? geom.coordinates : geom.coordinates.flat();
          rings.forEach((ring) => {
            if (Array.isArray(ring) && ring.length >= 2) {
              extractedLines.push({
                uid: `line_${Date.now()}_${extractedLines.length}`,
                label: `${cadLayer || getPropCI(props, ['name']) || 'Boundary'} #${idxLabel}`,
                layerName: cadLayer || '-',
                geometry: { type: 'LineString', coordinates: ring },
                props: props || {}
              });
            }
          });
        }
      } else if (gType === 'GeometryCollection' && Array.isArray(geom.geometries)) {
        geom.geometries.forEach((sub: any) => inspectFeatureGeom(sub, props, idxLabel));
      }
    };

    const feats = geojson?.type === 'FeatureCollection'
      ? geojson.features
      : geojson?.type === 'Feature'
        ? [geojson]
        : [{ type: 'Feature', geometry: geojson, properties: {} }];

    (feats || []).forEach((f: any, idx: number) => inspectFeatureGeom(f?.geometry, f?.properties || {}, idx + 1));

    return { extractedLines, extractedAnnots, detectedEpsg, reprojected };
  };

  const handleUploadCutterGeoJSON = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setFeedback(null);
    try {
      const { extractedLines, extractedAnnots, detectedEpsg, reprojected } = await parseCadGeoJSONUpload(file, 'COMBINED');

      if (extractedLines.length === 0 && extractedAnnots.length === 0) {
        throw new Error('File GeoJSON tidak mengandung Garis (LineString) maupun Titik Anotasi (Point).');
      }

      if (extractedLines.length > 0) {
        setUploadedLines(extractedLines);
        setSelectedLineUids(new Set());
        setToolMode('SELECT_LINE');
      }
      if (extractedAnnots.length > 0) {
        setRawAnnotations(extractedAnnots);
        setShowAnnotations(true);
        setAnnotationPreviewResult(null);
      }

      const partsSummary: string[] = [];
      if (extractedLines.length > 0) partsSummary.push(`${extractedLines.length} garis pemotong`);
      if (extractedAnnots.length > 0) partsSummary.push(`${extractedAnnots.length} titik anotasi teks CAD`);

      setUploadInfoBanner(
        `Terbaca ${partsSummary.join(' + ')} dari "${file.name}" (CRS: ${detectedEpsg}${reprojected ? ' → Auto-Reproject ke WGS84' : ''}).`
      );
      setFeedback({
        type: 'success',
        text: `Berhasil memuat ${partsSummary.join(' dan ')}! Anotasi tampil di peta & bisa langsung di-Spatial Join ke namaawal.`
      });

      const map = mapRef.current;
      if (map && filteredPolygons.length === 0) {
        if (extractedLines.length > 0) {
          const tmp = L.geoJSON({ type: 'Feature', geometry: extractedLines[0].geometry, properties: {} } as any);
          if (tmp.getBounds().isValid()) map.fitBounds(tmp.getBounds(), { padding: [30, 30] });
        } else if (extractedAnnots.length > 0) {
          map.setView([extractedAnnots[0].lat, extractedAnnots[0].lng], 17);
        }
      }
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Gagal membaca file GeoJSON.' });
    }
  };

  const handleUploadAnnotationsOnly = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setFeedback(null);
    try {
      const { extractedAnnots, detectedEpsg, reprojected } = await parseCadGeoJSONUpload(file, 'ANNOTATION_ONLY');
      if (extractedAnnots.length === 0) {
        throw new Error('File GeoJSON anotasi tidak mengandung fitur Point/Label teks.');
      }
      setRawAnnotations(extractedAnnots);
      setShowAnnotations(true);
      setAnnotationPreviewResult(null);
      setFeedback({
        type: 'success',
        text: `Terbaca ${extractedAnnots.length} titik anotasi CAD dari "${file.name}" (CRS: ${detectedEpsg}${reprojected ? ' → WGS84' : ''}). Label kini tampil di peta & siap Spatial Join!`
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Gagal membaca file GeoJSON anotasi.' });
    }
  };

  const handleUploadTowerGeoJSON = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const txt = await file.text();
      const rawJson = JSON.parse(txt);
      const { geojson } = normalizeUploadedGeoJSONToWgs84(rawJson, uploadEpsgHint || undefined);
      setCustomTowerGeoJson(geojson);
      setCustomTowerName(file.name);
      setTowerUrutField('__AUTO__');
      setFeedback({ type: 'success', text: `Layer titik As Tower "${file.name}" berhasil dimuat.` });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Gagal membaca file GeoJSON Tower.' });
    }
  };

  const buildActiveCutterFeatureCollection = () => {
    const features: any[] = [];
    uploadedLines.forEach((lineItem) => {
      if (selectedLineUids.has(lineItem.uid)) {
        features.push({ type: 'Feature', geometry: lineItem.geometry, properties: lineItem.props });
      }
    });
    completedDrawnLines.forEach((pts) => {
      if (pts.length >= 2) {
        features.push({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: pts.map(([lat, lng]) => [lng, lat]) },
          properties: { source: 'manual_draw' }
        });
      }
    });
    if (drawnLinePts.length >= 2) {
      features.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: drawnLinePts.map(([lat, lng]) => [lng, lat]) },
        properties: { source: 'manual_draw_active' }
      });
    }
    return { type: 'FeatureCollection', features };
  };

  const activeCutterCount =
    selectedLineUids.size +
    completedDrawnLines.filter(p => p.length >= 2).length +
    (drawnLinePts.length >= 2 ? 1 : 0);

  const handlePreviewSplit = async () => {
    if (isBusy) return;
    if (selectedPolyIds.size === 0) {
      setFeedback({ type: 'error', text: 'Pilih minimal 1 poligon di peta terlebih dahulu (atau gunakan Query Filter).' });
      return;
    }
    const cutterFc = buildActiveCutterFeatureCollection();
    if (cutterFc.features.length === 0) {
      setFeedback({ type: 'error', text: 'Pilih minimal 1 garis GeoJSON di peta ATAU gambar garis potong manual terlebih dahulu.' });
      return;
    }

    setIsBusy(true);
    setFeedback(null);
    try {
      const res = await previewSplitPostgisPolygons({
        tableName: selectedTableName,
        polygonIds: Array.from(selectedPolyIds),
        cutterGeoJson: cutterFc,
        extendMeters,
        snapMeters
      });

      if (!res.pieces || res.pieces.length === 0) {
        setSplitPreviewPieces([]);
        setSplitStatsText(null);
        setFeedback({
          type: 'error',
          text: `Garis pemotong tidak membelah ${res.total_selected} poligon terpilih. Coba naikkan toleransi Extend/Snap atau pastikan garis memotong penuh.`
        });
        return;
      }

      const piecesByParent = new Map<number, number>();
      const editablePieces: EditableSplitPiece[] = res.pieces.map((pc, idx) => {
        const countSoFar = (piecesByParent.get(pc.source_id) || 0) + 1;
        piecesByParent.set(pc.source_id, countSoFar);
        const pa = pc.parent_attrs || {};
        const desa = getPropCI(pa, ['desa']).toUpperCase();
        const span = getPropCI(pa, ['Nama_Span', 'span']).toUpperCase();
        const parentNobid = getPropCI(pa, ['nobiddis', 'nobidis', 'NOBIDDC']);
        const suggestedNobid = countSoFar === 1
          ? (parentNobid || String(idx + 1))
          : (parentNobid ? `${parentNobid}.${countSoFar}` : String(idx + 1));

        return {
          ...pc,
          uid: `piece_${pc.source_id}_${pc.piece_index}_${idx}`,
          desa,
          span,
          nobiddis: suggestedNobid,
          nobiddc: /^\d+(\.\d+)?$/.test(suggestedNobid) ? suggestedNobid : getPropCI(pa, ['NOBIDDC']),
          driven: buildDrivenString(desa, span, suggestedNobid),
          symbology: getPropCI(pa, ['symbology']) || '1',
          namaawal: getPropCI(pa, ['namaawal']),
          namafinal: getPropCI(pa, ['namafinal']),
          ket: getPropCI(pa, ['ket']),
          jenisbang: getPropCI(pa, ['jenisbang']),
          kecamatan: getPropCI(pa, ['KECAMATAN']),
          kabupaten: getPropCI(pa, ['KABUPATEN']),
          rotate: getPropCI(pa, ['ROTATE'])
        };
      });

      setSplitPreviewPieces(editablePieces);
      setSelectedPreviewUids(new Set(editablePieces.map(p => p.uid)));
      setActivePreviewPopupUid(null);
      setSplitStatsText(
        `${res.split_parent_count} poligon berhasil terbelah menjadi ${editablePieces.length} pecahan (${res.unchanged_count} poligon tidak dilewati garis).`
      );
      setFeedback({
        type: 'success',
        text: `Preview berhasil: ${editablePieces.length} pecahan! Klik pecahan langsung di peta untuk membuka Popup isi field, atau gunakan Edit Batch di panel kanan.`
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Gagal menjalankan Preview Split Poligon.' });
    } finally {
      setIsBusy(false);
    }
  };

  const handleApplyPreviewBatch = () => {
    const targetUids = selectedPreviewUids.size > 0
      ? selectedPreviewUids
      : new Set(splitPreviewPieces.map(p => p.uid));
    if (targetUids.size === 0) return;

    const d = previewBatchDesa.trim().toUpperCase();
    const s = previewBatchSpan.trim().toUpperCase();
    const sym = previewBatchSymbology.trim();
    const na = previewBatchNamaAwal.trim();
    if (!d && !s && !sym && !na) {
      setFeedback({ type: 'error', text: 'Isi minimal 1 field Batch (Desa / Nama_Span / Symbology / Nama Awal) terlebih dahulu.' });
      return;
    }

    setSplitPreviewPieces(prev =>
      prev.map(item => {
        if (!targetUids.has(item.uid)) return item;
        const nextDesa = d || item.desa;
        const nextSpan = s || item.span;
        return {
          ...item,
          desa: nextDesa,
          span: nextSpan,
          symbology: sym || item.symbology,
          namaawal: na || item.namaawal,
          driven: buildDrivenString(nextDesa, nextSpan, item.nobiddis) || item.driven
        };
      })
    );
    setFeedback({
      type: 'success',
      text: `Atribut Batch berhasil diterapkan ke ${targetUids.size} pecahan preview! Klik "2. Simpan Pecahan ke PostGIS" jika sudah oke.`
    });
  };

  const handleApplyQuickMapBatch = async () => {
    if (isBusy || selectedPolygonsList.length < 2) return;
    const partial: Record<string, any> = {};
    if (quickBatchDesa.trim()) partial.desa = quickBatchDesa.trim().toUpperCase();
    if (quickBatchSpan.trim()) partial.Nama_Span = quickBatchSpan.trim().toUpperCase();
    if (quickBatchSymbology.trim()) partial.symbology = quickBatchSymbology.trim();
    if (quickBatchNamaAwal.trim()) partial.namaawal = quickBatchNamaAwal.trim();

    const changedKeys = Object.keys(partial);
    if (changedKeys.length === 0) {
      setFeedback({ type: 'error', text: 'Isi minimal 1 kolom Batch (mis. Nama Desa atau Span) sebelum menerapkan.' });
      return;
    }
    if (!window.confirm(
      `Terapkan [${changedKeys.join(', ')}] secara massal ke ${selectedPolygonsList.length} poligon terpilih di PostGIS "${selectedTableName}"?`
    )) {
      return;
    }

    setIsBusy(true);
    setFeedback(null);
    try {
      const updates = selectedPolygonsList.map(poly => ({
        id: poly.id,
        attrs: {
          ...partial,
          ...(partial.desa || partial.Nama_Span
            ? { DRIVEN: buildDrivenString(partial.desa || poly.desa, partial.Nama_Span || poly.span, poly.nobiddis) || poly.driven }
            : {})
        }
      }));
      const res = await updatePostgisPolygonAttrs({
        tableName: selectedTableName,
        updates,
        summary: `Batch cepat peta [${changedKeys.join(', ')}] pada ${updates.length} poligon`
      });
      setQuickBatchDesa('');
      setQuickBatchSpan('');
      setQuickBatchSymbology('');
      setQuickBatchNamaAwal('');
      setQuickBatchOpen(false);
      await handleRefreshAll();
      setFeedback({
        type: 'success',
        text: `Berhasil! ${res.updated_count} poligon diperbarui [${changedKeys.join(', ')}] secara massal (Undo #${res.history_id || '-'}).`
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Gagal menerapkan Batch Edit ke PostGIS.' });
    } finally {
      setIsBusy(false);
    }
  };

  const handleCommitSplit = async () => {
    if (isBusy || splitPreviewPieces.length === 0) return;
    const affectedParentIds: number[] = Array.from(
      new Set<number>(splitPreviewPieces.map(p => Number(p.source_id)).filter(n => Number.isFinite(n)))
    );
    if (!window.confirm(
      `Simpan ${splitPreviewPieces.length} poligon pecahan ini ke tabel PostGIS "${selectedTableName}" (menggantikan ${affectedParentIds.length} poligon induk)?\n\nPoligon induk otomatis di-backup ke Riwayat Undo sebelum diganti.`
    )) {
      return;
    }

    setIsBusy(true);
    setFeedback(null);
    try {
      const payload = splitPreviewPieces.map((pc) => ({
        geometry_4326: pc.geometry_4326,
        attrs: {
          desa: pc.desa,
          Nama_Span: pc.span,
          nobiddis: pc.nobiddis,
          NOBIDDC: pc.nobiddc,
          DRIVEN: pc.driven,
          symbology: pc.symbology,
          namaawal: pc.namaawal,
          namafinal: pc.namafinal,
          ket: pc.ket,
          jenisbang: pc.jenisbang,
          KECAMATAN: pc.kecamatan,
          KABUPATEN: pc.kabupaten,
          ROTATE: pc.rotate
        }
      }));

      const res = await commitSplitPostgisPolygons({
        tableName: selectedTableName,
        sourceIds: affectedParentIds,
        newPolygons: payload,
        summary: `Split ${affectedParentIds.length} poligon (#${affectedParentIds.join(', #')}) menjadi ${payload.length} pecahan`
      });

      setSplitPreviewPieces([]);
      setSplitStatsText(null);
      setSelectedPolyIds(new Set());
      setDrawnLinePts([]);
      setCompletedDrawnLines([]);
      await handleRefreshAll();
      setFeedback({
        type: 'success',
        text: `Berhasil! ${res.deleted_count} poligon diganti menjadi ${res.inserted_ids.length} pecahan baru (History Undo #${res.history_id}). Lanjutkan ke Tab Gabung & Edit (Spatial Join Anotasi) atau Toolbox Nomor.`
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Gagal menyimpan pecahan ke PostGIS.' });
    } finally {
      setIsBusy(false);
    }
  };

  const handleCommitMerge = async () => {
    if (isBusy || selectedPolygonsList.length < 2) return;
    const inheritPoly = selectedPolygonsList.find(p => p.id === mergeInheritSourceId) || selectedPolygonsList[0];
    const sourceIds = selectedPolygonsList.map(p => p.id);
    if (!window.confirm(
      `Gabungkan (Merge) ${sourceIds.length} poligon terpilih menjadi 1 poligon di "${selectedTableName}"?\n\nAtribut diwarisi dari PG #${inheritPoly.id} (${inheritPoly.driven || inheritPoly.nobiddis}). Riwayat asli disimpan di Undo.`
    )) {
      return;
    }

    setIsBusy(true);
    setFeedback(null);
    try {
      const cleanedAttrs = { ...(inheritPoly.props || {}) };
      delete cleanedAttrs.id;
      delete cleanedAttrs.gid;
      const res = await commitMergePostgisPolygons({
        tableName: selectedTableName,
        sourceIds,
        mergedAttrs: cleanedAttrs,
        summary: `Merge ${sourceIds.length} poligon (#${sourceIds.join(', #')}) mewarisi #${inheritPoly.id}`
      });
      setSelectedPolyIds(new Set());
      await handleRefreshAll();
      setFeedback({
        type: 'success',
        text: `Berhasil menggabungkan ${sourceIds.length} poligon menjadi PG #${res.new_id} (Luas: ${res.area_m2.toFixed(2)} m², Undo #${res.history_id})!`
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Gagal menggabungkan poligon.' });
    } finally {
      setIsBusy(false);
    }
  };

  const toggleBatchField = (fieldKey: string) => {
    setBatchCheckedFields(prev => {
      const next = new Set(prev);
      if (next.has(fieldKey)) next.delete(fieldKey);
      else next.add(fieldKey);
      return next;
    });
  };

  const handleSaveAttrs = async () => {
    if (isBusy || selectedPolygonsList.length === 0) return;
    const isBatch = selectedPolygonsList.length > 1;
    if (isBatch && batchCheckedFields.size === 0) {
      setFeedback({
        type: 'error',
        text: 'Mode Edit Massal aktif (>1 poligon): Centang minimal 1 kotak field yang ingin diubah serentak agar data kolom lain tidak tertimpa.'
      });
      return;
    }

    const ids = selectedPolygonsList.map(p => p.id);
    if (isBatch) {
      if (!window.confirm(
        `Terapkan perubahan pada kolom [${Array.from(batchCheckedFields).join(', ')}] ke ${ids.length} poligon terpilih? Kolom lain tidak akan diubah.`
      )) {
        return;
      }
    }

    setIsBusy(true);
    setFeedback(null);
    try {
      const payload = selectedPolygonsList.map((poly) => {
        if (!isBatch) {
          return {
            id: poly.id,
            attrs: { ...attrForm }
          };
        }
        const partial: Record<string, any> = {};
        batchCheckedFields.forEach((fk) => {
          partial[fk] = (attrForm as any)[fk];
        });
        return { id: poly.id, attrs: partial };
      });

      const res = await updatePostgisPolygonAttrs({
        tableName: selectedTableName,
        updates: payload,
        summary: isBatch
          ? `Edit massal [${Array.from(batchCheckedFields).join(', ')}] pada ${ids.length} poligon`
          : `Update atribut PG #${ids[0]}`
      });
      await handleRefreshAll();
      setFeedback({
        type: 'success',
        text: `Atribut ${res.updated_count} poligon berhasil diperbarui di PostGIS (Undo #${res.history_id || '-'}).`
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Gagal update atribut poligon.' });
    } finally {
      setIsBusy(false);
    }
  };

  const handleBatchRebuildDriven = async () => {
    if (isBusy || selectedPolygonsList.length === 0) return;
    const updates: Array<{ id: number; attrs: Record<string, any> }> = [];
    selectedPolygonsList.forEach(poly => {
      const built = buildDrivenString(poly.desa, poly.span, poly.nobiddis);
      if (built && built !== poly.driven) {
        updates.push({ id: poly.id, attrs: { DRIVEN: built } });
      }
    });
    if (updates.length === 0) {
      setFeedback({ type: 'info', text: 'Semua poligon terpilih sudah memiliki DRIVEN yang sesuai (DESA_SPAN_NOBID).' });
      return;
    }

    setIsBusy(true);
    setFeedback(null);
    try {
      const res = await updatePostgisPolygonAttrs({
        tableName: selectedTableName,
        updates,
        summary: `Rebuild DRIVEN otomatis pada ${updates.length} poligon`
      });
      await handleRefreshAll();
      setFeedback({
        type: 'success',
        text: `DRIVEN pada ${res.updated_count} poligon berhasil diperbarui otomatis (Undo #${res.history_id || '-'}).`
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Gagal rebuild DRIVEN.' });
    } finally {
      setIsBusy(false);
    }
  };

  const handleDeleteSelectedPolys = async () => {
    if (isBusy || selectedPolygonsList.length === 0) return;
    const ids = selectedPolygonsList.map(p => p.id);
    if (!window.confirm(
      `Hapus ${ids.length} poligon terpilih dari PostGIS "${selectedTableName}"?\n\n(Bisa dikembalikan kapan saja lewat Tab Riwayat & Undo.)`
    )) {
      return;
    }
    setIsBusy(true);
    setFeedback(null);
    try {
      const res = await deletePostgisPolygons({
        tableName: selectedTableName,
        sourceIds: ids,
        summary: `Hapus ${ids.length} poligon (#${ids.join(', #')})`
      });
      setSelectedPolyIds(new Set());
      await handleRefreshAll();
      setFeedback({
        type: 'success',
        text: `${res.deleted_count} poligon berhasil dihapus (dapat di-Undo dari History #${res.history_id}).`
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Gagal menghapus poligon.' });
    } finally {
      setIsBusy(false);
    }
  };

  const handleRunAnnotationSpatialJoin = async (dryRun: boolean) => {
    if (isBusy) return;
    if (resolvedAnnotations.length === 0) {
      setFeedback({
        type: 'error',
        text: 'Belum ada data teks anotasi CAD. Upload file .GeoJSON anotasi dari AutoCAD terlebih dahulu.'
      });
      return;
    }

    const targetIds: number[] = annotationScope === 'SELECTED'
      ? Array.from(selectedPolyIds)
      : filteredPolygons.map(p => p.id);

    if (targetIds.length === 0) {
      setFeedback({
        type: 'error',
        text: annotationScope === 'SELECTED'
          ? 'Pilih minimal 1 poligon di peta (atau ubah cakupan ke "Semua di Filter").'
          : 'Tidak ada poligon pada filter peta saat ini.'
      });
      return;
    }

    if (!dryRun) {
      if (!window.confirm(
        `Terapkan hasil Spatial Join Anotasi → kolom "${annotationTargetCol}" pada tabel PostGIS "${selectedTableName}"?\n\n• Hanya isi yang kosong: ${annotationOnlyFillEmpty ? 'YA' : 'TIDAK (Timpa)'}\n• Toleransi jarak: ${annotationToleranceM} m\n• Backup tersimpan di Riwayat Undo.`
      )) {
        return;
      }
    }

    setIsBusy(true);
    setFeedback(null);
    try {
      const res = await spatialJoinAnnotationsToPostgis({
        tableName: selectedTableName,
        polygonIds: targetIds,
        annotations: resolvedAnnotations.map(a => ({ lng: a.lng, lat: a.lat, text: a.text })),
        targetColumn: annotationTargetCol,
        onlyFillEmpty: annotationOnlyFillEmpty,
        toleranceMeters: annotationToleranceM,
        joinSeparator: ' ',
        dryRun
      });
      setAnnotationPreviewResult(res);
      if (dryRun) {
        setFeedback({
          type: 'info',
          text: `Preview Spatial Join: ${res.matched_count} poligon bertumpuk anotasi, ${res.updated_count} siap diisi ke "${res.target_column}" (${res.skipped_non_empty} dilewati karena sudah terisi).`
        });
      } else {
        await handleRefreshAll();
        setFeedback({
          type: 'success',
          text: `Berhasil mengisi "${res.target_column}" dari Anotasi CAD pada ${res.updated_count} poligon (Undo #${res.history_id || '-'}).`
        });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Gagal menjalankan Spatial Join Anotasi.' });
    } finally {
      setIsBusy(false);
    }
  };

  const handleRunKoridorToolbox = async (dryRun: boolean) => {
    if (isBusy) return;
    if (towerSourceInfo.points.length < 2) {
      setFeedback({
        type: 'error',
        text: 'Titik As Tower minimal harus 2 titik! Muat layer Tower di proyek atau upload file GeoJSON Titik Tower di panel Toolbox.'
      });
      return;
    }

    const tDesa = koridorScopeMode === 'FILTER' && desaFilter !== '__ALL__' && desaFilter !== EMPTY_DESA_TOKEN ? desaFilter : null;
    const tSpan = koridorScopeMode === 'FILTER' && spanFilter !== '__ALL__' && spanFilter !== EMPTY_SPAN_TOKEN ? spanFilter : null;
    const pIds: number[] | null = koridorScopeMode === 'SELECTED'
      ? Array.from(selectedPolyIds).map((id) => Number(id)).filter((id) => Number.isFinite(id))
      : null;

    if (koridorScopeMode === 'SELECTED' && (!pIds || pIds.length === 0)) {
      setFeedback({
        type: 'error',
        text: 'Pilih minimal 1 poligon di peta terlebih dahulu (klik, Seleksi Area, atau Query Poligon), atau ubah cakupan ke Cakupan Filter.'
      });
      return;
    }

    if (!dryRun) {
      const scopeDesc = koridorScopeMode === 'SELECTED'
        ? `${pIds!.length} Poligon Terpilih`
        : (tDesa || tSpan ? `${tDesa || 'Semua Desa'} / ${tSpan || 'Semua Span'}` : 'SELURUH TABEL');
      if (!window.confirm(
        `Terapkan penomoran koridor otomatis (${scopeDesc}) pada tabel "${selectedTableName}"?\n\n` +
        `• Bidang tanah diurutkan sepanjang As Tower (${towerSourceInfo.points.length} titik).\n` +
        `• Fitur BANGUNAN mewarisi nomor bidang tanah overlap terbesar (urut luas terbesar: A/0.1, B/0.2).\n` +
        `• Generate DRIVEN: ${koridorAlsoDriven ? 'YA' : 'TIDAK'}\n` +
        `• Backup otomatis tersimpan di Riwayat Undo.`
      )) {
        return;
      }
    }

    setIsBusy(true);
    setFeedback(null);
    try {
      const res = await autoNumberPostgisKoridor({
        tableName: selectedTableName,
        towers: towerSourceInfo.points.map(t => ({ urut: t.urut, lng: t.lng, lat: t.lat })),
        targetDesa: tDesa,
        targetSpan: tSpan,
        polygonIds: pIds,
        alsoUpdateDriven: koridorAlsoDriven,
        dryRun
      });
      setKoridorPreviewResult(res);

      if (dryRun) {
        setFeedback({
          type: 'info',
          text: `Preview Toolbox Selesai: ${res.land_count} tanah + ${res.building_count} bangunan dicek. Terdapat ${res.updated_count} perubahan nomor/DRIVEN (${res.unmatched_buildings_count} bangunan tanpa overlap).`
        });
      } else {
        await handleRefreshAll();
        setFeedback({
          type: 'success',
          text: `Toolbox Sukses! ${res.updated_count} poligon diperbarui di PostGIS (${res.land_count} tanah, ${res.building_count} bangunan; Undo #${res.history_id || '-'}).`
        });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Gagal menjalankan Toolbox Penomoran Koridor.' });
    } finally {
      setIsBusy(false);
    }
  };

  const handleUndoHistory = async (hist: PostgisEditHistoryEntry) => {
    if (isBusy || hist.reverted_at) return;
    if (!window.confirm(`Kembalikan (Undo) aksi "${hist.summary || hist.action_type}" (#${hist.history_id})?`)) {
      return;
    }
    setIsBusy(true);
    setFeedback(null);
    try {
      const res = await undoPostgisEdit({ historyId: hist.history_id });
      setSplitPreviewPieces([]);
      setSelectedPolyIds(new Set());
      await handleRefreshAll();
      setFeedback({
        type: 'success',
        text: `Undo #${res.history_id} berhasil: ${res.restored_deleted_count} poligon dipulihkan, ${res.removed_inserted_count} pecahan dihapus, ${res.reverted_attrs_count} atribut dikembalikan.`
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Gagal melakukan Undo.' });
    } finally {
      setIsBusy(false);
    }
  };

  const isBatchEditMode = selectedPolygonsList.length > 1;

  const renderAttrFieldInput = (
    fieldKey: Extract<keyof typeof attrForm, string>,
    label: string,
    extraProps?: { placeholder?: string; mono?: boolean; upper?: boolean; colSpan2?: boolean }
  ) => {
    const isChecked = !isBatchEditMode || batchCheckedFields.has(fieldKey);
    return (
      <div className={extraProps?.colSpan2 ? 'col-span-2' : ''}>
        <label className="text-[10px] text-slate-400 flex items-center gap-1.5 mb-0.5 cursor-pointer select-none">
          {isBatchEditMode && (
            <input
              type="checkbox"
              checked={isChecked}
              onChange={() => toggleBatchField(fieldKey)}
              className="accent-sky-500 cursor-pointer"
            />
          )}
          <span className={isBatchEditMode && isChecked ? 'text-sky-300 font-bold' : ''}>{label}</span>
        </label>
        <input
          type="text"
          value={attrForm[fieldKey]}
          disabled={isBatchEditMode && !isChecked}
          onChange={(e) => {
            const val = extraProps?.upper ? e.target.value.toUpperCase() : e.target.value;
            setAttrForm(f => ({ ...f, [fieldKey]: val }));
          }}
          placeholder={extraProps?.placeholder}
          className={`w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border text-xs ${
            isBatchEditMode && !isChecked
              ? 'border-white/5 text-slate-500 opacity-50 cursor-not-allowed'
              : 'border-white/15 text-white'
          } ${extraProps?.mono ? 'font-mono' : ''}`}
        />
      </div>
    );
  };

  const activeUndoHistory = useMemo(
    () => editHistory.find(h => !h.reverted_at) || null,
    [editHistory]
  );

  return (
    <div
      className={
        isFullscreenPro
          ? 'fixed inset-0 z-[999] bg-[#16191f] text-slate-100 flex flex-col overflow-hidden'
          : 'space-y-3'
      }
    >
      {/* Hidden input for Ribbon Upload CAD .GeoJSON */}
      <input
        ref={ribbonUploadInputRef}
        type="file"
        accept=".geojson,.json"
        onChange={handleUploadCutterGeoJSON}
        className="hidden"
      />

      {/* TOP QUICK ACCESS TITLE BAR */}
      <div className={`px-3 py-1.5 bg-[#10141b] border-b border-white/10 flex flex-wrap items-center justify-between gap-2 shrink-0 ${!isFullscreenPro ? 'rounded-t-2xl border-x border-t' : ''}`}>
        <div className="flex items-center gap-2 min-w-0">
          <div className="px-2 py-0.5 rounded bg-gradient-to-r from-sky-500 to-cyan-500 text-slate-950 font-black text-[10px] tracking-wider uppercase flex items-center gap-1 shrink-0">
            <Scissors className="w-3 h-3" />
            <span>VENTURA EDITOR PETA</span>
          </div>

          <select
            value={selectedTableName}
            onChange={(e) => setSelectedTableName(e.target.value)}
            className="px-2 py-1 rounded-lg bg-slate-900 border border-sky-500/35 text-[11px] font-bold text-sky-300 focus:outline-none max-w-[260px] truncate"
          >
            {postgisTables.length > 0 ? (
              postgisTables.map((t) => (
                <option key={t.table_name} value={t.table_name}>
                  PostGIS: {t.table_name} (SRID {t.srid})
                </option>
              ))
            ) : (
              <option value={selectedTableName}>PostGIS: {selectedTableName}</option>
            )}
          </select>

          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={isRefreshingMap || isBusy}
            className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-white/10 text-[11px] font-bold text-emerald-300 flex items-center gap-1 cursor-pointer disabled:opacity-40"
            title="Sinkronkan ulang layer langsung dari Supabase PostGIS"
          >
            <RefreshCw className={`w-3 h-3 ${isRefreshingMap ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">{isRefreshingMap ? 'Memuat...' : 'Refresh PostGIS'}</span>
          </button>

          {activeUndoHistory && (
            <button
              type="button"
              onClick={() => handleUndoHistory(activeUndoHistory)}
              disabled={isBusy}
              className="px-2 py-1 rounded-lg bg-violet-500/15 hover:bg-violet-500/25 border border-violet-500/35 text-[11px] font-bold text-violet-300 flex items-center gap-1 cursor-pointer disabled:opacity-40"
              title={`Undo cepat: ${activeUndoHistory.summary || activeUndoHistory.action_type}`}
            >
              <Undo2 className="w-3 h-3" />
              <span className="hidden md:inline">Undo (#{activeUndoHistory.history_id})</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {selectedPolyIds.size > 0 && (
            <span className="px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-[10.5px] font-black font-mono">
              {selectedPolyIds.size} Terpilih
            </span>
          )}

          {isFullscreenPro && (
            <>
              <button
                type="button"
                onClick={() => setIsContentsOpen(v => !v)}
                className={`px-2 py-1 rounded-lg border text-[11px] font-bold flex items-center gap-1 cursor-pointer ${
                  isContentsOpen
                    ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                    : 'bg-slate-900 text-slate-400 border-white/10 hover:text-white'
                }`}
                title="Tampilkan / Sembunyikan Panel Contents (Kiri)"
              >
                <PanelLeft className="w-3.5 h-3.5" />
                <span className="hidden md:inline">Contents</span>
              </button>

              <button
                type="button"
                onClick={() => setIsRightDockOpen(v => !v)}
                className={`px-2 py-1 rounded-lg border text-[11px] font-bold flex items-center gap-1 cursor-pointer ${
                  isRightDockOpen
                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                    : 'bg-slate-900 text-slate-400 border-white/10 hover:text-white'
                }`}
                title="Tampilkan / Sembunyikan Panel Tool & Atribut (Kanan)"
              >
                <PanelRight className="w-3.5 h-3.5" />
                <span className="hidden md:inline">Panel Tool</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => setIsFullscreenPro(v => !v)}
            className={`px-2.5 py-1 rounded-lg border text-[11px] font-black flex items-center gap-1 cursor-pointer transition ${
              isFullscreenPro
                ? 'bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 border-rose-500/40'
                : 'bg-cyan-500 hover:bg-cyan-400 text-slate-950 border-cyan-300'
            }`}
            title={isFullscreenPro ? 'Keluar dari Mode Layar Penuh' : 'Buka Mode Layar Penuh (Full Screen)'}
          >
            {isFullscreenPro ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            <span>{isFullscreenPro ? 'Keluar Full Screen' : 'Full Screen'}</span>
          </button>
        </div>
      </div>

      {/* TOP RIBBON (TABS + COMMAND GROUPS ABOVE MAP) */}
      <div className={`bg-[#1b2029] border-b border-white/10 shrink-0 ${!isFullscreenPro ? 'rounded-b-2xl border-x shadow-xl' : ''}`}>
        {/* Ribbon Tab Switcher Strip */}
        <div className="px-3 pt-1 bg-[#141820] border-b border-white/10 flex flex-wrap items-center gap-1 text-[11px] font-black uppercase tracking-wider">
          {([
            { id: 'MAP', label: 'Peta', activeClass: 'text-cyan-300' },
            { id: 'SPLIT', label: 'Potong', activeClass: 'text-emerald-400' },
            { id: 'MERGE_ATTR', label: 'Atribut & Gabung', activeClass: 'text-sky-400' },
            { id: 'TOOLBOX_NOMOR', label: 'Toolbox Nomor', activeClass: 'text-amber-400' },
            { id: 'HISTORY', label: `Riwayat (${editHistory.filter(h => !h.reverted_at).length})`, activeClass: 'text-violet-400' }
          ] as const).map((rt) => (
            <button
              key={rt.id}
              type="button"
              onClick={() => {
                setRibbonTab(rt.id);
                if (rt.id !== 'MAP') {
                  setEditorTab(rt.id);
                  setIsRightDockOpen(true);
                  if (rt.id === 'HISTORY') loadHistory();
                }
              }}
              className={`px-3 py-1.5 rounded-t-lg border-t border-x transition cursor-pointer ${
                ribbonTab === rt.id
                  ? `bg-[#1b2029] ${rt.activeClass} border-white/15 -mb-px pb-[7px]`
                  : 'bg-transparent text-slate-400 hover:text-white border-transparent'
              }`}
            >
              {rt.label}
            </button>
          ))}

          {/* Quick Filters always reachable on right side of tab bar */}
          <div className="ml-auto flex items-center gap-1.5 pb-1 normal-case tracking-normal">
            <select
              value={desaFilter}
              onChange={(e) => {
                setDesaFilter(e.target.value);
                setSpanFilter('__ALL__');
              }}
              className="px-2 py-0.5 rounded bg-slate-900 border border-white/15 text-[11px] font-bold text-white"
            >
              <option value="__ALL__">Semua Desa ({desaOptions.length})</option>
              {emptyDesaCount > 0 && (
                <option value={EMPTY_DESA_TOKEN}>Desa Kosong ({emptyDesaCount})</option>
              )}
              {desaOptions.map(d => (
                <option key={d} value={d}>Desa {d}</option>
              ))}
            </select>

            <select
              value={spanFilter}
              onChange={(e) => setSpanFilter(e.target.value)}
              className="px-2 py-0.5 rounded bg-slate-900 border border-white/15 text-[11px] font-bold text-white max-w-[175px]"
            >
              <option value="__ALL__">Semua Span ({spanOptions.length})</option>
              {emptySpanCount > 0 && (
                <option value={EMPTY_SPAN_TOKEN}>Span Kosong ({emptySpanCount})</option>
              )}
              {spanOptions.map(s => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
        </div>

        {/* Ribbon Command Strip */}
        <div className="px-3 py-2 flex flex-wrap items-stretch gap-3 overflow-x-auto text-[11px]">
          {ribbonTab === 'MAP' && (
            <>
              {/* Group 1: Navigate */}
              <div className="flex flex-col justify-between pr-3 border-r border-white/10">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleZoomToFiltered}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-white/10 text-slate-100 font-bold flex items-center gap-1.5 cursor-pointer"
                    title="Zoom ke seluruh poligon sesuai filter"
                  >
                    <Crosshair className="w-3.5 h-3.5 text-amber-400" />
                    <span>Zoom Filter</span>
                  </button>
                  <button
                    type="button"
                    disabled={selectedPolygonsList.length === 0}
                    onClick={() => zoomMapToPolygonList(selectedPolygonsList)}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-white/10 text-emerald-300 font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                    title="Zoom ke poligon yang sedang dipilih"
                  >
                    <Crosshair className="w-3.5 h-3.5" />
                    <span>Zoom Selected</span>
                  </button>
                  <select
                    value={basemap}
                    onChange={(e) => setBasemap(e.target.value as BasemapId)}
                    className="px-2 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-xs font-bold text-slate-200"
                  >
                    <option value="GOOGLE_SAT">Basemap: Google Satelit</option>
                    <option value="ESRI_SAT">Basemap: ESRI Imagery</option>
                    <option value="OSM">Basemap: OpenStreetMap</option>
                    <option value="DARK">Basemap: Gelap (GIS)</option>
                  </select>
                </div>
                <span className="text-[9px] text-slate-500 font-bold uppercase tracking-wider mt-1">Navigate &amp; Basemap</span>
              </div>

              {/* Group 2: Selection */}
              <div className="flex flex-col justify-between pr-3 border-r border-white/10">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setToolMode('SELECT_POLYGON')}
                    className={`px-2.5 py-1.5 rounded-lg font-black flex items-center gap-1 border cursor-pointer ${
                      toolMode === 'SELECT_POLYGON'
                        ? 'bg-emerald-500 text-slate-950 border-emerald-300'
                        : 'bg-slate-900 text-slate-300 border-white/15 hover:text-white'
                    }`}
                  >
                    <MousePointerClick className="w-3.5 h-3.5" />
                    <span>Select</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setToolMode('SELECT_BY_POLYGON')}
                    className={`px-2.5 py-1.5 rounded-lg font-black flex items-center gap-1 border cursor-pointer ${
                      toolMode === 'SELECT_BY_POLYGON'
                        ? 'bg-purple-500 text-white border-purple-300'
                        : 'bg-slate-900 text-purple-300 border-purple-500/35 hover:text-white'
                    }`}
                  >
                    <Pentagon className="w-3.5 h-3.5" />
                    <span>Select by Polygon</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowQueryBuilder(v => !v)}
                    className={`px-2.5 py-1.5 rounded-lg font-bold flex items-center gap-1 border cursor-pointer ${
                      showQueryBuilder
                        ? 'bg-amber-500 text-slate-950 border-amber-300'
                        : 'bg-slate-900 text-amber-300 border-amber-500/35'
                    }`}
                  >
                    <Filter className="w-3.5 h-3.5" />
                    <span>Select by Attributes</span>
                  </button>
                  {selectedPolyIds.size > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPolyIds(new Set());
                        setActivePopupPolyId(null);
                        setQuickBatchOpen(false);
                        setSplitPreviewPieces([]);
                      }}
                      className="px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-white/10 font-bold cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <span className="text-[9px] text-slate-500 font-bold uppercase tracking-wider mt-1">Selection</span>
              </div>

              {/* Group 3: Layer Overlays */}
              <div className="flex flex-col justify-between">
                <div className="flex items-center gap-1.5">
                  {cogConfig?.fileId && (
                    <button
                      type="button"
                      onClick={() => setShowCog(v => !v)}
                      className={`px-2.5 py-1.5 rounded-lg font-bold border flex items-center gap-1 cursor-pointer ${
                        showCog ? 'bg-sky-500/20 text-sky-300 border-sky-500/40' : 'bg-slate-900 text-slate-400 border-white/10'
                      }`}
                    >
                      <ImageIcon className="w-3.5 h-3.5" />
                      <span>COG</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowLabels(v => !v)}
                    className={`px-2.5 py-1.5 rounded-lg font-bold border flex items-center gap-1 cursor-pointer ${
                      showLabels ? 'bg-amber-500/20 text-amber-300 border-amber-500/40' : 'bg-slate-900 text-slate-400 border-white/10'
                    }`}
                  >
                    {showLabels ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                    <span>Label</span>
                  </button>
                  {rawAnnotations.length > 0 && (
                    <div className="inline-flex items-center rounded-lg overflow-hidden border border-yellow-500/40">
                      <button
                        type="button"
                        onClick={() => setShowAnnotations(v => !v)}
                        className={`px-2.5 py-1.5 font-bold flex items-center gap-1 cursor-pointer ${
                          showAnnotations ? 'bg-yellow-500/20 text-yellow-300' : 'bg-slate-900 text-slate-400'
                        }`}
                      >
                        <Tag className="w-3.5 h-3.5" />
                        <span>Anotasi ({resolvedAnnotations.length})</span>
                      </button>
                      {showAnnotations && (
                        <button
                          type="button"
                          onClick={() => setAnnotationStyleMode(m => (m === 'DWG_TRUE' ? 'BADGE' : 'DWG_TRUE'))}
                          className="px-2 py-1.5 bg-slate-900 hover:bg-slate-800 border-l border-yellow-500/30 text-[10px] font-bold text-yellow-200 cursor-pointer"
                        >
                          {annotationStyleMode === 'DWG_TRUE' ? 'Skala DWG' : 'Badge'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <span className="text-[9px] text-slate-500 font-bold uppercase tracking-wider mt-1">Layers Display</span>
              </div>
            </>
          )}

          {ribbonTab === 'SPLIT' && (
            <>
              {/* Group 1: Selection & CAD Tools */}
              <div className="flex flex-col justify-between pr-3 border-r border-white/10">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setToolMode('SELECT_POLYGON')}
                    className={`px-2 py-1.5 rounded-lg font-black flex items-center gap-1 border cursor-pointer ${
                      toolMode === 'SELECT_POLYGON'
                        ? 'bg-emerald-500 text-slate-950 border-emerald-300'
                        : 'bg-slate-900 text-slate-300 border-white/15 hover:text-white'
                    }`}
                  >
                    <MousePointerClick className="w-3.5 h-3.5" />
                    <span>Select ({selectedPolyIds.size})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setToolMode('SELECT_BY_POLYGON')}
                    className={`px-2 py-1.5 rounded-lg font-black flex items-center gap-1 border cursor-pointer ${
                      toolMode === 'SELECT_BY_POLYGON'
                        ? 'bg-purple-500 text-white border-purple-300'
                        : 'bg-slate-900 text-purple-300 border-purple-500/35 hover:text-white'
                    }`}
                  >
                    <Pentagon className="w-3.5 h-3.5" />
                    <span>Lasso</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setToolMode('POPUP_EDIT')}
                    className={`px-2 py-1.5 rounded-lg font-black flex items-center gap-1 border cursor-pointer ${
                      toolMode === 'POPUP_EDIT'
                        ? 'bg-orange-500 text-slate-950 border-orange-300'
                        : 'bg-slate-900 text-orange-300 border-orange-500/35 hover:text-white'
                    }`}
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    <span>Attributes</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setToolMode('SELECT_LINE')}
                    className={`px-2 py-1.5 rounded-lg font-black flex items-center gap-1 border cursor-pointer ${
                      toolMode === 'SELECT_LINE'
                        ? 'bg-pink-500 text-white border-pink-300'
                        : 'bg-slate-900 text-slate-300 border-white/15 hover:text-white'
                    }`}
                  >
                    <Scissors className="w-3.5 h-3.5" />
                    <span>Garis CAD ({selectedLineUids.size}/{uploadedLines.length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => ribbonUploadInputRef.current?.click()}
                    className="px-2 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 font-black flex items-center gap-1 cursor-pointer"
                    title="Upload file .GeoJSON hasil export DWG (Garis + Anotasi)"
                  >
                    <UploadCloud className="w-3.5 h-3.5" />
                    <span>Upload DWG JSON</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowQueryBuilder(v => !v)}
                    className={`px-2 py-1.5 rounded-lg font-bold border flex items-center gap-1 cursor-pointer ${
                      showQueryBuilder ? 'bg-amber-500 text-slate-950 border-amber-300' : 'bg-slate-900 text-amber-300 border-amber-500/35'
                    }`}
                    title="Query Poligon (Select by Attributes)"
                  >
                    <Filter className="w-3.5 h-3.5" />
                    <span>Query</span>
                  </button>
                </div>
                <span className="text-[9px] text-slate-500 font-bold uppercase tracking-wider mt-1">Selection &amp; Features</span>
              </div>

              {/* Group 2: Create / Draw Split Line */}
              <div className="flex flex-col justify-between pr-3 border-r border-white/10">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setToolMode('DRAW_LINE')}
                    className={`px-2.5 py-1.5 rounded-lg font-black flex items-center gap-1 border cursor-pointer ${
                      toolMode === 'DRAW_LINE'
                        ? 'bg-rose-500 text-white border-rose-300 shadow'
                        : 'bg-slate-900 text-slate-200 border-white/15 hover:text-white'
                    }`}
                  >
                    <PenTool className="w-3.5 h-3.5" />
                    <span>Split Manual (Draw)</span>
                  </button>
                  {drawnLinePts.length >= 2 && (
                    <button
                      type="button"
                      onClick={() => {
                        setCompletedDrawnLines(prev => [...prev, drawnLinePts]);
                        setDrawnLinePts([]);
                      }}
                      className="px-2 py-1.5 rounded-lg bg-emerald-500 text-slate-950 font-black cursor-pointer"
                    >
                      Selesai Garis
                    </button>
                  )}
                  {(drawnLinePts.length > 0 || completedDrawnLines.length > 0) && (
                    <button
                      type="button"
                      onClick={() => {
                        setDrawnLinePts([]);
                        setCompletedDrawnLines([]);
                        setSplitPreviewPieces([]);
                      }}
                      className="px-2 py-1.5 rounded-lg bg-slate-800 text-rose-300 border border-rose-500/30 font-bold cursor-pointer"
                    >
                      Reset Garis
                    </button>
                  )}
                  {selectedPolygonsList.length >= 2 && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditorTab('MERGE_ATTR');
                        setIsRightDockOpen(true);
                      }}
                      className="px-2 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-sky-300 font-bold flex items-center gap-1 cursor-pointer"
                    >
                      <Combine className="w-3.5 h-3.5" />
                      <span>Merge ({selectedPolygonsList.length})</span>
                    </button>
                  )}
                </div>
                <span className="text-[9px] text-slate-500 font-bold uppercase tracking-wider mt-1">Create &amp; Modify</span>
              </div>

              {/* Group 3: Magnet Snapping */}
              <div className="flex flex-col justify-between pr-3 border-r border-white/10">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setSnapEnabled(v => !v)}
                    className={`px-2 py-1.5 rounded-lg font-black border inline-flex items-center gap-1 cursor-pointer ${
                      snapEnabled
                        ? 'bg-cyan-500 text-slate-950 border-cyan-300'
                        : 'bg-slate-900 text-slate-400 border-white/15'
                    }`}
                  >
                    <Magnet className="w-3.5 h-3.5" />
                    <span>{snapEnabled ? 'Snap ON' : 'Snap OFF'}</span>
                  </button>
                  {(['POINT', 'END', 'VERTEX', 'EDGE', 'INTERSECTION', 'MIDPOINT'] as ArcGisSnapKind[]).map((k) => {
                    const meta = SNAP_KIND_META[k];
                    const active = snapModes[k];
                    return (
                      <button
                        key={k}
                        type="button"
                        disabled={!snapEnabled}
                        onClick={() => setSnapModes(prev => ({ ...prev, [k]: !prev[k] }))}
                        className={`px-1.5 py-1.5 rounded-lg font-bold border inline-flex items-center gap-1 cursor-pointer transition disabled:opacity-40 ${
                          active && snapEnabled
                            ? 'bg-slate-800 border-white/30'
                            : 'bg-slate-950 text-slate-500 border-white/10'
                        }`}
                        style={active && snapEnabled ? { borderColor: meta.color, color: meta.color } : undefined}
                        title={`Snap: ${meta.label}`}
                      >
                        <span className="font-mono font-black">{meta.glyph}</span>
                        <span className="hidden 2xl:inline">{meta.label}</span>
                      </button>
                    );
                  })}
                  <div className="flex items-center gap-1 bg-slate-900 border border-white/10 rounded-lg px-1.5 py-1">
                    <input
                      type="range"
                      min={6}
                      max={30}
                      step={2}
                      value={snapTolerancePx}
                      onChange={(e) => setSnapTolerancePx(parseInt(e.target.value, 10) || 14)}
                      className="w-12 accent-cyan-400 cursor-pointer"
                      title="Toleransi Snapping (pixel)"
                    />
                    <span className="text-[10px] font-mono text-cyan-300 font-bold">{snapTolerancePx}px</span>
                  </div>
                </div>
                <span className="text-[9px] text-slate-500 font-bold uppercase tracking-wider mt-1">Snapping (Magnet)</span>
              </div>

              {/* Group 4: Execute Split */}
              <div className="flex flex-col justify-between">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setEditorTab('SPLIT');
                      setIsRightDockOpen(true);
                      handlePreviewSplit();
                    }}
                    disabled={isBusy || selectedPolyIds.size === 0 || activeCutterCount === 0}
                    className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    title="Preview hasil pemotongan PostGIS ST_Split"
                  >
                    <Scissors className="w-3.5 h-3.5" />
                    <span>Preview Split ({activeCutterCount})</span>
                  </button>
                  {splitPreviewPieces.length > 0 && (
                    <button
                      type="button"
                      onClick={handleCommitSplit}
                      disabled={isBusy}
                      className="px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-black flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>Simpan ({splitPreviewPieces.length})</span>
                    </button>
                  )}
                </div>
                <span className="text-[9px] text-slate-500 font-bold uppercase tracking-wider mt-1">Split PostGIS</span>
              </div>
            </>
          )}

          {ribbonTab === 'MERGE_ATTR' && (
            <>
              <div className="flex flex-col justify-between pr-3 border-r border-white/10">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setToolMode('SELECT_POLYGON')}
                    className={`px-2.5 py-1.5 rounded-lg font-black flex items-center gap-1 border cursor-pointer ${
                      toolMode === 'SELECT_POLYGON'
                        ? 'bg-emerald-500 text-slate-950 border-emerald-300'
                        : 'bg-slate-900 text-slate-300 border-white/15 hover:text-white'
                    }`}
                  >
                    <MousePointerClick className="w-3.5 h-3.5" />
                    <span>Select ({selectedPolyIds.size})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setToolMode('SELECT_BY_POLYGON')}
                    className={`px-2.5 py-1.5 rounded-lg font-black flex items-center gap-1 border cursor-pointer ${
                      toolMode === 'SELECT_BY_POLYGON'
                        ? 'bg-purple-500 text-white border-purple-300'
                        : 'bg-slate-900 text-purple-300 border-purple-500/35 hover:text-white'
                    }`}
                  >
                    <Pentagon className="w-3.5 h-3.5" />
                    <span>Lasso</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setToolMode('POPUP_EDIT')}
                    className={`px-2.5 py-1.5 rounded-lg font-black flex items-center gap-1 border cursor-pointer ${
                      toolMode === 'POPUP_EDIT'
                        ? 'bg-orange-500 text-slate-950 border-orange-300'
                        : 'bg-slate-900 text-orange-300 border-orange-500/35 hover:text-white'
                    }`}
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    <span>Attributes</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowQueryBuilder(v => !v)}
                    className={`px-2.5 py-1.5 rounded-lg font-bold border flex items-center gap-1 cursor-pointer ${
                      showQueryBuilder ? 'bg-amber-500 text-slate-950 border-amber-300' : 'bg-slate-900 text-amber-300 border-amber-500/35'
                    }`}
                  >
                    <Filter className="w-3.5 h-3.5" />
                    <span>Query</span>
                  </button>
                </div>
                <span className="text-[9px] text-slate-500 font-bold uppercase tracking-wider mt-1">Selection &amp; Batch Edit</span>
              </div>

              <div className="flex flex-col justify-between pr-3 border-r border-white/10">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setEditorTab('MERGE_ATTR');
                      setIsRightDockOpen(true);
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-yellow-500/20 hover:bg-yellow-500/30 border border-yellow-500/40 text-yellow-300 font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    <span>Anotasi CAD ({resolvedAnnotations.length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRunAnnotationSpatialJoin(true)}
                    disabled={isBusy || resolvedAnnotations.length === 0}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-white/15 text-yellow-200 font-bold cursor-pointer disabled:opacity-40"
                  >
                    Preview Spatial Join
                  </button>
                </div>
                <span className="text-[9px] text-slate-500 font-bold uppercase tracking-wider mt-1">Spatial Join Anotasi</span>
              </div>

              <div className="flex flex-col justify-between">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={selectedPolygonsList.length === 0}
                    onClick={() => zoomMapToPolygonList(selectedPolygonsList)}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-white/10 text-emerald-300 font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                  >
                    <Crosshair className="w-3.5 h-3.5" />
                    <span>Zoom Selected</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsRightDockOpen(true)}
                    className="px-2.5 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-sky-300 font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Combine className="w-3.5 h-3.5" />
                    <span>Gabung Bidang ({selectedPolygonsList.length} terpilih)</span>
                  </button>
                </div>
                <span className="text-[9px] text-slate-500 font-bold uppercase tracking-wider mt-1">Atribut &amp; Merge</span>
              </div>
            </>
          )}

          {ribbonTab === 'TOOLBOX_NOMOR' && (
            <>
              <div className="flex flex-col justify-between pr-3 border-r border-white/10">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setEditorTab('TOOLBOX_NOMOR');
                      setIsRightDockOpen(true);
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    <span>Panel Toolbox Koridor</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditorTab('TOOLBOX_NOMOR');
                      setIsRightDockOpen(true);
                      handleRunKoridorToolbox(true);
                    }}
                    disabled={isBusy || towerSourceInfo.points.length < 2}
                    className="px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-black cursor-pointer disabled:opacity-40"
                  >
                    Preview Penomoran
                  </button>
                </div>
                <span className="text-[9px] text-slate-500 font-bold uppercase tracking-wider mt-1">Geoprocessing Koridor</span>
              </div>

              <div className="flex flex-col justify-between">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowQueryBuilder(v => !v)}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-white/15 text-slate-200 font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Filter className="w-3.5 h-3.5 text-amber-400" />
                    <span>Select by Attributes</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleZoomToFiltered}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-white/10 text-slate-100 font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Crosshair className="w-3.5 h-3.5 text-amber-400" />
                    <span>Zoom Filter</span>
                  </button>
                </div>
                <span className="text-[9px] text-slate-500 font-bold uppercase tracking-wider mt-1">Seleksi &amp; Tampilan</span>
              </div>
            </>
          )}

          {ribbonTab === 'HISTORY' && (
            <>
              <div className="flex flex-col justify-between pr-3 border-r border-white/10">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setEditorTab('HISTORY');
                      setIsRightDockOpen(true);
                      loadHistory();
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-violet-500/20 hover:bg-violet-500/30 border border-violet-500/40 text-violet-300 font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Muat Ulang Riwayat ({editHistory.filter(h => !h.reverted_at).length})</span>
                  </button>
                  {activeUndoHistory && (
                    <button
                      type="button"
                      onClick={() => handleUndoHistory(activeUndoHistory)}
                      disabled={isBusy}
                      className="px-2.5 py-1.5 rounded-lg bg-violet-500 hover:bg-violet-400 text-slate-950 font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                    >
                      <Undo2 className="w-3.5 h-3.5" />
                      <span>Undo Terakhir (#{activeUndoHistory.history_id})</span>
                    </button>
                  )}
                </div>
                <span className="text-[9px] text-slate-500 font-bold uppercase tracking-wider mt-1">History &amp; Rollback</span>
              </div>

              <div className="flex flex-col justify-between">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setIsContentsOpen(v => !v)}
                    className={`px-2.5 py-1.5 rounded-lg border font-bold flex items-center gap-1.5 cursor-pointer ${
                      isContentsOpen ? 'bg-sky-500/20 text-sky-300 border-sky-500/40' : 'bg-slate-900 text-slate-400 border-white/10'
                    }`}
                  >
                    <PanelLeft className="w-3.5 h-3.5" />
                    <span>Panel Contents (Kiri)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsRightDockOpen(v => !v)}
                    className={`px-2.5 py-1.5 rounded-lg border font-bold flex items-center gap-1.5 cursor-pointer ${
                      isRightDockOpen ? 'bg-amber-500/20 text-amber-300 border-amber-500/40' : 'bg-slate-900 text-slate-400 border-white/10'
                    }`}
                  >
                    <PanelRight className="w-3.5 h-3.5" />
                    <span>Panel Inspector (Kanan)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsFullscreenPro(v => !v)}
                    className="px-2.5 py-1.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-300 font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    {isFullscreenPro ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                    <span>{isFullscreenPro ? 'Mode Embedded' : 'Full Screen'}</span>
                  </button>
                </div>
                <span className="text-[9px] text-slate-500 font-bold uppercase tracking-wider mt-1">Workspace Panes</span>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Collapsible Query Builder Overlay (Select By Attributes) */}
      {showQueryBuilder && (
        <div className={`p-4 bg-slate-900/95 border border-amber-500/35 space-y-3 shadow-2xl ${isFullscreenPro ? 'mx-3 mt-2 rounded-2xl max-h-[55vh] overflow-y-auto shrink-0' : 'rounded-2xl'}`}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5">
            <div className="flex items-center gap-2">
              <Filter className="w-4 h-4 text-amber-400" />
              <h3 className="text-xs font-black text-white uppercase tracking-wider">
                Query Poligon
              </h3>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <span className="px-2.5 py-1 rounded-lg bg-amber-500/20 text-amber-300 font-black font-mono">
                {queryMatchedPolygons.length} Poligon Cocok
              </span>
              <button
                type="button"
                onClick={() => {
                  setQueryDesas(new Set());
                  setQuerySpans(new Set());
                  setQueryNamaAwalCond('ALL');
                  setQueryNamaAwalText('');
                  setQueryNobidCond('ALL');
                  setQueryTypeCond('ALL');
                  setQueryDrivenCond('ALL');
                  setQuerySearchText('');
                }}
                className="text-slate-400 hover:text-white underline text-[11px] cursor-pointer"
              >
                Reset Query
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-xs">
            {/* Column 1: Multi-Select Desa (termasuk Desa Kosong) */}
            <div className="p-3 rounded-xl bg-slate-950 border border-white/10 space-y-2">
              <div className="text-[10.5px] font-extrabold text-slate-300 uppercase">
                Desa
              </div>
              <div className="flex flex-wrap gap-1.5 max-h-[115px] overflow-y-auto">
                <button
                  type="button"
                  onClick={() => {
                    setQueryDesas(prev => {
                      const next = new Set(prev);
                      if (next.has(EMPTY_DESA_TOKEN)) next.delete(EMPTY_DESA_TOKEN);
                      else next.add(EMPTY_DESA_TOKEN);
                      return next;
                    });
                  }}
                  className={`px-2 py-1 rounded-lg text-[10.5px] font-bold border cursor-pointer ${
                    queryDesas.has(EMPTY_DESA_TOKEN)
                      ? 'bg-rose-500 text-white border-rose-300'
                      : 'bg-slate-900 text-rose-300 border-rose-500/30'
                  }`}
                >
                  [Desa Kosong / NULL ({emptyDesaCount})]
                </button>
                {desaOptions.map(d => {
                  const active = queryDesas.has(d);
                  return (
                    <button
                      key={d}
                      type="button"
                      onClick={() => {
                        setQueryDesas(prev => {
                          const next = new Set(prev);
                          if (next.has(d)) next.delete(d);
                          else next.add(d);
                          return next;
                        });
                      }}
                      className={`px-2 py-1 rounded-lg text-[10.5px] font-semibold border cursor-pointer ${
                        active
                          ? 'bg-sky-500 text-slate-950 border-sky-300 font-black'
                          : 'bg-slate-900 text-slate-300 border-white/10 hover:border-sky-400/50'
                      }`}
                    >
                      {d}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Column 2: Multi-Select Span (termasuk Span Kosong) */}
            <div className="p-3 rounded-xl bg-slate-950 border border-white/10 space-y-2">
              <div className="text-[10.5px] font-extrabold text-slate-300 uppercase">
                Span
              </div>
              <div className="flex flex-wrap gap-1.5 max-h-[115px] overflow-y-auto">
                <button
                  type="button"
                  onClick={() => {
                    setQuerySpans(prev => {
                      const next = new Set(prev);
                      if (next.has(EMPTY_SPAN_TOKEN)) next.delete(EMPTY_SPAN_TOKEN);
                      else next.add(EMPTY_SPAN_TOKEN);
                      return next;
                    });
                  }}
                  className={`px-2 py-1 rounded-lg text-[10.5px] font-bold border cursor-pointer ${
                    querySpans.has(EMPTY_SPAN_TOKEN)
                      ? 'bg-rose-500 text-white border-rose-300'
                      : 'bg-slate-900 text-rose-300 border-rose-500/30'
                  }`}
                >
                  [Span Kosong ({emptySpanCount})]
                </button>
                {allSpanOptions.map(sp => {
                  const active = querySpans.has(sp);
                  return (
                    <button
                      key={sp}
                      type="button"
                      onClick={() => {
                        setQuerySpans(prev => {
                          const next = new Set(prev);
                          if (next.has(sp)) next.delete(sp);
                          else next.add(sp);
                          return next;
                        });
                      }}
                      className={`px-2 py-1 rounded-lg text-[10.5px] font-semibold border cursor-pointer ${
                        active
                          ? 'bg-emerald-500 text-slate-950 border-emerald-300 font-black'
                          : 'bg-slate-900 text-slate-300 border-white/10 hover:border-emerald-400/50'
                      }`}
                    >
                      {sp}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Column 3: Attribute Rules (namaawal kosong, bangunan, driven kosong, cari teks) */}
            <div className="p-3 rounded-xl bg-slate-950 border border-white/10 space-y-2">
              <div className="text-[10.5px] font-extrabold text-slate-300 uppercase">
                Filter Atribut
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                <select
                  value={queryNamaAwalCond}
                  onChange={(e) => setQueryNamaAwalCond(e.target.value as any)}
                  className="px-2 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-white"
                >
                  <option value="ALL">Nama Awal: Semua</option>
                  <option value="EMPTY">Nama Awal Kosong (NULL)</option>
                  <option value="FILLED">Nama Awal Sudah Terisi</option>
                  <option value="CONTAINS">Nama Awal Mengandung...</option>
                </select>

                <select
                  value={queryTypeCond}
                  onChange={(e) => setQueryTypeCond(e.target.value as any)}
                  className="px-2 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-white"
                >
                  <option value="ALL">Tipe: Semua</option>
                  <option value="LAND">Hanya Bidang Tanah</option>
                  <option value="BUILDING">Hanya BANGUNAN</option>
                </select>

                <select
                  value={queryNobidCond}
                  onChange={(e) => setQueryNobidCond(e.target.value as any)}
                  className="px-2 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-white"
                >
                  <option value="ALL">No. Bidang: Semua</option>
                  <option value="EMPTY">No. Bidang Kosong</option>
                  <option value="ALPHA">Berakhiran Huruf (9A)</option>
                </select>

                <select
                  value={queryDrivenCond}
                  onChange={(e) => setQueryDrivenCond(e.target.value as any)}
                  className="px-2 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-white"
                >
                  <option value="ALL">DRIVEN: Semua</option>
                  <option value="EMPTY">DRIVEN Kosong</option>
                </select>
              </div>

              {queryNamaAwalCond === 'CONTAINS' && (
                <input
                  type="text"
                  value={queryNamaAwalText}
                  onChange={(e) => setQueryNamaAwalText(e.target.value)}
                  placeholder="Ketik kata pada Nama Awal..."
                  className="w-full px-2.5 py-1 rounded-lg bg-slate-900 border border-amber-500/40 text-xs text-white"
                />
              )}

              <input
                type="text"
                value={querySearchText}
                onChange={(e) => setQuerySearchText(e.target.value)}
                placeholder="Cari bebas: ID, Nama, No, DRIVEN..."
                className="w-full px-2.5 py-1 rounded-lg bg-slate-900 border border-white/15 text-xs text-white"
              />
            </div>
          </div>

          {/* Query Actions */}
          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const ids = new Set(queryMatchedPolygons.map(p => p.id));
                  setSelectedPolyIds(ids);
                  setToolMode('SELECT_POLYGON');
                  zoomMapToPolygonList(queryMatchedPolygons);
                  setFeedback({
                    type: 'success',
                    text: `${ids.size} poligon hasil Query terpilih di peta!`
                  });
                }}
                disabled={queryMatchedPolygons.length === 0}
                className="px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              >
                <CheckSquare className="w-3.5 h-3.5" />
                <span>Pilih {queryMatchedPolygons.length} Poligon &amp; Zoom</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setSelectedPolyIds(prev => {
                    const next = new Set(prev);
                    queryMatchedPolygons.forEach(p => next.add(p.id));
                    return next;
                  });
                  setFeedback({
                    type: 'info',
                    text: `${queryMatchedPolygons.length} poligon hasil Query ditambahkan ke seleksi.`
                  });
                }}
                disabled={queryMatchedPolygons.length === 0}
                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-emerald-500/35 text-xs font-bold cursor-pointer disabled:opacity-40"
              >
                + Tambah ke Seleksi
              </button>
            </div>
          </div>
        </div>
      )}

      {feedback && isFullscreenPro && !isRightDockOpen && (
        <div
          className={`p-3 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
              : feedback.type === 'error'
                ? 'bg-rose-500/15 border-rose-500/30 text-rose-300'
                : 'bg-sky-500/15 border-sky-500/30 text-sky-300'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : feedback.type === 'error' ? (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          ) : (
            <Info className="w-4 h-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {copiedAnnotation && (
        <div className="px-3 py-2 rounded-xl bg-yellow-500/15 border border-yellow-500/35 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <Tag className="w-3.5 h-3.5 text-yellow-300 shrink-0" />
            <span className="text-yellow-200 font-semibold shrink-0">
              {copyJustTriggered ? 'Tersalin ke Clipboard:' : 'Nama Anotasi:'}
            </span>
            <code
              onClick={() => handleCopyAnnotationText(copiedAnnotation.text, copiedAnnotation.cadLayer)}
              className="px-2 py-0.5 rounded bg-slate-950 border border-yellow-500/40 text-yellow-300 font-black select-all cursor-pointer truncate max-w-[320px]"
              title="Klik untuk copy ke clipboard"
            >
              {copiedAnnotation.text}
            </code>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleCopyAnnotationText(copiedAnnotation.text, copiedAnnotation.cadLayer)}
              className="px-2.5 py-1 rounded-lg bg-yellow-400 hover:bg-yellow-300 text-slate-950 text-[11px] font-black inline-flex items-center gap-1 cursor-pointer"
            >
              {copyJustTriggered ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copyJustTriggered ? 'Tersalin!' : 'Copy Nama'}</span>
            </button>
            {selectedPolygonsList.length === 1 && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setAttrForm(f => ({ ...f, namaawal: copiedAnnotation.text }));
                    if (activePopupPolyId === null) setEditorTab('MERGE_ATTR');
                  }}
                  className="px-2 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                  title={`Isi namaawal PG #${selectedPolygonsList[0].id}`}
                >
                  <ClipboardPaste className="w-3 h-3" />
                  <span>Tempel → Nama Awal</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAttrForm(f => ({ ...f, namafinal: copiedAnnotation.text }));
                    if (activePopupPolyId === null) setEditorTab('MERGE_ATTR');
                  }}
                  className="px-2 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-sky-300 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                  title={`Isi namafinal PG #${selectedPolygonsList[0].id}`}
                >
                  <ClipboardPaste className="w-3 h-3" />
                  <span>Tempel → Nama Final</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setCopiedAnnotation(null)}
              className="p-1 rounded hover:bg-white/10 text-slate-400 cursor-pointer"
              title="Tutup info anotasi"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main 3-Pane Split-Screen Workbench */}
      <div className={isFullscreenPro ? 'flex-1 flex flex-col md:flex-row relative min-h-0 overflow-hidden' : 'grid grid-cols-1 xl:grid-cols-12 gap-4'}>
        {/* LEFT DOCK: Contents Pane (Layers & Selection List) */}
        {isFullscreenPro && isContentsOpen && (
          <aside className="absolute md:static inset-y-0 left-0 z-[520] w-[250px] max-w-[82vw] md:w-[245px] shrink-0 bg-[#1a1f28] border-r border-white/10 flex flex-col overflow-hidden shadow-2xl md:shadow-none">
            <div className="px-3 py-2 bg-[#141820] border-b border-white/10 flex items-center justify-between">
              <span className="text-[11px] font-black uppercase tracking-wider text-slate-200 flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-cyan-400" />
                Contents
              </span>
              <button
                type="button"
                onClick={() => setIsContentsOpen(false)}
                className="p-0.5 rounded hover:bg-white/10 text-slate-400 cursor-pointer"
                title="Tutup Contents"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-2.5 space-y-3 text-[11px]">
              <div className="space-y-1">
                <div className="text-[9.5px] font-black uppercase tracking-wider text-slate-400 px-1">Drawing Order</div>
                <label className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg hover:bg-white/5 cursor-pointer">
                  <span className="flex items-center gap-2 text-slate-200 font-semibold">
                    <input type="checkbox" checked={showPolysOnMap} onChange={(e) => setShowPolysOnMap(e.target.checked)} className="accent-sky-400" />
                    <span className="w-2.5 h-2.5 rounded-xs bg-sky-400/70 border border-sky-300 inline-block" />
                    <span>Bidang Tanah</span>
                  </span>
                  <span className="text-[10px] font-mono text-slate-400">{filteredPolygons.filter(p => !p.isBuilding).length}</span>
                </label>

                <label className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg hover:bg-white/5 cursor-pointer">
                  <span className="flex items-center gap-2 text-slate-200 font-semibold">
                    <input type="checkbox" checked={showBuildingsOnMap} onChange={(e) => setShowBuildingsOnMap(e.target.checked)} className="accent-amber-400" />
                    <span className="w-2.5 h-2.5 rounded-xs bg-amber-400/70 border border-amber-300 inline-block" />
                    <span>Bangunan</span>
                  </span>
                  <span className="text-[10px] font-mono text-slate-400">{filteredPolygons.filter(p => p.isBuilding).length}</span>
                </label>

                <label className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg hover:bg-white/5 cursor-pointer">
                  <span className="flex items-center gap-2 text-slate-200 font-semibold">
                    <input type="checkbox" checked={showLabels} onChange={(e) => setShowLabels(e.target.checked)} className="accent-amber-400" />
                    <Tag className="w-3 h-3 text-amber-300" />
                    <span>Label Nomor Bidang</span>
                  </span>
                </label>

                <label className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg hover:bg-white/5 cursor-pointer">
                  <span className="flex items-center gap-2 text-slate-200 font-semibold">
                    <input type="checkbox" checked={showTowersOnMap} onChange={(e) => setShowTowersOnMap(e.target.checked)} className="accent-red-400" />
                    <span className="w-2.5 h-2.5 rounded-full bg-yellow-300 border border-red-500 inline-block" />
                    <span>Titik As Tower</span>
                  </span>
                  <span className="text-[10px] font-mono text-slate-400">{towerSourceInfo.points.length}</span>
                </label>

                <label className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg hover:bg-white/5 cursor-pointer">
                  <span className="flex items-center gap-2 text-slate-200 font-semibold">
                    <input type="checkbox" checked={showCuttersOnMap} onChange={(e) => setShowCuttersOnMap(e.target.checked)} className="accent-pink-400" />
                    <span className="w-3 h-0.5 bg-pink-500 inline-block" />
                    <span>Garis CAD / Potong</span>
                  </span>
                  <span className="text-[10px] font-mono text-slate-400">{uploadedLines.length}</span>
                </label>

                <div className="px-2 py-1.5 rounded-lg hover:bg-white/5 space-y-1">
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="flex items-center gap-2 text-slate-200 font-semibold">
                      <input type="checkbox" checked={showAnnotations} onChange={(e) => setShowAnnotations(e.target.checked)} className="accent-yellow-400" />
                      <MessageSquare className="w-3 h-3 text-yellow-300" />
                      <span>Anotasi DWG</span>
                    </span>
                    <span className="text-[10px] font-mono text-slate-400">{resolvedAnnotations.length}</span>
                  </label>
                  {rawAnnotations.length > 0 && showAnnotations && (
                    <button
                      type="button"
                      onClick={() => setAnnotationStyleMode(m => (m === 'DWG_TRUE' ? 'BADGE' : 'DWG_TRUE'))}
                      className="w-full py-1 px-2 rounded bg-yellow-500/15 border border-yellow-500/30 text-[10px] font-bold text-yellow-200 cursor-pointer"
                    >
                      Gaya: {annotationStyleMode === 'DWG_TRUE' ? 'Sesuai DWG (Skala & Rotasi)' : 'Badge Label'}
                    </button>
                  )}
                </div>

                {cogConfig?.fileId && (
                  <label className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg hover:bg-white/5 cursor-pointer">
                    <span className="flex items-center gap-2 text-slate-200 font-semibold">
                      <input type="checkbox" checked={showCog} onChange={(e) => setShowCog(e.target.checked)} className="accent-sky-400" />
                      <ImageIcon className="w-3 h-3 text-sky-400" />
                      <span>Foto Udara COG</span>
                    </span>
                  </label>
                )}

                <div className="pt-1.5">
                  <select
                    value={basemap}
                    onChange={(e) => setBasemap(e.target.value as BasemapId)}
                    className="w-full px-2 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-[11px] font-bold text-slate-200"
                  >
                    <option value="GOOGLE_SAT">Basemap: Google Satelit</option>
                    <option value="ESRI_SAT">Basemap: ESRI Imagery</option>
                    <option value="OSM">Basemap: OpenStreetMap</option>
                    <option value="DARK">Basemap: Gelap (GIS)</option>
                  </select>
                </div>
              </div>

              {/* Selected Polygons Quick Inspector List */}
              <div className="pt-2 border-t border-white/10 space-y-1.5">
                <div className="flex items-center justify-between px-1">
                  <span className="text-[9.5px] font-black uppercase tracking-wider text-emerald-300">
                    Selected ({selectedPolygonsList.length})
                  </span>
                  {selectedPolygonsList.length > 0 && (
                    <button
                      type="button"
                      onClick={() => zoomMapToPolygonList(selectedPolygonsList)}
                      className="text-[10px] text-cyan-300 hover:underline cursor-pointer font-bold"
                    >
                      Zoom
                    </button>
                  )}
                </div>
                {selectedPolygonsList.length === 0 ? (
                  <p className="text-[10px] text-slate-500 px-1 italic">Belum ada poligon dipilih.</p>
                ) : (
                  <div className="space-y-1 max-h-[210px] overflow-y-auto pr-0.5">
                    {selectedPolygonsList.slice(0, 60).map((sp) => (
                      <button
                        key={sp.id}
                        type="button"
                        onClick={() => {
                          zoomMapToPolygonList([sp]);
                          setActivePopupPolyId(sp.id);
                        }}
                        className="w-full text-left px-2 py-1 rounded bg-slate-900/90 hover:bg-slate-800 border border-emerald-500/25 flex items-center justify-between gap-1.5 cursor-pointer"
                      >
                        <span className="truncate font-bold text-slate-200">
                          #{sp.id} No.{sp.nobiddis || '-'} {sp.namaawal ? `· ${sp.namaawal}` : ''}
                        </span>
                        <span className="text-[9.5px] font-mono text-emerald-400 shrink-0">{sp.areaRaw}m²</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </aside>
        )}

        {/* CENTER: Interactive Map Canvas */}
        <div className={isFullscreenPro ? 'flex-1 relative min-w-0 flex flex-col bg-slate-950 overflow-hidden' : 'xl:col-span-7 flex flex-col rounded-2xl bg-slate-900 border border-white/10 overflow-hidden shadow-xl'}>
          {!isFullscreenPro && (
            <div className="px-3 py-1.5 bg-slate-950/90 border-b border-white/10 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <button
                type="button"
                onClick={handleZoomToFiltered}
                className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-white/10 font-bold flex items-center gap-1 cursor-pointer"
              >
                <Crosshair className="w-3 h-3 text-amber-400" />
                <span>Zoom Filter</span>
              </button>
              <span className="text-slate-500 text-[10.5px]">
                {filteredPolygons.length} poligon
              </span>
            </div>
          )}

          {/* Map Viewport */}
          <div className={isFullscreenPro ? 'relative flex-1 w-full min-h-0 bg-slate-950' : 'relative h-[540px] sm:h-[640px] w-full bg-slate-950'}>
            <div ref={mapContainerRef} className="w-full h-full z-10" />

            {/* Floating Popup 1: Edit Clicked Preview Split Piece right on Map */}
            {activePreviewPopupUid && (() => {
              const pIdx = splitPreviewPieces.findIndex(p => p.uid === activePreviewPopupUid);
              const piece = pIdx >= 0 ? splitPreviewPieces[pIdx] : null;
              if (!piece) return null;
              const matchedAnnTexts = findMatchingAnnotationTextsForGeom(piece.geometry_4326, resolvedAnnotations);
              const updateThisPiece = (patch: Partial<EditableSplitPiece>) => {
                setSplitPreviewPieces(prev =>
                  prev.map(item => {
                    if (item.uid !== piece.uid) return item;
                    const next = { ...item, ...patch };
                    if (
                      (patch.nobiddis !== undefined || patch.desa !== undefined || patch.span !== undefined) &&
                      patch.driven === undefined
                    ) {
                      next.driven = buildDrivenString(next.desa, next.span, next.nobiddis);
                      if (patch.nobiddis !== undefined && /^\d+(\.\d+)?$/.test(patch.nobiddis.trim())) {
                        next.nobiddc = patch.nobiddis.trim();
                      }
                    }
                    return next;
                  })
                );
              };

              return (
                <div className="absolute top-3 right-3 z-[460] w-[330px] max-w-[92%] max-h-[90%] overflow-y-auto rounded-2xl bg-slate-950/95 backdrop-blur-md border-2 border-emerald-400/70 shadow-2xl p-3.5 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-2">
                    <div>
                      <div className="font-black text-emerald-300">
                        Pecahan #{pIdx + 1} / {splitPreviewPieces.length}
                      </div>
                      <div className="text-[10.5px] text-slate-400 font-mono">
                        Induk #{piece.source_id} &bull; <strong className="text-white">{piece.area_m2.toFixed(2)} m²</strong>
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={pIdx <= 0}
                        onClick={() => setActivePreviewPopupUid(splitPreviewPieces[pIdx - 1].uid)}
                        className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 disabled:opacity-30 cursor-pointer"
                        title="Pecahan Sebelumnya"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={pIdx >= splitPreviewPieces.length - 1}
                        onClick={() => setActivePreviewPopupUid(splitPreviewPieces[pIdx + 1].uid)}
                        className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 disabled:opacity-30 cursor-pointer"
                        title="Pecahan Berikutnya"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setActivePreviewPopupUid(null)}
                        className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {matchedAnnTexts.length > 0 && (
                    <div className="p-2 rounded-lg bg-yellow-500/15 border border-yellow-500/35 space-y-1">
                      <div className="text-[10px] font-bold text-yellow-300">Anotasi CAD di dalam pecahan ini:</div>
                      <div className="flex flex-wrap gap-1">
                        {matchedAnnTexts.map((txt, ti) => (
                          <div key={ti} className="inline-flex items-center rounded overflow-hidden border border-yellow-400/60">
                            <button
                              type="button"
                              onClick={() => updateThisPiece({ namaawal: txt })}
                              className="px-2 py-0.5 bg-yellow-400 hover:bg-yellow-300 text-slate-950 text-[10.5px] font-black cursor-pointer"
                            >
                              Isi Nama Awal: "{txt}"
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCopyAnnotationText(txt)}
                              className="px-1.5 py-0.5 bg-slate-900 hover:bg-slate-800 text-yellow-300 text-[10.5px] cursor-pointer"
                              title={`Copy "${txt}" ke clipboard`}
                            >
                              <Copy className="w-3 h-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[10px] text-slate-400 block mb-0.5">Desa</label>
                      <input
                        type="text"
                        value={piece.desa}
                        onChange={(e) => updateThisPiece({ desa: e.target.value.toUpperCase() })}
                        className="w-full px-2 py-1 rounded-lg bg-slate-900 border border-white/15 text-white"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-slate-400 block mb-0.5">Nama_Span</label>
                      <input
                        type="text"
                        value={piece.span}
                        onChange={(e) => updateThisPiece({ span: e.target.value.toUpperCase() })}
                        className="w-full px-2 py-1 rounded-lg bg-slate-900 border border-white/15 text-white"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-slate-400 block mb-0.5">No. Bidang (nobiddis)</label>
                      <input
                        type="text"
                        value={piece.nobiddis}
                        onChange={(e) => updateThisPiece({ nobiddis: e.target.value })}
                        className="w-full px-2 py-1 rounded-lg bg-slate-900 border border-white/15 text-white font-mono"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-slate-400 block mb-0.5">NOBIDDC</label>
                      <input
                        type="text"
                        value={piece.nobiddc}
                        onChange={(e) => updateThisPiece({ nobiddc: e.target.value })}
                        className="w-full px-2 py-1 rounded-lg bg-slate-900 border border-white/15 text-white font-mono"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="text-[10px] text-slate-400 block mb-0.5">DRIVEN</label>
                    <input
                      type="text"
                      value={piece.driven}
                      onChange={(e) => updateThisPiece({ driven: e.target.value })}
                      className="w-full px-2 py-1 rounded-lg bg-slate-900 border border-white/15 text-amber-300 font-mono"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-0.5">
                      <label className="text-[10px] text-slate-400">Symbology</label>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          onClick={() => updateThisPiece({ symbology: '1' })}
                          className="px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 text-[9.5px] font-bold cursor-pointer"
                        >
                          Tanah (1)
                        </button>
                        <button
                          type="button"
                          onClick={() => updateThisPiece({ symbology: 'BANGUNAN LANTAI 1' })}
                          className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[9.5px] font-bold cursor-pointer"
                        >
                          BANGUNAN
                        </button>
                      </div>
                    </div>
                    <input
                      type="text"
                      value={piece.symbology}
                      onChange={(e) => updateThisPiece({ symbology: e.target.value })}
                      className="w-full px-2 py-1 rounded-lg bg-slate-900 border border-white/15 text-white"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between gap-1 mb-0.5">
                      <label className="text-[10px] text-slate-400">Nama Awal (namaawal)</label>
                      {copiedAnnotation && (
                        <button
                          type="button"
                          onClick={() => updateThisPiece({ namaawal: copiedAnnotation.text })}
                          className="text-[9.5px] text-yellow-300 hover:text-yellow-200 font-bold inline-flex items-center gap-0.5 cursor-pointer"
                          title={`Tempel "${copiedAnnotation.text}"`}
                        >
                          <ClipboardPaste className="w-2.5 h-2.5" />
                          <span>Tempel: {copiedAnnotation.text.slice(0, 16)}</span>
                        </button>
                      )}
                    </div>
                    <input
                      type="text"
                      value={piece.namaawal}
                      onChange={(e) => updateThisPiece({ namaawal: e.target.value })}
                      placeholder="Ketik nama pemilik awal..."
                      className="w-full px-2 py-1 rounded-lg bg-slate-900 border border-white/15 text-white"
                    />
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    {pIdx < splitPreviewPieces.length - 1 ? (
                      <button
                        type="button"
                        onClick={() => setActivePreviewPopupUid(splitPreviewPieces[pIdx + 1].uid)}
                        className="flex-1 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black cursor-pointer"
                      >
                        Lanjut Pecahan #{pIdx + 2} →
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={handleCommitSplit}
                        disabled={isBusy}
                        className="flex-1 py-1.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-black cursor-pointer"
                      >
                        Simpan Pecahan
                      </button>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* Floating Popup 2: Edit Clicked Saved Polygon directly on Map */}
            {!activePreviewPopupUid && activePopupPolyId !== null && (() => {
              const poly = postgisFeatures.find(p => p.id === activePopupPolyId);
              if (!poly) return null;
              const matchedAnnTexts = findMatchingAnnotationTextsForGeom(poly.feature?.geometry, resolvedAnnotations);

              return (
                <div className="absolute top-3 right-3 z-[460] w-[330px] max-w-[92%] max-h-[90%] overflow-y-auto rounded-2xl bg-slate-950/95 backdrop-blur-md border-2 border-orange-400/70 shadow-2xl p-3.5 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-2">
                    <div>
                      <div className="font-black text-orange-300">
                        Poligon PG #{poly.id}
                      </div>
                      <div className="text-[10.5px] text-slate-400 font-mono">
                        No. {poly.nobiddis || '-'} &bull; <strong className="text-white">{poly.areaRaw || '-'} m²</strong>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActivePopupPolyId(null)}
                      className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {matchedAnnTexts.length > 0 && (
                    <div className="p-2 rounded-lg bg-yellow-500/15 border border-yellow-500/35 space-y-1">
                      <div className="text-[10px] font-bold text-yellow-300">Anotasi CAD di dalam bidang ini:</div>
                      <div className="flex flex-wrap gap-1">
                        {matchedAnnTexts.map((txt, ti) => (
                          <div key={ti} className="inline-flex items-center rounded overflow-hidden border border-yellow-400/60">
                            <button
                              type="button"
                              onClick={() => setAttrForm(f => ({ ...f, namaawal: txt }))}
                              className="px-2 py-0.5 bg-yellow-400 hover:bg-yellow-300 text-slate-950 text-[10.5px] font-black cursor-pointer"
                            >
                              Isi Nama Awal: "{txt}"
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCopyAnnotationText(txt)}
                              className="px-1.5 py-0.5 bg-slate-900 hover:bg-slate-800 text-yellow-300 text-[10.5px] cursor-pointer"
                              title={`Copy "${txt}" ke clipboard`}
                            >
                              <Copy className="w-3 h-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[10px] text-slate-400 block mb-0.5">Desa</label>
                      <input
                        type="text"
                        value={attrForm.desa}
                        onChange={(e) => setAttrForm(f => ({ ...f, desa: e.target.value.toUpperCase() }))}
                        className="w-full px-2 py-1 rounded-lg bg-slate-900 border border-white/15 text-white"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-slate-400 block mb-0.5">Nama_Span</label>
                      <input
                        type="text"
                        value={attrForm.Nama_Span}
                        onChange={(e) => setAttrForm(f => ({ ...f, Nama_Span: e.target.value.toUpperCase() }))}
                        className="w-full px-2 py-1 rounded-lg bg-slate-900 border border-white/15 text-white"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-slate-400 block mb-0.5">No. Bidang (nobiddis)</label>
                      <input
                        type="text"
                        value={attrForm.nobiddis}
                        onChange={(e) => setAttrForm(f => ({ ...f, nobiddis: e.target.value }))}
                        className="w-full px-2 py-1 rounded-lg bg-slate-900 border border-white/15 text-white font-mono"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-slate-400 block mb-0.5">NOBIDDC</label>
                      <input
                        type="text"
                        value={attrForm.NOBIDDC}
                        onChange={(e) => setAttrForm(f => ({ ...f, NOBIDDC: e.target.value }))}
                        className="w-full px-2 py-1 rounded-lg bg-slate-900 border border-white/15 text-white font-mono"
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-0.5">
                      <label className="text-[10px] text-slate-400">DRIVEN</label>
                      <button
                        type="button"
                        onClick={() =>
                          setAttrForm(f => ({
                            ...f,
                            DRIVEN: buildDrivenString(f.desa, f.Nama_Span, f.nobiddis),
                            NOBIDDC: /^\d+(\.\d+)?$/.test(f.nobiddis.trim()) ? f.nobiddis.trim() : f.NOBIDDC
                          }))
                        }
                        className="text-[10px] text-amber-300 underline font-bold cursor-pointer"
                      >
                        Auto DRIVEN
                      </button>
                    </div>
                    <input
                      type="text"
                      value={attrForm.DRIVEN}
                      onChange={(e) => setAttrForm(f => ({ ...f, DRIVEN: e.target.value }))}
                      className="w-full px-2 py-1 rounded-lg bg-slate-900 border border-white/15 text-amber-300 font-mono"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-0.5">
                      <label className="text-[10px] text-slate-400">Symbology</label>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          onClick={() => setAttrForm(f => ({ ...f, symbology: '1' }))}
                          className="px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 text-[9.5px] font-bold cursor-pointer"
                        >
                          Tanah (1)
                        </button>
                        <button
                          type="button"
                          onClick={() => setAttrForm(f => ({ ...f, symbology: 'BANGUNAN LANTAI 1' }))}
                          className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[9.5px] font-bold cursor-pointer"
                        >
                          BANGUNAN
                        </button>
                      </div>
                    </div>
                    <input
                      type="text"
                      value={attrForm.symbology}
                      onChange={(e) => setAttrForm(f => ({ ...f, symbology: e.target.value }))}
                      className="w-full px-2 py-1 rounded-lg bg-slate-900 border border-white/15 text-white"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <div className="flex items-center justify-between gap-1 mb-0.5">
                        <label className="text-[10px] text-slate-400">Nama Awal</label>
                        {copiedAnnotation && (
                          <button
                            type="button"
                            onClick={() => setAttrForm(f => ({ ...f, namaawal: copiedAnnotation.text }))}
                            className="text-[9.5px] text-yellow-300 hover:text-yellow-200 font-bold inline-flex items-center gap-0.5 cursor-pointer"
                            title={`Tempel "${copiedAnnotation.text}"`}
                          >
                            <ClipboardPaste className="w-2.5 h-2.5" />
                            <span>Tempel</span>
                          </button>
                        )}
                      </div>
                      <input
                        type="text"
                        value={attrForm.namaawal}
                        onChange={(e) => setAttrForm(f => ({ ...f, namaawal: e.target.value }))}
                        className="w-full px-2 py-1 rounded-lg bg-slate-900 border border-white/15 text-white"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-slate-400 block mb-0.5">Keterangan (ket)</label>
                      <input
                        type="text"
                        value={attrForm.ket}
                        onChange={(e) => setAttrForm(f => ({ ...f, ket: e.target.value }))}
                        className="w-full px-2 py-1 rounded-lg bg-slate-900 border border-white/15 text-white"
                      />
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleSaveAttrs}
                    disabled={isBusy}
                    className="w-full py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
                  >
                    {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    <span>Simpan Perubahan</span>
                  </button>
                </div>
              );
            })()}

            {/* Floating Pill / Quick Batch Bar when 2+ saved polygons are selected */}
            {!activePreviewPopupUid && activePopupPolyId === null && selectedPolygonsList.length >= 2 && (
              <div className="absolute bottom-3 right-3 z-[450] w-[305px] max-w-[90%] rounded-2xl bg-slate-950/95 backdrop-blur-md border border-purple-400/50 shadow-2xl p-3 text-xs space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-black text-emerald-300">
                    {selectedPolygonsList.length} Poligon Terpilih
                  </span>
                  <button
                    type="button"
                    onClick={() => setQuickBatchOpen(v => !v)}
                    className="px-2 py-0.5 rounded-lg bg-purple-500/25 hover:bg-purple-500/40 text-purple-200 border border-purple-400/40 text-[10.5px] font-bold cursor-pointer"
                  >
                    {quickBatchOpen ? 'Tutup Batch' : 'Isi Batch Massal'}
                  </button>
                </div>

                {quickBatchOpen && (
                  <div className="space-y-2 pt-1 border-t border-white/10">
                    <div className="grid grid-cols-2 gap-1.5">
                      <input
                        type="text"
                        value={quickBatchDesa}
                        onChange={(e) => setQuickBatchDesa(e.target.value.toUpperCase())}
                        placeholder="Desa (opsional)"
                        className="px-2 py-1 rounded bg-slate-900 border border-white/15 text-white text-[11px]"
                      />
                      <input
                        type="text"
                        value={quickBatchSpan}
                        onChange={(e) => setQuickBatchSpan(e.target.value.toUpperCase())}
                        placeholder="Nama_Span (opsional)"
                        className="px-2 py-1 rounded bg-slate-900 border border-white/15 text-white text-[11px]"
                      />
                      <input
                        type="text"
                        value={quickBatchSymbology}
                        onChange={(e) => setQuickBatchSymbology(e.target.value)}
                        placeholder="Symbology (1 / BANGUNAN)"
                        className="px-2 py-1 rounded bg-slate-900 border border-white/15 text-white text-[11px]"
                      />
                      <input
                        type="text"
                        value={quickBatchNamaAwal}
                        onChange={(e) => setQuickBatchNamaAwal(e.target.value)}
                        placeholder="Nama Awal (opsional)"
                        className="px-2 py-1 rounded bg-slate-900 border border-white/15 text-white text-[11px]"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={handleApplyQuickMapBatch}
                      disabled={isBusy}
                      className="w-full py-1.5 rounded-lg bg-purple-500 hover:bg-purple-400 text-white text-[11px] font-black cursor-pointer disabled:opacity-40"
                    >
                      Terapkan ke {selectedPolygonsList.length} Poligon
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Floating Legend */}
            <div className="absolute bottom-3 left-3 z-[400] px-3 py-2 rounded-xl bg-slate-950/90 border border-white/15 text-[10.5px] text-slate-200 space-y-1 pointer-events-none">
              <div className="flex items-center gap-2">
                <span className="w-3 h-3 rounded-sm bg-sky-400/50 border border-sky-400 inline-block" />
                <span>Tanah ({filteredPolygons.filter(p => !p.isBuilding).length})</span>
                <span className="w-3 h-3 rounded-sm bg-amber-400/50 border border-amber-400 inline-block ml-2" />
                <span>Bangunan ({filteredPolygons.filter(p => p.isBuilding).length})</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-3 h-3 rounded-sm bg-emerald-500/60 border-2 border-emerald-400 inline-block" />
                <span>Dipilih ({selectedPolyIds.size})</span>
                <span className="w-4 h-0.5 bg-pink-500 inline-block ml-2" />
                <span>Garis ({activeCutterCount})</span>
                {resolvedAnnotations.length > 0 && (
                  <>
                    <span className="w-3 h-2.5 rounded-sm bg-yellow-300 inline-block ml-2" />
                    <span>Anotasi ({resolvedAnnotations.length})</span>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Bottom Map Status Bar */}
          <div className="h-7 px-3 bg-[#12161e] border-t border-white/10 flex items-center justify-between gap-3 text-[10.5px] font-mono text-slate-300 shrink-0">
            <div className="flex items-center gap-3">
              <span>Zoom: <strong className="text-cyan-300">{mapZoom}</strong></span>
              <span>Poligon: <strong className="text-white">{filteredPolygons.length}</strong></span>
              <span>Garis Potong: <strong className="text-pink-400">{activeCutterCount}</strong></span>
              {toolMode === 'DRAW_LINE' && snapEnabled && (
                <span className="text-cyan-300 font-bold hidden sm:inline">Magnet Snap Aktif ({snapTolerancePx}px)</span>
              )}
              {toolMode === 'SELECT_BY_POLYGON' && lassoPts.length > 0 && (
                <span className="text-purple-300 font-bold">Lasso: {lassoPts.length} titik (double-click tutup)</span>
              )}
            </div>
            <div className="flex items-center gap-3">
              <span ref={cursorCoordsElRef} className="text-amber-300 font-semibold">0.000000, 0.000000</span>
              <span className="text-slate-500 hidden md:inline">WGS84 / PostGIS</span>
            </div>
          </div>
        </div>

        {/* RIGHT DOCK: Inspector & Tool Panel (Controlled from Top Ribbon Tabs) */}
        {(!isFullscreenPro || isRightDockOpen) && (
          <div className={isFullscreenPro ? 'h-[48vh] md:h-auto w-full md:w-[390px] 2xl:w-[430px] shrink-0 flex flex-col bg-[#1a1f28] border-t md:border-t-0 md:border-l border-white/10 overflow-hidden' : 'xl:col-span-5 flex flex-col rounded-2xl bg-slate-900 border border-white/10 overflow-hidden shadow-xl max-h-[760px]'}>
          {/* Slim Single-Line Panel Header (Tabs moved to Top Ribbon) */}
          <div className="px-3.5 py-2 bg-[#141820] border-b border-white/10 flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2 text-xs font-black tracking-wide">
              {editorTab === 'SPLIT' && (
                <>
                  <Scissors className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="text-emerald-400">Potong</span>
                </>
              )}
              {editorTab === 'MERGE_ATTR' && (
                <>
                  <Combine className="w-3.5 h-3.5 text-sky-400" />
                  <span className="text-sky-400">Atribut &amp; Gabung</span>
                </>
              )}
              {editorTab === 'TOOLBOX_NOMOR' && (
                <>
                  <Wand2 className="w-3.5 h-3.5 text-amber-400" />
                  <span className="text-amber-400">Toolbox Nomor</span>
                </>
              )}
              {editorTab === 'HISTORY' && (
                <>
                  <History className="w-3.5 h-3.5 text-violet-400" />
                  <span className="text-violet-400">Riwayat ({editHistory.filter(h => !h.reverted_at).length})</span>
                </>
              )}
            </div>
            {isFullscreenPro && (
              <button
                type="button"
                onClick={() => setIsRightDockOpen(false)}
                className="p-1 rounded hover:bg-white/10 text-slate-400 hover:text-white cursor-pointer"
                title="Sembunyikan Panel Kanan"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {feedback && isFullscreenPro && !isRightDockOpen && (
            <div
              className={`mx-4 mt-3 px-3 py-2 rounded-xl border text-[11px] font-semibold flex items-start gap-2 ${
                feedback.type === 'success'
                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                  : feedback.type === 'error'
                    ? 'bg-rose-500/15 border-rose-500/30 text-rose-300'
                    : 'bg-sky-500/15 border-sky-500/30 text-sky-300'
              }`}
            >
              {feedback.type === 'success' ? (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              ) : feedback.type === 'error' ? (
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              ) : (
                <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          {/* Right Panel Scroll Body */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {/* TAB 1: SPLIT */}
            {editorTab === 'SPLIT' && (
              <>
                <div className="p-3.5 rounded-xl bg-slate-950/75 border border-white/10 space-y-2.5">
                  <h4 className="text-xs font-black text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
                    <UploadCloud className="w-3.5 h-3.5 text-amber-400" />
                    <span>GeoJSON CAD</span>
                  </h4>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={uploadEpsgHint}
                      onChange={(e) => setUploadEpsgHint(e.target.value)}
                      className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-[11px] font-semibold text-slate-200"
                    >
                      {CRS_UPLOAD_OPTIONS.map(o => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </select>

                    <label className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black flex items-center gap-1.5 cursor-pointer">
                      <UploadCloud className="w-3.5 h-3.5" />
                      <span>Upload GeoJSON</span>
                      <input
                        type="file"
                        accept=".geojson,.json"
                        onChange={handleUploadCutterGeoJSON}
                        className="hidden"
                      />
                    </label>
                  </div>

                  {uploadInfoBanner && (
                    <div className="p-2 rounded-lg bg-slate-900 border border-white/10 text-[11px] text-amber-200">
                      {uploadInfoBanner}
                    </div>
                  )}

                  {uploadedLines.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setSelectedLineUids(new Set(uploadedLines.map(l => l.uid)))}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-pink-300 border border-white/10 text-[11px] font-bold cursor-pointer"
                      >
                        Pilih Semua ({uploadedLines.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedLineUids(new Set())}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-white/10 text-[11px] font-bold cursor-pointer"
                      >
                        Batal Pilih
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setUploadedLines([]);
                          setSelectedLineUids(new Set());
                          setUploadInfoBanner(null);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-rose-300 border border-white/10 text-[11px] font-bold cursor-pointer ml-auto"
                      >
                        Hapus Garis
                      </button>
                    </div>
                  )}
                </div>

                <div className="p-3.5 rounded-xl bg-slate-950/75 border border-white/10 space-y-3">
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="p-2.5 rounded-lg bg-slate-900 border border-white/10">
                      <div className="text-[10px] text-slate-400 font-bold uppercase">Poligon Target</div>
                      <div className="text-sm font-black text-emerald-400 mt-0.5">{selectedPolyIds.size} Dipilih</div>
                      <div className="text-[10px] text-slate-400 truncate">
                        {selectedPolygonsList.map(p => `No.${p.nobiddis || p.id}`).join(', ') || 'Belum ada pilihan'}
                      </div>
                    </div>

                    <div className="p-2.5 rounded-lg bg-slate-900 border border-white/10">
                      <div className="text-[10px] text-slate-400 font-bold uppercase">Garis Pemotong</div>
                      <div className="text-sm font-black text-pink-400 mt-0.5">{activeCutterCount} Aktif</div>
                      <div className="text-[10px] text-slate-400 truncate">
                        {selectedLineUids.size} CAD + {completedDrawnLines.length + (drawnLinePts.length >= 2 ? 1 : 0)} Manual
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[10px] font-bold text-slate-300 mb-1">
                        Extend Garis: <span className="text-amber-300 font-mono">{extendMeters === 0 ? '0 m' : `${extendMeters} m`}</span>
                      </label>
                      <input
                        type="range"
                        min={0}
                        max={3}
                        step={0.25}
                        value={extendMeters}
                        onChange={(e) => setExtendMeters(parseFloat(e.target.value))}
                        className="w-full accent-emerald-500"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-300 mb-1">
                        Snap Batas: <span className="text-amber-300 font-mono">{snapMeters} m</span>
                      </label>
                      <input
                        type="range"
                        min={0}
                        max={2}
                        step={0.25}
                        value={snapMeters}
                        onChange={(e) => setSnapMeters(parseFloat(e.target.value))}
                        className="w-full accent-sky-500"
                      />
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handlePreviewSplit}
                    disabled={isBusy || selectedPolyIds.size === 0 || activeCutterCount === 0}
                    className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black flex items-center justify-center gap-2 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {isBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Scissors className="w-4 h-4" />}
                    <span>Preview Potong</span>
                  </button>
                </div>

                {splitPreviewPieces.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h4 className="text-xs font-black text-white">Preview ({splitPreviewPieces.length} Pecahan)</h4>
                        {splitStatsText && <p className="text-[11px] text-emerald-300">{splitStatsText}</p>}
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setPreviewBatchOpen(v => !v)}
                          className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-white/15 text-[11px] font-bold cursor-pointer"
                        >
                          {previewBatchOpen ? 'Tutup Batch' : 'Edit Batch'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSplitPreviewPieces([]);
                            setActivePreviewPopupUid(null);
                          }}
                          className="text-[11px] text-rose-400 hover:text-rose-300 underline cursor-pointer"
                        >
                          Batal
                        </button>
                      </div>
                    </div>

                    {previewBatchOpen && (
                      <div className="p-3 rounded-xl bg-slate-950 border border-white/15 space-y-2 text-[11px]">
                        <div className="flex items-center justify-between">
                          <span className="font-black text-slate-200">
                            Batch ({selectedPreviewUids.size} Pecahan)
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              const allChecked = splitPreviewPieces.every(p => selectedPreviewUids.has(p.uid));
                              setSelectedPreviewUids(
                                allChecked ? new Set() : new Set(splitPreviewPieces.map(p => p.uid))
                              );
                            }}
                            className="text-sky-300 underline cursor-pointer"
                          >
                            {splitPreviewPieces.every(p => selectedPreviewUids.has(p.uid)) ? 'Batal Semua' : 'Centang Semua'}
                          </button>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          <input
                            type="text"
                            value={previewBatchDesa}
                            onChange={(e) => setPreviewBatchDesa(e.target.value.toUpperCase())}
                            placeholder="Desa (opsional)"
                            className="px-2 py-1 rounded bg-slate-900 border border-white/15 text-white"
                          />
                          <input
                            type="text"
                            value={previewBatchSpan}
                            onChange={(e) => setPreviewBatchSpan(e.target.value.toUpperCase())}
                            placeholder="Nama_Span (opsional)"
                            className="px-2 py-1 rounded bg-slate-900 border border-white/15 text-white"
                          />
                          <input
                            type="text"
                            value={previewBatchSymbology}
                            onChange={(e) => setPreviewBatchSymbology(e.target.value)}
                            placeholder="Symbology"
                            className="px-2 py-1 rounded bg-slate-900 border border-white/15 text-white"
                          />
                          <input
                            type="text"
                            value={previewBatchNamaAwal}
                            onChange={(e) => setPreviewBatchNamaAwal(e.target.value)}
                            placeholder="Nama Awal (opsional)"
                            className="px-2 py-1 rounded bg-slate-900 border border-white/15 text-white"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={handleApplyPreviewBatch}
                          className="w-full py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-black cursor-pointer"
                        >
                          Terapkan Batch
                        </button>
                      </div>
                    )}

                    <div className="space-y-2 max-h-[240px] overflow-y-auto pr-1">
                      {splitPreviewPieces.map((piece, idx) => {
                        const color = PREVIEW_PIECE_COLORS[idx % PREVIEW_PIECE_COLORS.length];
                        const isChecked = selectedPreviewUids.has(piece.uid);
                        const updatePiece = (patch: Partial<EditableSplitPiece>) => {
                          setSplitPreviewPieces(prev =>
                            prev.map(item => {
                              if (item.uid !== piece.uid) return item;
                              const next = { ...item, ...patch };
                              if (patch.nobiddis !== undefined && patch.driven === undefined) {
                                next.driven = buildDrivenString(next.desa, next.span, next.nobiddis);
                                if (/^\d+(\.\d+)?$/.test(patch.nobiddis.trim())) {
                                  next.nobiddc = patch.nobiddis.trim();
                                }
                              }
                              return next;
                            })
                          );
                        };

                        return (
                          <div
                            key={piece.uid}
                            className={`p-2.5 rounded-xl bg-slate-950 border space-y-2 ${
                              activePreviewPopupUid === piece.uid ? 'border-emerald-400' : 'border-white/15'
                            }`}
                            style={{ borderLeftWidth: 4, borderLeftColor: color }}
                          >
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <label className="inline-flex items-center gap-1.5 font-black text-white cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={() => {
                                    setSelectedPreviewUids(prev => {
                                      const next = new Set(prev);
                                      if (next.has(piece.uid)) next.delete(piece.uid);
                                      else next.add(piece.uid);
                                      return next;
                                    });
                                  }}
                                  className="accent-purple-500 cursor-pointer"
                                />
                                <span>
                                  Pecahan #{idx + 1} <span className="text-slate-400 font-normal">(Induk #{piece.source_id})</span>
                                </span>
                              </label>
                              <div className="flex items-center gap-2">
                                <span className="font-mono font-black text-emerald-400">{piece.area_m2.toFixed(2)} m²</span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setActivePreviewPopupUid(piece.uid);
                                    setActivePopupPolyId(null);
                                  }}
                                  className="px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-300 text-[10px] font-bold cursor-pointer"
                                >
                                  Popup
                                </button>
                              </div>
                            </div>

                            <div className="grid grid-cols-3 gap-1.5 text-[11px]">
                              <div>
                                <label className="text-[9.5px] text-slate-400 block">No. Bidang (nobiddis)</label>
                                <input
                                  type="text"
                                  value={piece.nobiddis}
                                  onChange={(e) => updatePiece({ nobiddis: e.target.value })}
                                  className="w-full px-2 py-1 rounded bg-slate-900 border border-white/15 text-white font-mono"
                                />
                              </div>
                              <div>
                                <label className="text-[9.5px] text-slate-400 block">NOBIDDC</label>
                                <input
                                  type="text"
                                  value={piece.nobiddc}
                                  onChange={(e) => updatePiece({ nobiddc: e.target.value })}
                                  className="w-full px-2 py-1 rounded bg-slate-900 border border-white/15 text-white font-mono"
                                />
                              </div>
                              <div>
                                <label className="text-[9.5px] text-slate-400 block">Symbology</label>
                                <input
                                  type="text"
                                  value={piece.symbology}
                                  onChange={(e) => updatePiece({ symbology: e.target.value })}
                                  className="w-full px-2 py-1 rounded bg-slate-900 border border-white/15 text-white"
                                />
                              </div>
                            </div>

                            <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                              <div>
                                <label className="text-[9.5px] text-slate-400 block">DRIVEN</label>
                                <input
                                  type="text"
                                  value={piece.driven}
                                  onChange={(e) => updatePiece({ driven: e.target.value })}
                                  className="w-full px-2 py-1 rounded bg-slate-900 border border-white/15 text-amber-300 font-mono"
                                />
                              </div>
                              <div>
                                <label className="text-[9.5px] text-slate-400 block">Nama Awal</label>
                                <input
                                  type="text"
                                  value={piece.namaawal}
                                  onChange={(e) => updatePiece({ namaawal: e.target.value })}
                                  className="w-full px-2 py-1 rounded bg-slate-900 border border-white/15 text-white"
                                />
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      onClick={handleCommitSplit}
                      disabled={isBusy}
                      className="w-full py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-black flex items-center justify-center gap-2 cursor-pointer disabled:opacity-40"
                    >
                      {isBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                      <span>Simpan {splitPreviewPieces.length} Pecahan</span>
                    </button>
                  </div>
                )}
              </>
            )}

            {/* TAB 2: EDIT ATRIBUT (SINGLE / BATCH) + ANOTASI SPATIAL JOIN + MERGE */}
            {editorTab === 'MERGE_ATTR' && (
              <div className="space-y-4">
                {/* A. Anotasi AutoCAD & Spatial Join Box */}
                <div className="p-3.5 rounded-xl bg-slate-950/75 border border-white/10 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-black text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
                      <MessageSquare className="w-3.5 h-3.5 text-yellow-400" />
                      <span>Anotasi &amp; Spatial Join</span>
                    </h4>
                    <label className="px-2.5 py-1 rounded-lg bg-yellow-500 hover:bg-yellow-400 text-slate-950 text-[11px] font-black cursor-pointer">
                      <span>Upload Anotasi</span>
                      <input type="file" accept=".geojson,.json" onChange={handleUploadAnnotationsOnly} className="hidden" />
                    </label>
                  </div>

                  {rawAnnotations.length === 0 ? (
                    <p className="text-[11px] text-slate-500">
                      Belum ada layer anotasi (.geojson).
                    </p>
                  ) : (
                    <div className="space-y-2.5 text-[11px]">
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-0.5">Field Teks Anotasi:</label>
                          <select
                            value={annotationTextField}
                            onChange={(e) => setAnnotationTextField(e.target.value)}
                            className="w-full px-2 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-white"
                          >
                            <option value="__AUTO__">Deteksi Otomatis ({resolvedAnnotations.length} aktif)</option>
                            {annotationFieldOptions.map(k => (
                              <option key={k} value={k}>Field: {k}</option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-0.5">Filter Layer CAD:</label>
                          <select
                            value={annotationLayerFilter}
                            onChange={(e) => setAnnotationLayerFilter(e.target.value)}
                            className="w-full px-2 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-white"
                          >
                            <option value="__ALL__">Semua Layer ({rawAnnotations.length})</option>
                            {annotationCadLayers.map(l => (
                              <option key={l} value={l}>Layer: {l}</option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-0.5">Target Kolom PostGIS:</label>
                          <select
                            value={annotationTargetCol}
                            onChange={(e) => setAnnotationTargetCol(e.target.value as any)}
                            className="w-full px-2 py-1.5 rounded-lg bg-slate-900 border border-yellow-500/35 text-yellow-200 font-bold"
                          >
                            <option value="namaawal">namaawal (Nama Pemilik Awal)</option>
                            <option value="namafinal">namafinal</option>
                            <option value="ket">ket (Keterangan)</option>
                            <option value="desa">desa</option>
                            <option value="Nama_Span">Nama_Span</option>
                          </select>
                        </div>
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-0.5">Cakupan Poligon:</label>
                          <select
                            value={annotationScope}
                            onChange={(e) => setAnnotationScope(e.target.value as any)}
                            className="w-full px-2 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-white"
                          >
                            <option value="SELECTED">Poligon Terpilih ({selectedPolyIds.size})</option>
                            <option value="FILTERED">Semua di Filter Peta ({filteredPolygons.length})</option>
                          </select>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-3">
                        <label className="inline-flex items-center gap-1.5 text-slate-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={annotationOnlyFillEmpty}
                            onChange={(e) => setAnnotationOnlyFillEmpty(e.target.checked)}
                            className="accent-yellow-500"
                          />
                          <span>Hanya isi yang kosong</span>
                        </label>
                        <label className="inline-flex items-center gap-1.5 text-slate-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={annotationSkipNumbers}
                            onChange={(e) => setAnnotationSkipNumbers(e.target.checked)}
                            className="accent-yellow-500"
                          />
                          <span>Abaikan teks angka/luas</span>
                        </label>
                        <div className="flex items-center gap-1 ml-auto">
                          <span className="text-slate-400">Tol:</span>
                          <input
                            type="number"
                            min={0}
                            max={20}
                            step={0.5}
                            value={annotationToleranceM}
                            onChange={(e) => setAnnotationToleranceM(parseFloat(e.target.value) || 0)}
                            className="w-12 px-1.5 py-0.5 rounded bg-slate-900 border border-white/15 text-white text-center font-mono"
                          />
                          <span className="text-slate-400">m</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => handleRunAnnotationSpatialJoin(true)}
                          disabled={isBusy}
                          className="flex-1 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-white/15 text-yellow-300 font-bold cursor-pointer disabled:opacity-40"
                        >
                          Preview Join
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRunAnnotationSpatialJoin(false)}
                          disabled={isBusy}
                          className="flex-1 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black cursor-pointer disabled:opacity-40"
                        >
                          Terapkan Join
                        </button>
                      </div>

                      {annotationPreviewResult && annotationPreviewResult.matches.length > 0 && (
                        <div className="max-h-[140px] overflow-y-auto rounded-lg border border-white/10 divide-y divide-white/5 bg-slate-900/70">
                          {annotationPreviewResult.matches.slice(0, 60).map(m => (
                            <div key={m.id} className="px-2 py-1 flex items-center justify-between gap-2 text-[10.5px]">
                              <span className="font-mono text-slate-300 shrink-0">
                                PG #{m.id} (No.{m.nobiddis || '-'})
                              </span>
                              <span className="text-emerald-300 font-bold truncate">→ {m.new_val}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* B. Merge / Single & Batch Attribute Editor */}
                {selectedPolygonsList.length === 0 ? (
                  <div className="p-4 text-center rounded-xl bg-slate-950/75 border border-white/10 text-xs text-slate-400">
                    Pilih 1 poligon untuk edit atribut, atau 2+ poligon untuk edit massal / gabung.
                  </div>
                ) : (
                  <div className="space-y-4">
                    {isBatchEditMode && (
                      <div className="p-3.5 rounded-xl bg-slate-950/75 border border-white/10 space-y-2.5">
                        <h4 className="text-xs font-black text-sky-300 flex items-center gap-1.5">
                          <Combine className="w-4 h-4" />
                          <span>Gabung {selectedPolygonsList.length} Poligon</span>
                        </h4>
                        <select
                          value={mergeInheritSourceId ?? selectedPolygonsList[0].id}
                          onChange={(e) => setMergeInheritSourceId(Number(e.target.value))}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-xs text-white font-mono"
                        >
                          {selectedPolygonsList.map(p => (
                            <option key={p.id} value={p.id}>
                              Warisi PG #{p.id} — No. {p.nobiddis || '-'} ({p.namaawal || p.namafinal || 'Kosong'})
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={handleCommitMerge}
                          disabled={isBusy}
                          className="w-full py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
                        >
                          <Combine className="w-4 h-4" />
                          <span>Gabung Poligon</span>
                        </button>
                      </div>
                    )}

                    <div className="p-3.5 rounded-xl bg-slate-950/75 border border-white/10 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h4 className="text-xs font-black text-white">
                          {isBatchEditMode
                            ? `Edit Massal (${selectedPolygonsList.length} Poligon)`
                            : `Atribut PG #${selectedPolygonsList[0].id}`}
                        </h4>
                        <div className="flex items-center gap-1.5">
                          {!isBatchEditMode ? (
                            <button
                              type="button"
                              onClick={() =>
                                setAttrForm(f => ({
                                  ...f,
                                  DRIVEN: buildDrivenString(f.desa, f.Nama_Span, f.nobiddis),
                                  NOBIDDC: /^\d+(\.\d+)?$/.test(f.nobiddis.trim()) ? f.nobiddis.trim() : f.NOBIDDC
                                }))
                              }
                              className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-white/15 text-amber-300 text-[10.5px] font-bold cursor-pointer"
                            >
                              Auto DRIVEN
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={handleBatchRebuildDriven}
                              disabled={isBusy}
                              className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-white/15 text-amber-300 text-[10.5px] font-bold cursor-pointer"
                              title="Hitung ulang kolom DRIVEN pada seluruh poligon terpilih"
                            >
                              Rebuild DRIVEN
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2 text-xs">
                        {renderAttrFieldInput('desa', 'Desa', { upper: true })}
                        {renderAttrFieldInput('Nama_Span', 'Nama_Span', { upper: true })}
                        {renderAttrFieldInput('nobiddis', 'No. Bidang (nobiddis)', { mono: true })}
                        {renderAttrFieldInput('NOBIDDC', 'NOBIDDC', { mono: true })}
                        {renderAttrFieldInput('DRIVEN', 'DRIVEN', { mono: true, colSpan2: true })}
                        {renderAttrFieldInput('symbology', 'Symbology', {})}
                        {renderAttrFieldInput('ROTATE', 'ROTATE', { mono: true })}
                        {renderAttrFieldInput('namaawal', 'Nama Awal', {})}
                        {renderAttrFieldInput('namafinal', 'Nama Final', {})}
                        {renderAttrFieldInput('KECAMATAN', 'Kecamatan', { upper: true })}
                        {renderAttrFieldInput('KABUPATEN', 'Kabupaten', { upper: true })}
                        {renderAttrFieldInput('Bts_Utara', 'Batas Utara', {})}
                        {renderAttrFieldInput('Bts_Timur', 'Batas Timur', {})}
                        {renderAttrFieldInput('Bts_Selatn', 'Batas Selatan', {})}
                        {renderAttrFieldInput('Bts_Barat', 'Batas Barat', {})}
                        {renderAttrFieldInput('jenisbang', 'Jenis Bangunan', {})}
                        {renderAttrFieldInput('ket', 'Keterangan', {})}
                      </div>

                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={handleSaveAttrs}
                          disabled={isBusy}
                          className="flex-1 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>
                            {isBatchEditMode
                              ? `Simpan (${batchCheckedFields.size} Kolom)`
                              : 'Simpan Atribut'}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={handleDeleteSelectedPolys}
                          disabled={isBusy}
                          className="px-3 py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300 text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-40"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Hapus</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* TAB 3: TOOLBOX PENOMORAN KORIDOR & DRIVEN */}
            {editorTab === 'TOOLBOX_NOMOR' && (
              <div className="space-y-3">
                <div className="p-3.5 rounded-xl bg-slate-950/75 border border-white/10 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-black text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
                      <Wand2 className="w-3.5 h-3.5 text-amber-400" />
                      <span>Penomoran Koridor</span>
                    </h4>
                    <span
                      className="text-slate-400 hover:text-slate-200 cursor-help"
                      title="Mengurutkan nomor bidang sepanjang titik As Tower per (Nama_Span, desa). Fitur BANGUNAN otomatis memakai format A/0.1, B/0.2 mengikuti bidang tanah overlap terluas."
                    >
                      <Info className="w-3.5 h-3.5" />
                    </span>
                  </div>

                  <div className="p-2.5 rounded-lg bg-slate-900 border border-white/10 space-y-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-300 font-bold">Titik As Tower</span>
                      <span className="text-emerald-400 font-mono font-bold">{towerSourceInfo.points.length} titik</span>
                    </div>
                    <div className="text-[10.5px] text-slate-400 truncate">{towerSourceInfo.sourceLabel}</div>

                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={towerUrutField}
                        onChange={(e) => setTowerUrutField(e.target.value)}
                        className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-white/15 text-[11px] text-white"
                      >
                        <option value="__AUTO__">Field Urut: Otomatis</option>
                        {towerSourceInfo.availableFields.map(f => (
                          <option key={f} value={f}>Field: {f}</option>
                        ))}
                      </select>

                      <label className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-300 border border-white/10 text-[11px] font-bold cursor-pointer">
                        <span>Upload Tower</span>
                        <input type="file" accept=".geojson,.json" onChange={handleUploadTowerGeoJSON} className="hidden" />
                      </label>
                    </div>
                  </div>

                  <div className="space-y-2 text-xs">
                    <div className="grid grid-cols-1 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setKoridorScopeMode('SELECTED')}
                        className={`w-full py-1.5 px-2.5 rounded-lg text-[11px] font-bold border cursor-pointer text-left flex items-center justify-between ${
                          koridorScopeMode === 'SELECTED'
                            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                            : 'bg-slate-900 text-slate-400 border-white/10'
                        }`}
                      >
                        <span>Poligon Terpilih</span>
                        <span className="px-1.5 py-0.5 rounded bg-black/30 text-[10px]">
                          {selectedPolyIds.size}
                        </span>
                      </button>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setKoridorScopeMode('FILTER')}
                          className={`flex-1 py-1.5 px-2 rounded-lg text-[11px] font-bold border cursor-pointer truncate ${
                            koridorScopeMode === 'FILTER'
                              ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                              : 'bg-slate-900 text-slate-400 border-white/10'
                          }`}
                        >
                          Filter ({desaFilter === '__ALL__' || desaFilter === EMPTY_DESA_TOKEN ? 'Semua Desa' : desaFilter} / {spanFilter === '__ALL__' || spanFilter === EMPTY_SPAN_TOKEN ? 'Semua Span' : spanFilter})
                        </button>
                        <button
                          type="button"
                          onClick={() => setKoridorScopeMode('ALL')}
                          className={`px-3 py-1.5 rounded-lg text-[11px] font-bold border cursor-pointer shrink-0 ${
                            koridorScopeMode === 'ALL'
                              ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                              : 'bg-slate-900 text-slate-400 border-white/10'
                          }`}
                        >
                          Semua
                        </button>
                      </div>
                    </div>
                    {koridorScopeMode === 'SELECTED' && (
                      <div className="text-[10.5px] text-slate-400 px-0.5">
                        Penomoran ulang mulai 1, 2, 3... per grup pada poligon terpilih.
                      </div>
                    )}

                    <label className="inline-flex items-center gap-2 text-xs text-slate-200 font-semibold cursor-pointer">
                      <input
                        type="checkbox"
                        checked={koridorAlsoDriven}
                        onChange={(e) => setKoridorAlsoDriven(e.target.checked)}
                        className="accent-amber-500"
                      />
                      <span>Generate DRIVEN otomatis</span>
                    </label>
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => handleRunKoridorToolbox(true)}
                      disabled={isBusy || towerSourceInfo.points.length < 2}
                      className="flex-1 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-white/15 text-amber-300 text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
                    >
                      {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
                      <span>Preview Nomor</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleRunKoridorToolbox(false)}
                      disabled={isBusy || towerSourceInfo.points.length < 2}
                      className="flex-1 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>Terapkan Nomor</span>
                    </button>
                  </div>
                </div>

                {koridorPreviewResult && (
                  <div className="rounded-xl bg-slate-950 border border-white/15 overflow-hidden">
                    <div className="px-3 py-2 bg-slate-900 border-b border-white/10 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="font-bold text-white">
                        {koridorPreviewResult.dry_run ? 'Hasil Preview:' : 'Tersimpan:'} {koridorPreviewResult.updated_count} Perubahan
                      </span>
                      <span className="text-slate-400 font-mono">
                        Tanah: {koridorPreviewResult.land_count} &bull; Bangunan: {koridorPreviewResult.building_count}
                      </span>
                    </div>
                    <div className="max-h-[260px] overflow-auto">
                      <table className="w-full text-left border-collapse text-[11px]">
                        <thead className="sticky top-0 bg-slate-900 text-slate-400 text-[10px] uppercase border-b border-white/10">
                          <tr>
                            <th className="py-1.5 px-2">Desa / Span</th>
                            <th className="py-1.5 px-2">No. Lama → Baru</th>
                            <th className="py-1.5 px-2">DRIVEN Baru</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/5">
                          {koridorPreviewResult.changes.length === 0 ? (
                            <tr>
                              <td colSpan={3} className="py-6 text-center text-slate-500">
                                Sudah sesuai urutan koridor.
                              </td>
                            </tr>
                          ) : (
                            koridorPreviewResult.changes.slice(0, 120).map((ch) => (
                              <tr key={ch.id} className="hover:bg-white/5">
                                <td className="py-1.5 px-2">
                                  <div className="font-bold text-white">
                                    PG #{ch.id} {ch.is_building && <span className="px-1 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[9px]">BANGUNAN</span>}
                                  </div>
                                  <div className="text-[10px] text-slate-400">{ch.desa || '-'} &bull; {ch.span}</div>
                                </td>
                                <td className="py-1.5 px-2 font-mono">
                                  <span className="text-slate-400">{ch.old_nobiddis || '-'}</span>
                                  {' → '}
                                  <span className="font-black text-emerald-400">{ch.new_nobiddis}</span>
                                  <div className="text-[9.5px] text-slate-500">DC: {ch.new_nobiddc}</div>
                                </td>
                                <td className="py-1.5 px-2 font-mono text-[10px] text-amber-300 break-all">
                                  {ch.new_driven || '-'}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* TAB 4: RIWAYAT & UNDO */}
            {editorTab === 'HISTORY' && (
              <div className="space-y-2.5">
                {editHistory.length === 0 ? (
                  <div className="p-6 text-center rounded-xl bg-slate-950 border border-white/10 text-xs text-slate-400">
                    Belum ada riwayat perubahan PostGIS untuk tabel ini.
                  </div>
                ) : (
                  editHistory.map((hist) => (
                    <div
                      key={hist.history_id}
                      className={`p-3 rounded-xl border text-xs space-y-1.5 ${
                        hist.reverted_at ? 'bg-slate-950/40 border-white/5 opacity-60' : 'bg-slate-950 border-white/15'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="px-2 py-0.5 rounded bg-violet-500/20 text-violet-300 text-[10px] font-black">
                          #{hist.history_id} &bull; {hist.action_type}
                        </span>
                        <span className="text-[10px] text-slate-400 font-mono">
                          {new Date(hist.created_at).toLocaleString('id-ID')}
                        </span>
                      </div>
                      <div className="font-semibold text-slate-200">{hist.summary || '-'}</div>
                      <div className="flex items-center justify-between pt-1">
                        <span className="text-[10px] text-slate-400">
                          Hapus: {hist.deleted_count} | Tambah: {hist.inserted_count} | Update: {hist.updated_count}
                        </span>
                        {hist.reverted_at ? (
                          <span className="text-[10px] text-emerald-400 font-bold">Sudah di-Undo</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleUndoHistory(hist)}
                            disabled={isBusy}
                            className="px-2.5 py-1 rounded-lg bg-violet-500 hover:bg-violet-400 text-white text-[11px] font-black flex items-center gap-1 cursor-pointer disabled:opacity-40"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Undo</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
        )}
      </div>
    </div>
  );
}
