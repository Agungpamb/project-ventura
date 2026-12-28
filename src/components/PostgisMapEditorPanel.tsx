import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import L from 'leaflet';
import {
  Scissors,
  Layers,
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
  CheckSquare,
  Square,
  Image as ImageIcon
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
  listPostgisEditHistory,
  undoPostgisEdit,
  normalizeUploadedGeoJSONToWgs84,
  type SupabasePostgisTableInfo,
  type SplitPreviewPiece,
  type KoridorNumberingResult,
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
type MapToolMode = 'SELECT_POLYGON' | 'SELECT_LINE' | 'DRAW_LINE';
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

interface UploadedLineItem {
  uid: string;
  label: string;
  layerName: string;
  geometry: any; // GeoJSON LineString or MultiLineString (4326)
  props: Record<string, any>;
}

const PREVIEW_PIECE_COLORS = [
  '#a855f7', // purple
  '#06b6d4', // cyan
  '#22c55e', // green
  '#f97316', // orange
  '#ec4899', // pink
  '#eab308', // yellow
  '#3b82f6', // blue
  '#ef4444'  // red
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

function computePolygonDisplayCenter(geometry: any): [number, number] | null {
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
  const cutterLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const previewLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const drawLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const towerLayerGroupRef = useRef<L.LayerGroup | null>(null);

  const [editorTab, setEditorTab] = useState<EditorTab>('SPLIT');
  const [toolMode, setToolMode] = useState<MapToolMode>('SELECT_POLYGON');
  const [basemap, setBasemap] = useState<BasemapId>('GOOGLE_SAT');
  const [showLabels, setShowLabels] = useState<boolean>(true);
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
          center: computePolygonDisplayCenter(feat.geometry)
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [loadedGeoJSONs, selectedTableName, detectedSupabaseLayer]);

  const [desaFilter, setDesaFilter] = useState<string>('__ALL__');
  const [spanFilter, setSpanFilter] = useState<string>('__ALL__');

  const desaOptions = useMemo(() => {
    const s = new Set<string>();
    postgisFeatures.forEach(f => {
      if (f.desa) s.add(f.desa.toUpperCase());
    });
    return Array.from(s).sort();
  }, [postgisFeatures]);

  const spanOptions = useMemo(() => {
    const s = new Set<string>();
    postgisFeatures.forEach(f => {
      if (desaFilter !== '__ALL__' && f.desa.toUpperCase() !== desaFilter) return;
      if (f.span) s.add(f.span);
    });
    return Array.from(s).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }, [postgisFeatures, desaFilter]);

  const filteredPolygons = useMemo(() => {
    return postgisFeatures.filter((f) => {
      if (desaFilter !== '__ALL__' && f.desa.toUpperCase() !== desaFilter) return false;
      if (spanFilter !== '__ALL__' && f.span !== spanFilter) return false;
      return true;
    });
  }, [postgisFeatures, desaFilter, spanFilter]);

  // Selection states
  const [selectedPolyIds, setSelectedPolyIds] = useState<Set<number>>(new Set());
  const selectedPolygonsList = useMemo(
    () => postgisFeatures.filter(f => selectedPolyIds.has(f.id)),
    [postgisFeatures, selectedPolyIds]
  );

  // Uploaded GeoJSON Cutter Lines (DWG -> GeoJSON)
  const [uploadEpsgHint, setUploadEpsgHint] = useState<string>('');
  const [uploadedLines, setUploadedLines] = useState<UploadedLineItem[]>([]);
  const [selectedLineUids, setSelectedLineUids] = useState<Set<string>>(new Set());
  const [uploadInfoBanner, setUploadInfoBanner] = useState<string | null>(null);

  // Manual Draw Line state ([lat, lng])
  const [drawnLinePts, setDrawnLinePts] = useState<Array<[number, number]>>([]);
  const [completedDrawnLines, setCompletedDrawnLines] = useState<Array<Array<[number, number]>>>([]);
  const [snapEnabled, setSnapEnabled] = useState<boolean>(true);

  // Split parameters & Preview Pieces
  const [extendMeters, setExtendMeters] = useState<number>(0.5);
  const [snapMeters, setSnapMeters] = useState<number>(0.25);
  const [splitPreviewPieces, setSplitPreviewPieces] = useState<EditableSplitPiece[]>([]);
  const [splitStatsText, setSplitStatsText] = useState<string | null>(null);

  // Merge & Attr Editor states
  const [mergeInheritSourceId, setMergeInheritSourceId] = useState<number | null>(null);
  const [attrForm, setAttrForm] = useState<{
    desa: string;
    Nama_Span: string;
    nobiddis: string;
    NOBIDDC: string;
    DRIVEN: string;
    symbology: string;
    namaawal: string;
    namafinal: string;
    ket: string;
    jenisbang: string;
    ROTATE: string;
  }>({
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
    ROTATE: ''
  });

  // Toolbox Penomoran Koridor states (Python update_nomor_bidang_koridor replica)
  const [customTowerGeoJson, setCustomTowerGeoJson] = useState<any | null>(null);
  const [customTowerName, setCustomTowerName] = useState<string>('');
  const [towerUrutField, setTowerUrutField] = useState<string>('__AUTO__');
  const [koridorAlsoDriven, setKoridorAlsoDriven] = useState<boolean>(true);
  const [koridorScopeMode, setKoridorScopeMode] = useState<'FILTER' | 'ALL'>('FILTER');
  const [koridorPreviewResult, setKoridorPreviewResult] = useState<KoridorNumberingResult | null>(null);

  // History / Undo states
  const [editHistory, setEditHistory] = useState<PostgisEditHistoryEntry[]>([]);

  // Busy & Feedback states
  const [isBusy, setIsBusy] = useState<boolean>(false);
  const [isRefreshingMap, setIsRefreshingMap] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  // Keep selectedPolygon form pre-filled when 1 polygon is selected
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

  // Extract Tower points (either uploaded custom Tower GeoJSON or loaded Project Tower layers)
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
      let lng: number | null = null;
      let lat: number | null = null;
      if (g.type === 'Point' && Array.isArray(g.coordinates)) {
        lng = Number(g.coordinates[0]);
        lat = Number(g.coordinates[1]);
      } else if (g.type === 'MultiPoint' && Array.isArray(g.coordinates?.[0])) {
        lng = Number(g.coordinates[0][0]);
        lat = Number(g.coordinates[0][1]);
      } else {
        const c = computePolygonDisplayCenter(g);
        if (c) {
          lat = c[0];
          lng = c[1];
        }
      }
      if (lng === null || lat === null || !Number.isFinite(lng) || !Number.isFinite(lat)) return;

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

  // Snap point helper against visible polygon vertices/segments within ~18px
  const findNearestPolygonSnapPoint = useCallback(
    (latlng: L.LatLng): [number, number] => {
      const map = mapRef.current;
      if (!snapEnabled || !map) return [latlng.lat, latlng.lng];
      const targetPx = map.latLngToLayerPoint(latlng);
      let bestDistPx = 16;
      let bestLatLng: [number, number] = [latlng.lat, latlng.lng];

      const checkRing = (ring: any[]) => {
        if (!Array.isArray(ring) || ring.length === 0) return;
        for (let i = 0; i < ring.length; i++) {
          const c = ring[i];
          if (typeof c?.[0] !== 'number' || typeof c?.[1] !== 'number') continue;
          const pLatLng = L.latLng(c[1], c[0]);
          const pPx = map.latLngToLayerPoint(pLatLng);
          const dVertex = targetPx.distanceTo(pPx);
          if (dVertex < bestDistPx) {
            bestDistPx = dVertex;
            bestLatLng = [pLatLng.lat, pLatLng.lng];
          }
          if (i < ring.length - 1) {
            const c2 = ring[i + 1];
            if (typeof c2?.[0] === 'number' && typeof c2?.[1] === 'number') {
              const p2Px = map.latLngToLayerPoint(L.latLng(c2[1], c2[0]));
              const dx = p2Px.x - pPx.x;
              const dy = p2Px.y - pPx.y;
              const lenSq = dx * dx + dy * dy;
              if (lenSq > 0) {
                const t = Math.max(0, Math.min(1, ((targetPx.x - pPx.x) * dx + (targetPx.y - pPx.y) * dy) / lenSq));
                const projPx = L.point(pPx.x + t * dx, pPx.y + t * dy);
                const dSeg = targetPx.distanceTo(projPx);
                if (dSeg < bestDistPx) {
                  bestDistPx = dSeg;
                  const snappedLL = map.layerPointToLatLng(projPx);
                  bestLatLng = [snappedLL.lat, snappedLL.lng];
                }
              }
            }
          }
        }
      };

      const scan = selectedPolygonsList.length > 0 ? selectedPolygonsList : filteredPolygons.slice(0, 120);
      scan.forEach((p) => {
        const g = p.feature?.geometry;
        if (!g) return;
        if (g.type === 'Polygon') (g.coordinates || []).forEach(checkRing);
        else if (g.type === 'MultiPolygon') (g.coordinates || []).forEach((poly: any[]) => poly.forEach(checkRing));
      });
      return bestLatLng;
    },
    [snapEnabled, selectedPolygonsList, filteredPolygons]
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
    previewLayerGroupRef.current = L.layerGroup().addTo(map);
    drawLayerGroupRef.current = L.layerGroup().addTo(map);

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Update Basemap tiles
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (baseLayerRef.current) {
      map.removeLayer(baseLayerRef.current);
      baseLayerRef.current = null;
    }
    const defs: Record<BasemapId, { url: string; attr: string }> = {
      GOOGLE_SAT: {
        url: 'https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
        attr: 'Google Satellite'
      },
      ESRI_SAT: {
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        attr: 'ESRI World Imagery'
      },
      OSM: {
        url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
        attr: 'OpenStreetMap'
      },
      DARK: {
        url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
        attr: 'CartoDB Dark'
      }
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

  // Map Click handler for Manual Drawing
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const handleClick = (e: L.LeafletMouseEvent) => {
      if (toolMode !== 'DRAW_LINE') return;
      const snapped = findNearestPolygonSnapPoint(e.latlng);
      setDrawnLinePts(prev => [...prev, snapped]);
    };

    const handleDblClick = (e: L.LeafletMouseEvent) => {
      if (toolMode !== 'DRAW_LINE') return;
      L.DomEvent.stop(e);
      setDrawnLinePts(prev => {
        if (prev.length >= 2) {
          setCompletedDrawnLines(lines => [...lines, prev]);
          return [];
        }
        return prev;
      });
    };

    map.on('click', handleClick);
    map.on('dblclick', handleDblClick);
    return () => {
      map.off('click', handleClick);
      map.off('dblclick', handleDblClick);
    };
  }, [toolMode, findNearestPolygonSnapPoint]);

  // Render PostGIS Polygons + Labels
  useEffect(() => {
    const group = polyLayerGroupRef.current;
    const lblGroup = labelLayerGroupRef.current;
    if (!group || !lblGroup) return;
    group.clearLayers();
    lblGroup.clearLayers();

    filteredPolygons.forEach((pf) => {
      const isSelected = selectedPolyIds.has(pf.id);
      const color = isSelected ? '#10b981' : pf.isBuilding ? '#f59e0b' : '#38bdf8';
      const fillOpacity = isSelected ? 0.45 : pf.isBuilding ? 0.35 : 0.22;

      const geoLayer = L.geoJSON(pf.feature, {
        style: {
          color,
          weight: isSelected ? 3 : 1.5,
          fillColor: color,
          fillOpacity
        },
        interactive: toolMode !== 'DRAW_LINE'
      });

      geoLayer.on('click', (ev) => {
        if (toolMode === 'DRAW_LINE') return;
        L.DomEvent.stopPropagation(ev);
        if (toolMode === 'SELECT_LINE') return;
        setSelectedPolyIds((prev) => {
          const next = new Set(prev);
          if (next.has(pf.id)) next.delete(pf.id);
          else next.add(pf.id);
          return next;
        });
      });

      geoLayer.bindTooltip(
        `<div class="text-[11px] font-sans">
          <div><b>PG #${pf.id}</b> &bull; No. <b>${pf.nobiddis || '-'}</b> ${pf.isBuilding ? '(BANGUNAN)' : ''}</div>
          <div>${pf.desa || '-'} &bull; ${pf.span || '-'}</div>
          <div>Pemilik: ${pf.namafinal || pf.namaawal || '-'} | Luas: ${pf.areaRaw || '-'} m²</div>
        </div>`,
        { sticky: true }
      );
      geoLayer.addTo(group);

      if (showLabels && pf.center && pf.nobiddis) {
        const badge = L.marker(pf.center, {
          interactive: false,
          icon: L.divIcon({
            className: 'postgis-editor-nobid-label',
            html: `<div style="background:${isSelected ? '#065f46' : pf.isBuilding ? '#78350f' : 'rgba(15,23,42,0.82)'};color:#fff;border:1px solid ${isSelected ? '#34d399' : '#94a3b8'};border-radius:6px;padding:1px 5px;font-size:10px;font-weight:800;white-space:nowrap;transform:translate(-50%,-50%);display:inline-block;">${pf.nobiddis}</div>`,
            iconSize: [0, 0]
          })
        });
        badge.addTo(lblGroup);
      }
    });
  }, [filteredPolygons, selectedPolyIds, toolMode, showLabels]);

  // Auto-zoom map when Desa/Span filter changes or on initial polygons
  const handleZoomToFiltered = useCallback(() => {
    const map = mapRef.current;
    const group = polyLayerGroupRef.current;
    if (!map || !group) return;
    const bounds = L.latLngBounds([]);
    group.eachLayer((lyr: any) => {
      if (typeof lyr.getBounds === 'function') {
        const b = lyr.getBounds();
        if (b.isValid()) bounds.extend(b);
      }
    });
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [32, 32], maxZoom: 19 });
    }
  }, []);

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
  }, [towerSourceInfo.points]);

  // Render Uploaded GeoJSON Cutter Lines
  useEffect(() => {
    const cGroup = cutterLayerGroupRef.current;
    if (!cGroup) return;
    cGroup.clearLayers();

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
  }, [uploadedLines, selectedLineUids, toolMode]);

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

  // Render Split Preview Pieces
  useEffect(() => {
    const pGroup = previewLayerGroupRef.current;
    if (!pGroup) return;
    pGroup.clearLayers();

    splitPreviewPieces.forEach((piece, idx) => {
      const color = PREVIEW_PIECE_COLORS[idx % PREVIEW_PIECE_COLORS.length];
      const lyr = L.geoJSON(
        { type: 'Feature', geometry: piece.geometry_4326, properties: {} } as any,
        {
          style: {
            color,
            weight: 3,
            fillColor: color,
            fillOpacity: 0.48
          }
        }
      );
      lyr.bindTooltip(
        `<b>Preview Pecahan ${idx + 1}</b><br/>No: ${piece.nobiddis || '-'}<br/>Luas: <b>${piece.area_m2.toFixed(2)} m²</b>`,
        { sticky: true }
      );
      lyr.addTo(pGroup);
    });
  }, [splitPreviewPieces]);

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

  const handleUploadCutterGeoJSON = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setFeedback(null);
    try {
      const txt = await file.text();
      const rawJson = JSON.parse(txt);
      const { geojson, detectedEpsg, reprojected } = normalizeUploadedGeoJSONToWgs84(rawJson, uploadEpsgHint || undefined);

      const extracted: UploadedLineItem[] = [];
      const pushGeom = (geom: any, props: any, idxLabel: number) => {
        if (!geom || !geom.type) return;
        const gType = geom.type;
        if (gType === 'LineString' || gType === 'MultiLineString') {
          const lbl = getPropCI(props, ['layer', 'name', 'nama', 'ket', 'entity', 'handle']) || `Garis #${idxLabel}`;
          extracted.push({
            uid: `line_${Date.now()}_${extracted.length}`,
            label: lbl,
            layerName: getPropCI(props, ['layer']) || '-',
            geometry: geom,
            props: props || {}
          });
        } else if ((gType === 'Polygon' || gType === 'MultiPolygon') && Array.isArray(geom.coordinates)) {
          // Allow CAD closed polyline exported as Polygon by converting outer rings to LineString boundaries
          const rings: any[] = gType === 'Polygon'
            ? geom.coordinates
            : geom.coordinates.flat();
          rings.forEach((ring) => {
            if (Array.isArray(ring) && ring.length >= 2) {
              extracted.push({
                uid: `line_${Date.now()}_${extracted.length}`,
                label: `${getPropCI(props, ['layer', 'name']) || 'Boundary'} #${idxLabel}`,
                layerName: getPropCI(props, ['layer']) || '-',
                geometry: { type: 'LineString', coordinates: ring },
                props: props || {}
              });
            }
          });
        } else if (gType === 'GeometryCollection' && Array.isArray(geom.geometries)) {
          geom.geometries.forEach((sub: any) => pushGeom(sub, props, idxLabel));
        }
      };

      const feats = geojson?.type === 'FeatureCollection'
        ? geojson.features
        : geojson?.type === 'Feature'
          ? [geojson]
          : [{ type: 'Feature', geometry: geojson, properties: {} }];

      (feats || []).forEach((f: any, idx: number) => pushGeom(f?.geometry, f?.properties || {}, idx + 1));

      if (extracted.length === 0) {
        throw new Error('File GeoJSON tidak mengandung objek Garis (LineString/MultiLineString/Boundary). Pastikan hasil convert DWG menyertakan polyline/line.');
      }

      setUploadedLines(extracted);
      setSelectedLineUids(new Set());
      setToolMode('SELECT_LINE');
      setUploadInfoBanner(
        `Terbaca ${extracted.length} garis dari "${file.name}" (CRS: ${detectedEpsg}${reprojected ? ' → Auto-Reproject ke WGS84' : ''}). Klik garis di peta untuk memilih pemotong.`
      );
      setFeedback({
        type: 'info',
        text: `${extracted.length} garis pemotong berhasil dimuat! Ganti mode ke "Pilih Garis" atau klik garis kuning di peta.`
      });

      // Fit map to uploaded lines if no polygons yet
      const map = mapRef.current;
      if (map && extracted.length > 0 && filteredPolygons.length === 0) {
        const tmp = L.geoJSON({ type: 'Feature', geometry: extracted[0].geometry, properties: {} } as any);
        if (tmp.getBounds().isValid()) map.fitBounds(tmp.getBounds(), { padding: [30, 30] });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Gagal membaca file GeoJSON garis.' });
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
      setFeedback({ type: 'error', text: 'Pilih minimal 1 poligon di peta terlebih dahulu (gunakan tombol Pilih Poligon).' });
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
          text: `Garis pemotong tidak membelah ${res.total_selected} poligon terpilih. Coba naikkan toleransi Extend/Snap atau pastikan garis memotong penuh dari sisi ke sisi.`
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
      setSplitStatsText(
        `${res.split_parent_count} poligon berhasil terbelah menjadi ${editablePieces.length} pecahan (${res.unchanged_count} poligon terpilih tidak dilewati garis).`
      );
      setFeedback({
        type: 'success',
        text: `Preview berhasil: ${editablePieces.length} pecahan siap diperiksa & disimpan ke PostGIS!`
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Gagal menjalankan Preview Split Poligon.' });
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
        text: `Berhasil! ${res.deleted_count} poligon diganti menjadi ${res.inserted_ids.length} pecahan baru (History Undo #${res.history_id}). Lanjutkan ke Tab Toolbox Nomor / Sinkronisasi 2 Arah bila perlu.`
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

  const handleSaveAttrs = async () => {
    if (isBusy || selectedPolygonsList.length === 0) return;
    const ids = selectedPolygonsList.map(p => p.id);
    setIsBusy(true);
    setFeedback(null);
    try {
      const payload = ids.map((id) => ({
        id,
        attrs: {
          desa: attrForm.desa,
          Nama_Span: attrForm.Nama_Span,
          nobiddis: attrForm.nobiddis,
          NOBIDDC: attrForm.NOBIDDC,
          DRIVEN: attrForm.DRIVEN,
          symbology: attrForm.symbology,
          namaawal: attrForm.namaawal,
          namafinal: attrForm.namafinal,
          ket: attrForm.ket,
          jenisbang: attrForm.jenisbang,
          ROTATE: attrForm.ROTATE
        }
      }));
      const res = await updatePostgisPolygonAttrs({
        tableName: selectedTableName,
        updates: payload,
        summary: `Update atribut ${ids.length} poligon (#${ids.join(', #')})`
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

  const handleRunKoridorToolbox = async (dryRun: boolean) => {
    if (isBusy) return;
    if (towerSourceInfo.points.length < 2) {
      setFeedback({
        type: 'error',
        text: 'Titik As Tower minimal harus 2 titik! Muat layer Tower di proyek atau upload file GeoJSON Titik Tower di panel Toolbox.'
      });
      return;
    }

    const tDesa = koridorScopeMode === 'FILTER' && desaFilter !== '__ALL__' ? desaFilter : null;
    const tSpan = koridorScopeMode === 'FILTER' && spanFilter !== '__ALL__' ? spanFilter : null;

    if (!dryRun) {
      const scopeDesc = tDesa || tSpan ? `${tDesa || 'Semua Desa'} / ${tSpan || 'Semua Span'}` : 'SELURUH TABEL';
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

  return (
    <div className="space-y-4">
      {/* Top Workbench Header */}
      <div className="p-4 rounded-2xl bg-slate-900/90 border border-white/10 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="p-2.5 rounded-xl bg-gradient-to-br from-emerald-500/20 to-sky-500/20 border border-emerald-500/30 text-emerald-400 shrink-0">
            <Scissors className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-black text-white tracking-tight truncate">
              EDITOR PETA &amp; SPLIT POLIGON POSTGIS (ADMIN)
            </h1>
            <p className="text-xs text-slate-400 truncate">
              Upload garis hasil convert DWG → GeoJSON, pilih/gambar garis potong, gabung poligon, &amp; Toolbox Penomoran Koridor + DRIVEN langsung ke Supabase PostGIS.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedTableName}
            onChange={(e) => setSelectedTableName(e.target.value)}
            className="px-3 py-1.5 rounded-xl bg-slate-950 border border-sky-500/35 text-xs font-bold text-sky-300 focus:outline-none"
            title="Tabel PostGIS Target di Supabase"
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
            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-white/15 text-xs font-bold text-emerald-300 flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingMap ? 'animate-spin' : ''}`} />
            <span>{isRefreshingMap ? 'Memuat...' : 'Refresh PostGIS Live'}</span>
          </button>
        </div>
      </div>

      {feedback && (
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

      {/* Main Split-Screen Workbench */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* LEFT: Interactive Map Canvas (7 cols) */}
        <div className="xl:col-span-7 flex flex-col rounded-2xl bg-slate-900 border border-white/10 overflow-hidden shadow-xl">
          {/* Map Filters & Tool Bar */}
          <div className="p-3 bg-slate-950/90 border-b border-white/10 space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={desaFilter}
                onChange={(e) => {
                  setDesaFilter(e.target.value);
                  setSpanFilter('__ALL__');
                }}
                className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-white/15 text-xs font-bold text-white"
              >
                <option value="__ALL__">Semua Desa ({desaOptions.length})</option>
                {desaOptions.map(d => (
                  <option key={d} value={d}>Desa {d}</option>
                ))}
              </select>

              <select
                value={spanFilter}
                onChange={(e) => setSpanFilter(e.target.value)}
                className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-white/15 text-xs font-bold text-white"
              >
                <option value="__ALL__">Semua Span ({spanOptions.length})</option>
                {spanOptions.map(s => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>

              <button
                type="button"
                onClick={handleZoomToFiltered}
                className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-white/10 text-xs font-bold flex items-center gap-1 cursor-pointer"
                title="Zoom peta ke cakupan filter Desa/Span"
              >
                <Crosshair className="w-3.5 h-3.5 text-amber-400" />
                <span>Zoom</span>
              </button>

              <select
                value={basemap}
                onChange={(e) => setBasemap(e.target.value as BasemapId)}
                className="ml-auto px-2.5 py-1.5 rounded-xl bg-slate-900 border border-white/15 text-xs font-bold text-slate-200"
              >
                <option value="GOOGLE_SAT">Google Satelit</option>
                <option value="ESRI_SAT">ESRI Imagery</option>
                <option value="OSM">OpenStreetMap</option>
                <option value="DARK">Gelap (GIS)</option>
              </select>

              {cogConfig?.fileId && (
                <button
                  type="button"
                  onClick={() => setShowCog(v => !v)}
                  className={`px-2.5 py-1.5 rounded-xl text-xs font-bold border flex items-center gap-1 cursor-pointer ${
                    showCog
                      ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                      : 'bg-slate-900 text-slate-400 border-white/10'
                  }`}
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  <span>COG</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowLabels(v => !v)}
                className={`px-2.5 py-1.5 rounded-xl text-xs font-bold border flex items-center gap-1 cursor-pointer ${
                  showLabels
                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                    : 'bg-slate-900 text-slate-400 border-white/10'
                }`}
              >
                {showLabels ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                <span>Label</span>
              </button>
            </div>

            {/* Tool Selection Buttons */}
            <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-white/5">
              <button
                type="button"
                onClick={() => setToolMode('SELECT_POLYGON')}
                className={`px-3 py-1.5 rounded-xl text-xs font-black flex items-center gap-1.5 border transition cursor-pointer ${
                  toolMode === 'SELECT_POLYGON'
                    ? 'bg-emerald-500 text-slate-950 border-emerald-300'
                    : 'bg-slate-900 text-slate-300 border-white/15 hover:text-white'
                }`}
              >
                <MousePointerClick className="w-3.5 h-3.5" />
                <span>1. Pilih Poligon ({selectedPolyIds.size})</span>
              </button>

              <button
                type="button"
                onClick={() => setToolMode('SELECT_LINE')}
                className={`px-3 py-1.5 rounded-xl text-xs font-black flex items-center gap-1.5 border transition cursor-pointer ${
                  toolMode === 'SELECT_LINE'
                    ? 'bg-pink-500 text-white border-pink-300'
                    : 'bg-slate-900 text-slate-300 border-white/15 hover:text-white'
                }`}
              >
                <Scissors className="w-3.5 h-3.5" />
                <span>2. Pilih Garis GeoJSON ({selectedLineUids.size}/{uploadedLines.length})</span>
              </button>

              <button
                type="button"
                onClick={() => setToolMode('DRAW_LINE')}
                className={`px-3 py-1.5 rounded-xl text-xs font-black flex items-center gap-1.5 border transition cursor-pointer ${
                  toolMode === 'DRAW_LINE'
                    ? 'bg-rose-500 text-white border-rose-300'
                    : 'bg-slate-900 text-slate-300 border-white/15 hover:text-white'
                }`}
              >
                <PenTool className="w-3.5 h-3.5" />
                <span>3. Gambar Garis Manual</span>
              </button>

              {toolMode === 'DRAW_LINE' && (
                <div className="flex items-center gap-1.5 ml-auto">
                  <label className="inline-flex items-center gap-1 text-[11px] text-slate-300 font-semibold cursor-pointer">
                    <input
                      type="checkbox"
                      checked={snapEnabled}
                      onChange={(e) => setSnapEnabled(e.target.checked)}
                      className="accent-emerald-500"
                    />
                    <span>Snap Batas</span>
                  </label>
                  {drawnLinePts.length >= 2 && (
                    <button
                      type="button"
                      onClick={() => {
                        setCompletedDrawnLines(prev => [...prev, drawnLinePts]);
                        setDrawnLinePts([]);
                      }}
                      className="px-2.5 py-1 rounded-lg bg-emerald-500 text-slate-950 text-[11px] font-black cursor-pointer"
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
                      className="px-2.5 py-1 rounded-lg bg-slate-800 text-rose-300 border border-rose-500/30 text-[11px] font-bold cursor-pointer"
                    >
                      Reset Gambar
                    </button>
                  )}
                </div>
              )}

              {selectedPolyIds.size > 0 && toolMode !== 'DRAW_LINE' && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedPolyIds(new Set());
                    setSplitPreviewPieces([]);
                  }}
                  className="ml-auto px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-bold border border-white/10 cursor-pointer"
                >
                  Clear Poligon Terpilih
                </button>
              )}
            </div>
          </div>

          {/* Map Viewport */}
          <div className="relative h-[540px] sm:h-[620px] w-full bg-slate-950">
            <div ref={mapContainerRef} className="w-full h-full z-10" />

            {/* Floating Legend */}
            <div className="absolute bottom-3 left-3 z-[400] px-3 py-2 rounded-xl bg-slate-950/90 border border-white/15 text-[10.5px] text-slate-200 space-y-1 pointer-events-none">
              <div className="flex items-center gap-2">
                <span className="w-3 h-3 rounded-sm bg-sky-400/50 border border-sky-400 inline-block" />
                <span>Poligon Tanah ({filteredPolygons.filter(p => !p.isBuilding).length})</span>
                <span className="w-3 h-3 rounded-sm bg-amber-400/50 border border-amber-400 inline-block ml-2" />
                <span>Bangunan ({filteredPolygons.filter(p => p.isBuilding).length})</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-3 h-3 rounded-sm bg-emerald-500/60 border-2 border-emerald-400 inline-block" />
                <span>Poligon Dipilih ({selectedPolyIds.size})</span>
                <span className="w-4 h-0.5 bg-pink-500 inline-block ml-2" />
                <span>Garis Aktif ({activeCutterCount})</span>
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT: 4-Tab Workbench Panel (5 cols) */}
        <div className="xl:col-span-5 flex flex-col rounded-2xl bg-slate-900 border border-white/10 overflow-hidden shadow-xl max-h-[735px]">
          {/* Sub-Tabs */}
          <div className="px-3 pt-2.5 bg-slate-950 border-b border-white/10 flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setEditorTab('SPLIT')}
              className={`px-3 py-2 rounded-t-xl text-xs font-black flex items-center gap-1.5 border-b-2 transition cursor-pointer ${
                editorTab === 'SPLIT'
                  ? 'bg-slate-900 text-emerald-400 border-emerald-400'
                  : 'text-slate-400 hover:text-slate-200 border-transparent'
              }`}
            >
              <Scissors className="w-3.5 h-3.5" />
              <span>1. Potong (Split)</span>
            </button>

            <button
              type="button"
              onClick={() => setEditorTab('MERGE_ATTR')}
              className={`px-3 py-2 rounded-t-xl text-xs font-black flex items-center gap-1.5 border-b-2 transition cursor-pointer ${
                editorTab === 'MERGE_ATTR'
                  ? 'bg-slate-900 text-sky-400 border-sky-400'
                  : 'text-slate-400 hover:text-slate-200 border-transparent'
              }`}
            >
              <Combine className="w-3.5 h-3.5" />
              <span>2. Gabung &amp; Edit</span>
            </button>

            <button
              type="button"
              onClick={() => setEditorTab('TOOLBOX_NOMOR')}
              className={`px-3 py-2 rounded-t-xl text-xs font-black flex items-center gap-1.5 border-b-2 transition cursor-pointer ${
                editorTab === 'TOOLBOX_NOMOR'
                  ? 'bg-slate-900 text-amber-400 border-amber-400'
                  : 'text-slate-400 hover:text-slate-200 border-transparent'
              }`}
            >
              <Wand2 className="w-3.5 h-3.5" />
              <span>3. Toolbox Nomor</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setEditorTab('HISTORY');
                loadHistory();
              }}
              className={`px-3 py-2 rounded-t-xl text-xs font-black flex items-center gap-1.5 border-b-2 transition cursor-pointer ${
                editorTab === 'HISTORY'
                  ? 'bg-slate-900 text-violet-400 border-violet-400'
                  : 'text-slate-400 hover:text-slate-200 border-transparent'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              <span>4. Riwayat ({editHistory.filter(h => !h.reverted_at).length})</span>
            </button>
          </div>

          {/* Right Panel Scroll Body */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {/* TAB 1: SPLIT */}
            {editorTab === 'SPLIT' && (
              <>
                {/* Upload GeoJSON Garis (dari DWG) */}
                <div className="p-3.5 rounded-xl bg-slate-950/90 border border-amber-500/25 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-black text-amber-300 uppercase tracking-wider flex items-center gap-1.5">
                      <UploadCloud className="w-4 h-4" />
                      <span>Upload Garis Pemotong (Convert DWG → GeoJSON)</span>
                    </h4>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={uploadEpsgHint}
                      onChange={(e) => setUploadEpsgHint(e.target.value)}
                      className="flex-1 min-w-[180px] px-2.5 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-[11px] font-semibold text-slate-200"
                    >
                      {CRS_UPLOAD_OPTIONS.map(o => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </select>

                    <label className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black flex items-center gap-1.5 cursor-pointer shadow">
                      <UploadCloud className="w-3.5 h-3.5" />
                      <span>Pilih .GeoJSON Garis</span>
                      <input
                        type="file"
                        accept=".geojson,.json"
                        onChange={handleUploadCutterGeoJSON}
                        className="hidden"
                      />
                    </label>
                  </div>

                  {uploadInfoBanner && (
                    <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/20 text-[11px] text-amber-200">
                      {uploadInfoBanner}
                    </div>
                  )}

                  {uploadedLines.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setSelectedLineUids(new Set(uploadedLines.map(l => l.uid)))}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-pink-300 border border-pink-500/30 text-[11px] font-bold cursor-pointer"
                      >
                        Pilih Semua Garis ({uploadedLines.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedLineUids(new Set())}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-white/10 text-[11px] font-bold cursor-pointer"
                      >
                        Batal Pilih Garis
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setUploadedLines([]);
                          setSelectedLineUids(new Set());
                          setUploadInfoBanner(null);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-rose-300 border border-rose-500/30 text-[11px] font-bold cursor-pointer ml-auto"
                      >
                        Hapus Layer Garis
                      </button>
                    </div>
                  )}
                </div>

                {/* Selection Summary & Tolerances */}
                <div className="p-3.5 rounded-xl bg-slate-950/80 border border-white/10 space-y-3">
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="p-2.5 rounded-xl bg-slate-900 border border-emerald-500/25">
                      <div className="text-[10px] text-slate-400 font-bold uppercase">Poligon Target</div>
                      <div className="text-sm font-black text-emerald-400 mt-0.5">
                        {selectedPolyIds.size} Dipilih
                      </div>
                      <div className="text-[10px] text-slate-400 truncate">
                        {selectedPolygonsList.map(p => `No.${p.nobiddis || p.id}`).join(', ') || 'Klik poligon di peta'}
                      </div>
                    </div>

                    <div className="p-2.5 rounded-xl bg-slate-900 border border-pink-500/25">
                      <div className="text-[10px] text-slate-400 font-bold uppercase">Garis Pemotong</div>
                      <div className="text-sm font-black text-pink-400 mt-0.5">
                        {activeCutterCount} Aktif
                      </div>
                      <div className="text-[10px] text-slate-400 truncate">
                        {selectedLineUids.size} GeoJSON + {completedDrawnLines.length + (drawnLinePts.length >= 2 ? 1 : 0)} Manual
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[10px] font-bold text-slate-300 mb-1">
                        Auto-Extend Ujung Garis: <span className="text-amber-300 font-mono">{extendMeters} m</span>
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
                        Toleransi Snap ke Batas: <span className="text-amber-300 font-mono">{snapMeters} m</span>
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
                    className="w-full py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 text-xs font-black flex items-center justify-center gap-2 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shadow-lg shadow-emerald-500/20"
                  >
                    {isBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Scissors className="w-4 h-4" />}
                    <span>1. Preview Hasil Potong (PostGIS ST_Split)</span>
                  </button>
                </div>

                {/* Split Preview Pieces & Inline Attribute Editor */}
                {splitPreviewPieces.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <div>
                        <h4 className="text-xs font-black text-white">Hasil Preview ({splitPreviewPieces.length} Pecahan)</h4>
                        {splitStatsText && <p className="text-[11px] text-emerald-300">{splitStatsText}</p>}
                      </div>
                      <button
                        type="button"
                        onClick={() => setSplitPreviewPieces([])}
                        className="text-[11px] text-rose-400 hover:text-rose-300 underline cursor-pointer"
                      >
                        Batal Preview
                      </button>
                    </div>

                    <div className="space-y-2 max-h-[260px] overflow-y-auto pr-1">
                      {splitPreviewPieces.map((piece, idx) => {
                        const color = PREVIEW_PIECE_COLORS[idx % PREVIEW_PIECE_COLORS.length];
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
                            className="p-2.5 rounded-xl bg-slate-950 border border-white/15 space-y-2"
                            style={{ borderLeftWidth: 4, borderLeftColor: color }}
                          >
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="font-black text-white">
                                Pecahan #{idx + 1} <span className="text-slate-400 font-normal">(Induk PG #{piece.source_id})</span>
                              </span>
                              <span className="font-mono font-black text-emerald-400">{piece.area_m2.toFixed(2)} m²</span>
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
                      className="w-full py-2.5 rounded-xl bg-gradient-to-r from-sky-500 to-indigo-500 hover:from-sky-400 hover:to-indigo-400 text-slate-950 text-xs font-black flex items-center justify-center gap-2 cursor-pointer disabled:opacity-40 shadow-lg"
                    >
                      {isBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                      <span>2. Simpan {splitPreviewPieces.length} Pecahan ke PostGIS (Ada Backup Undo)</span>
                    </button>
                  </div>
                )}
              </>
            )}

            {/* TAB 2: MERGE & EDIT ATRIBUT */}
            {editorTab === 'MERGE_ATTR' && (
              <>
                {selectedPolygonsList.length === 0 ? (
                  <div className="p-6 text-center rounded-xl bg-slate-950 border border-white/10 text-xs text-slate-400">
                    Pilih <strong>1 poligon</strong> di peta untuk mengedit atributnya, atau pilih <strong>2+ poligon</strong> untuk menggabungkan (Merge) atau menghapus.
                  </div>
                ) : (
                  <div className="space-y-4">
                    {/* Merge Box when 2+ selected */}
                    {selectedPolygonsList.length >= 2 && (
                      <div className="p-3.5 rounded-xl bg-slate-950 border border-sky-500/35 space-y-2.5">
                        <h4 className="text-xs font-black text-sky-300 flex items-center gap-1.5">
                          <Combine className="w-4 h-4" />
                          <span>Gabung {selectedPolygonsList.length} Poligon Terpilih (ST_UnaryUnion)</span>
                        </h4>
                        <div>
                          <label className="block text-[10px] text-slate-400 mb-1">Atribut diwarisi dari poligon:</label>
                          <select
                            value={mergeInheritSourceId ?? selectedPolygonsList[0].id}
                            onChange={(e) => setMergeInheritSourceId(Number(e.target.value))}
                            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-xs text-white font-mono"
                          >
                            {selectedPolygonsList.map(p => (
                              <option key={p.id} value={p.id}>
                                PG #{p.id} — No. {p.nobiddis || '-'} ({p.namaawal || p.namafinal || 'Kosong'})
                              </option>
                            ))}
                          </select>
                        </div>
                        <button
                          type="button"
                          onClick={handleCommitMerge}
                          disabled={isBusy}
                          className="w-full py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
                        >
                          <Combine className="w-4 h-4" />
                          <span>Gabung Jadi 1 Poligon di PostGIS</span>
                        </button>
                      </div>
                    )}

                    {/* Attribute Edit Box */}
                    <div className="p-3.5 rounded-xl bg-slate-950 border border-white/15 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-black text-white">
                          Edit Atribut ({selectedPolygonsList.length} Poligon Terpilih)
                        </h4>
                        <button
                          type="button"
                          onClick={() =>
                            setAttrForm(f => ({
                              ...f,
                              DRIVEN: buildDrivenString(f.desa, f.Nama_Span, f.nobiddis),
                              NOBIDDC: /^\d+(\.\d+)?$/.test(f.nobiddis.trim()) ? f.nobiddis.trim() : f.NOBIDDC
                            }))
                          }
                          className="px-2 py-1 rounded bg-amber-500/20 border border-amber-500/35 text-amber-300 text-[10.5px] font-bold cursor-pointer"
                        >
                          Auto DRIVEN
                        </button>
                      </div>

                      <div className="grid grid-cols-2 gap-2 text-xs">
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-0.5">Desa</label>
                          <input
                            type="text"
                            value={attrForm.desa}
                            onChange={(e) => setAttrForm(f => ({ ...f, desa: e.target.value.toUpperCase() }))}
                            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-white"
                          />
                        </div>
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-0.5">Nama_Span</label>
                          <input
                            type="text"
                            value={attrForm.Nama_Span}
                            onChange={(e) => setAttrForm(f => ({ ...f, Nama_Span: e.target.value.toUpperCase() }))}
                            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-white"
                          />
                        </div>
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-0.5">nobiddis (Teks, mis. 9 / 9A)</label>
                          <input
                            type="text"
                            value={attrForm.nobiddis}
                            onChange={(e) => setAttrForm(f => ({ ...f, nobiddis: e.target.value }))}
                            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-white font-mono"
                          />
                        </div>
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-0.5">NOBIDDC (Angka)</label>
                          <input
                            type="text"
                            value={attrForm.NOBIDDC}
                            onChange={(e) => setAttrForm(f => ({ ...f, NOBIDDC: e.target.value }))}
                            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-white font-mono"
                          />
                        </div>
                      </div>

                      <div className="text-xs">
                        <label className="text-[10px] text-slate-400 block mb-0.5">DRIVEN</label>
                        <input
                          type="text"
                          value={attrForm.DRIVEN}
                          onChange={(e) => setAttrForm(f => ({ ...f, DRIVEN: e.target.value }))}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-amber-300 font-mono"
                        />
                      </div>

                      <div className="grid grid-cols-2 gap-2 text-xs">
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-0.5">Symbology</label>
                          <input
                            type="text"
                            value={attrForm.symbology}
                            onChange={(e) => setAttrForm(f => ({ ...f, symbology: e.target.value }))}
                            placeholder="1 atau BANGUNAN LANTAI 1"
                            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-white"
                          />
                        </div>
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-0.5">ROTATE</label>
                          <input
                            type="text"
                            value={attrForm.ROTATE}
                            onChange={(e) => setAttrForm(f => ({ ...f, ROTATE: e.target.value }))}
                            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-white font-mono"
                          />
                        </div>
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-0.5">namaawal</label>
                          <input
                            type="text"
                            value={attrForm.namaawal}
                            onChange={(e) => setAttrForm(f => ({ ...f, namaawal: e.target.value }))}
                            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-white"
                          />
                        </div>
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-0.5">namafinal</label>
                          <input
                            type="text"
                            value={attrForm.namafinal}
                            onChange={(e) => setAttrForm(f => ({ ...f, namafinal: e.target.value }))}
                            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-white/15 text-white"
                          />
                        </div>
                      </div>

                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={handleSaveAttrs}
                          disabled={isBusy}
                          className="flex-1 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>Simpan Atribut ke PostGIS</span>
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
              </>
            )}

            {/* TAB 3: TOOLBOX PENOMORAN KORIDOR (PYTHON REPLICA) & DRIVEN */}
            {editorTab === 'TOOLBOX_NOMOR' && (
              <div className="space-y-3">
                <div className="p-3.5 rounded-xl bg-slate-950 border border-amber-500/30 space-y-2.5">
                  <div className="flex items-start gap-2">
                    <Sparkles className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <div className="text-[11px] text-slate-300 leading-relaxed">
                      <strong className="text-amber-300">Toolbox Penomoran Koridor + Aturan BANGUNAN + DRIVEN:</strong> Mengurutkan bidang tanah sepanjang segmen titik As Tower per <code className="text-sky-300">(Nama_Span, desa)</code>; fitur dengan kata <code className="text-amber-300">BANGUNAN</code> otomatis mewarisi nomor bidang tanah overlap terluas (urut luas terbesar: <code>A/0.1, B/0.2...</code>).
                    </div>
                  </div>

                  {/* Tower Source */}
                  <div className="p-2.5 rounded-lg bg-slate-900 border border-white/10 space-y-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-300 font-bold">Sumber Titik As Tower:</span>
                      <span className="text-emerald-400 font-mono font-bold">{towerSourceInfo.points.length} titik siap</span>
                    </div>
                    <div className="text-[10.5px] text-slate-400 truncate">{towerSourceInfo.sourceLabel}</div>

                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={towerUrutField}
                        onChange={(e) => setTowerUrutField(e.target.value)}
                        className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-white/15 text-[11px] text-white"
                      >
                        <option value="__AUTO__">Field Urut: Deteksi Otomatis</option>
                        {towerSourceInfo.availableFields.map(f => (
                          <option key={f} value={f}>Field: {f}</option>
                        ))}
                      </select>

                      <label className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-300 border border-amber-500/30 text-[11px] font-bold cursor-pointer">
                        <span>Upload Tower .GeoJSON</span>
                        <input type="file" accept=".geojson,.json" onChange={handleUploadTowerGeoJSON} className="hidden" />
                      </label>
                    </div>
                  </div>

                  {/* Scope & DRIVEN option */}
                  <div className="space-y-2 text-xs">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setKoridorScopeMode('FILTER')}
                        className={`flex-1 py-1.5 rounded-lg text-[11px] font-bold border cursor-pointer ${
                          koridorScopeMode === 'FILTER'
                            ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                            : 'bg-slate-900 text-slate-400 border-white/10'
                        }`}
                      >
                        Cakupan Filter ({desaFilter === '__ALL__' ? 'Semua Desa' : desaFilter} / {spanFilter === '__ALL__' ? 'Semua Span' : spanFilter})
                      </button>
                      <button
                        type="button"
                        onClick={() => setKoridorScopeMode('ALL')}
                        className={`px-3 py-1.5 rounded-lg text-[11px] font-bold border cursor-pointer ${
                          koridorScopeMode === 'ALL'
                            ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                            : 'bg-slate-900 text-slate-400 border-white/10'
                        }`}
                      >
                        Seluruh Tabel
                      </button>
                    </div>

                    <label className="inline-flex items-center gap-2 text-xs text-slate-200 font-semibold cursor-pointer">
                      <input
                        type="checkbox"
                        checked={koridorAlsoDriven}
                        onChange={(e) => setKoridorAlsoDriven(e.target.checked)}
                        className="accent-amber-500"
                      />
                      <span>Sekalian Generate DRIVEN (<code className="text-amber-300">DESA_SPAN_NOBIDDIS</code>)</span>
                    </label>
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => handleRunKoridorToolbox(true)}
                      disabled={isBusy || towerSourceInfo.points.length < 2}
                      className="flex-1 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
                    >
                      {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
                      <span>1. Preview Penomoran</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleRunKoridorToolbox(false)}
                      disabled={isBusy || towerSourceInfo.points.length < 2}
                      className="flex-1 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>2. Terapkan ke PostGIS</span>
                    </button>
                  </div>
                </div>

                {/* Preview Changes Table */}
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
                                Semua nomor bidang &amp; DRIVEN pada cakupan ini sudah sesuai urutan koridor!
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
                        hist.reverted_at
                          ? 'bg-slate-950/40 border-white/5 opacity-60'
                          : 'bg-slate-950 border-white/15'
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
      </div>
    </div>
  );
}
