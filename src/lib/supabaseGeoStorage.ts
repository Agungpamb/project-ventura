import { doc, getDoc, setDoc, onSnapshot, deleteField } from 'firebase/firestore';
import proj4 from 'proj4';
import { db } from './firebase';
import type { SavedGeoJSONLayer } from './geojsonStorage';

export const DEFAULT_SUPABASE_URL = 'https://sdtteduepjgdrpdrhjyz.supabase.co';
export const DEFAULT_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_m8GCL35MSFJfPzhYVhvwNA_eaNFLXNs';
export const DEFAULT_BANGKINANG_SUPABASE_TABLE = 'DATA ROW BANGKINANG PETAPAHAN';

export interface SupabaseProjectGeoConfig {
  supabaseUrl: string;
  publishableKey: string;
  bidangTable?: string | null;
  jalurTable?: string | null;
  towerTable?: string | null;
  enabled: boolean;
  updatedAt?: number;
  updatedBy?: string;
}

export interface SupabasePostgisTableInfo {
  table_name: string;
  geom_column: string;
  srid: number;
  geometry_type: string;
}

const FIRESTORE_COLLECTION = 'configs';
const FIRESTORE_DOC_ID = 'supabase_geo_configs';
const LOCAL_CONFIG_KEY = 'project_ventura_supabase_geo_configs_v1';
const LOCAL_LAYER_CACHE_PREFIX = 'project_ventura_supabase_layer_cache_v1_';

function normalizeKey(projectId: string): string {
  return String(projectId || 'global').trim() || 'global';
}

function buildSupabaseHeaders(publishableKey: string): Record<string, string> {
  const cleanKey = publishableKey.trim();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: cleanKey,
  };
  // Legacy anon keys are JWTs (3 dot-separated parts); sb_publishable_* keys use apikey header directly
  if (cleanKey.startsWith('eyJ') && cleanKey.split('.').length === 3) {
    headers.Authorization = `Bearer ${cleanKey}`;
  }
  return headers;
}

function sanitizeConfig(raw: Partial<SupabaseProjectGeoConfig>): SupabaseProjectGeoConfig {
  return {
    supabaseUrl: String(raw.supabaseUrl || DEFAULT_SUPABASE_URL).trim().replace(/\/+$/, ''),
    publishableKey: String(raw.publishableKey || DEFAULT_SUPABASE_PUBLISHABLE_KEY).trim(),
    bidangTable: raw.bidangTable ? String(raw.bidangTable).trim() : null,
    jalurTable: raw.jalurTable ? String(raw.jalurTable).trim() : null,
    towerTable: raw.towerTable ? String(raw.towerTable).trim() : null,
    enabled: raw.enabled !== false,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
    updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : undefined,
  };
}

function readLocalConfigsMap(): Record<string, SupabaseProjectGeoConfig> {
  try {
    const raw = localStorage.getItem(LOCAL_CONFIG_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalConfigsMap(map: Record<string, SupabaseProjectGeoConfig>): void {
  try {
    localStorage.setItem(LOCAL_CONFIG_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function isBangkinangProjectName(projectName?: string | null): boolean {
  const upper = String(projectName || '').toUpperCase();
  return upper.includes('BANGKINANG') || upper.includes('PETAPAHAN');
}

/**
 * Resolves the effective Supabase PostGIS layer binding for a project.
 * If no explicit entry has been saved yet and the project is Bangkinang-Petapahan,
 * automatically binds to "DATA ROW BANGKINANG PETAPAHAN" so field/admin get live PostGIS out-of-the-box.
 */
export function resolveEffectiveSupabaseGeoConfig(
  projectId?: string | null,
  projectName?: string | null,
  cloudConfigs?: Record<string, SupabaseProjectGeoConfig>
): SupabaseProjectGeoConfig | null {
  if (!projectId) return null;
  const key = normalizeKey(projectId);
  const explicit = cloudConfigs?.[key] || readLocalConfigsMap()[key] || null;
  if (explicit) {
    if (!explicit.enabled) return null;
    if (!explicit.bidangTable && !explicit.jalurTable && !explicit.towerTable) return null;
    return sanitizeConfig(explicit);
  }

  if (isBangkinangProjectName(projectName)) {
    return {
      supabaseUrl: DEFAULT_SUPABASE_URL,
      publishableKey: DEFAULT_SUPABASE_PUBLISHABLE_KEY,
      bidangTable: DEFAULT_BANGKINANG_SUPABASE_TABLE,
      jalurTable: null,
      towerTable: null,
      enabled: true,
    };
  }

  return null;
}

export function subscribeAllSupabaseGeoConfigs(
  onUpdate: (byProject: Record<string, SupabaseProjectGeoConfig>) => void
): () => void {
  // Emit cached configs immediately on mount
  const initial = readLocalConfigsMap();
  if (Object.keys(initial).length > 0) {
    onUpdate(initial);
  }

  return onSnapshot(
    doc(db, FIRESTORE_COLLECTION, FIRESTORE_DOC_ID),
    (snap) => {
      if (!snap.exists()) {
        onUpdate({});
        return;
      }
      const data = snap.data() as { byProject?: Record<string, SupabaseProjectGeoConfig> };
      const rawMap = data?.byProject || {};
      const cleanMap: Record<string, SupabaseProjectGeoConfig> = {};
      Object.entries(rawMap).forEach(([k, v]) => {
        if (v && typeof v === 'object') {
          cleanMap[k] = sanitizeConfig(v);
        }
      });
      writeLocalConfigsMap(cleanMap);
      onUpdate(cleanMap);
    },
    (err) => {
      console.warn('[SupabaseGeo] Realtime configs sync error (using local cache):', err);
    }
  );
}

export async function saveSupabaseGeoConfigToCloud(
  projectId: string,
  config: SupabaseProjectGeoConfig | null
): Promise<void> {
  const key = normalizeKey(projectId);
  const local = readLocalConfigsMap();
  if (config) {
    local[key] = sanitizeConfig(config);
  } else {
    local[key] = {
      supabaseUrl: DEFAULT_SUPABASE_URL,
      publishableKey: DEFAULT_SUPABASE_PUBLISHABLE_KEY,
      bidangTable: null,
      jalurTable: null,
      towerTable: null,
      enabled: false,
      updatedAt: Date.now(),
    };
  }
  writeLocalConfigsMap(local);

  await setDoc(
    doc(db, FIRESTORE_COLLECTION, FIRESTORE_DOC_ID),
    {
      byProject: {
        [key]: config === null ? deleteField() : local[key],
      },
    },
    { merge: true }
  );
}

export function getSupabaseLayerId(projectId: string, type: 'bidang' | 'jalur' | 'tower'): string {
  const safeProj = String(projectId || 'global').replace(/[^a-zA-Z0-9_-]+/g, '_');
  return `supabase_${safeProj}_${type}`;
}

export function saveCachedSupabaseLayer(layer: SavedGeoJSONLayer): void {
  try {
    localStorage.setItem(`${LOCAL_LAYER_CACHE_PREFIX}${layer.id}`, JSON.stringify(layer));
  } catch {
    // ignore cache quota errors for very large geometries
  }
}

export function loadCachedSupabaseLayer(
  projectId: string,
  type: 'bidang' | 'jalur' | 'tower'
): SavedGeoJSONLayer | null {
  try {
    const id = getSupabaseLayerId(projectId, type);
    const raw = localStorage.getItem(`${LOCAL_LAYER_CACHE_PREFIX}${id}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedGeoJSONLayer;
    if (parsed && Array.isArray(parsed.data?.features) && parsed.data.features.length > 0) {
      const freshMapping = detectFieldMappingFromFeatures(parsed.data.features, type);
      if (freshMapping && Object.keys(freshMapping).length > 0) {
        parsed.fieldMapping = { ...(parsed.fieldMapping || {}), ...freshMapping };
      }
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Lists all readable PostGIS geometry tables exposed via public.list_postgis_layers() RPC.
 */
export async function listSupabasePostgisLayers(
  supabaseUrl: string = DEFAULT_SUPABASE_URL,
  publishableKey: string = DEFAULT_SUPABASE_PUBLISHABLE_KEY
): Promise<SupabasePostgisTableInfo[]> {
  const cleanUrl = supabaseUrl.trim().replace(/\/+$/, '');
  const resp = await fetch(`${cleanUrl}/rest/v1/rpc/list_postgis_layers`, {
    method: 'POST',
    headers: buildSupabaseHeaders(publishableKey),
    body: '{}',
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Supabase RPC list_postgis_layers gagal (${resp.status}): ${errText || resp.statusText}`);
  }
  const rows = await resp.json();
  return Array.isArray(rows) ? rows : [];
}

function detectFieldMappingFromFeatures(features: any[], type: 'bidang' | 'jalur' | 'tower'): any {
  const sampleProps = features.find((f) => f?.properties && typeof f.properties === 'object')?.properties;
  if (!sampleProps) return null;
  const keys = Object.keys(sampleProps);
  const findKey = (candidates: string[]) => {
    for (const cand of candidates) {
      const exact = keys.find((k) => k === cand);
      if (exact) return exact;
      const lower = keys.find((k) => k.toLowerCase() === cand.toLowerCase());
      if (lower) return lower;
    }
    return undefined;
  };

  if (type === 'bidang') {
    const mapping: Record<string, string> = {};
    const code = findKey(['DRIVEN', 'CODE', 'code', 'id_unik', 'kode']);
    const nobid = findKey(['nobiddis', 'nobidis', 'nobid', 'NOBIDDC', 'no_bidang', 'nib']);
    const span = findKey(['Nama_Span', 'SPAN', 'span', 'nama_span']);
    const desa = findKey(['desa', 'DESA', 'kelurahan']);
    const rotasi = findKey(['ROTATE', 'rotasi', 'rotate', 'rotation']);
    if (code) mapping.code = code;
    if (nobid) mapping.nobid = nobid;
    if (span) mapping.span = span;
    if (desa) mapping.desa = desa;
    if (rotasi) mapping.rotasi = rotasi;
    return Object.keys(mapping).length > 0 ? mapping : null;
  }

  return null;
}

/**
 * Pulls a live PostGIS table directly as WGS84 (EPSG:4326) GeoJSON FeatureCollection via Supabase RPC.
 */
export async function fetchSupabasePostgisGeoJSONLayer(params: {
  supabaseUrl?: string;
  publishableKey?: string;
  tableName: string;
  type: 'bidang' | 'jalur' | 'tower';
  projectId: string;
  desaFilter?: string | null;
  timeoutMs?: number;
}): Promise<SavedGeoJSONLayer> {
  const {
    supabaseUrl = DEFAULT_SUPABASE_URL,
    publishableKey = DEFAULT_SUPABASE_PUBLISHABLE_KEY,
    tableName,
    type,
    projectId,
    desaFilter = null,
    timeoutMs = 20000,
  } = params;

  const cleanUrl = supabaseUrl.trim().replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(`${cleanUrl}/rest/v1/rpc/get_geojson_layer`, {
      method: 'POST',
      headers: buildSupabaseHeaders(publishableKey),
      body: JSON.stringify({
        layer_name: tableName,
        desa_filter: desaFilter || null,
      }),
      signal: controller.signal,
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`Supabase PostGIS error (${resp.status}): ${errText || resp.statusText}`);
    }

    const fc = await resp.json();
    if (!fc || fc.type !== 'FeatureCollection' || !Array.isArray(fc.features)) {
      throw new Error(`Respon RPC get_geojson_layer untuk "${tableName}" bukan GeoJSON FeatureCollection yang valid.`);
    }

    const layer: SavedGeoJSONLayer = {
      id: getSupabaseLayerId(projectId, type),
      name: `[Supabase Live] ${tableName}`,
      type,
      data: fc,
      visible: true,
      isDefault: false,
      fieldMapping: detectFieldMappingFromFeatures(fc.features, type),
      projectId,
      updatedAt: new Date().toISOString(),
      source: 'supabase',
      supabaseTable: tableName,
    };

    saveCachedSupabaseLayer(layer);
    return layer;
  } finally {
    clearTimeout(timer);
  }
}

export interface PostgisEditableColumn {
  column_name: string;
  data_type: string;
  is_numeric: boolean;
}

export async function fetchPostgisEditableColumns(params: {
  supabaseUrl?: string;
  publishableKey?: string;
  tableName: string;
  timeoutMs?: number;
}): Promise<PostgisEditableColumn[]> {
  const {
    supabaseUrl = DEFAULT_SUPABASE_URL,
    publishableKey = DEFAULT_SUPABASE_PUBLISHABLE_KEY,
    tableName,
    timeoutMs = 15000,
  } = params;

  const cleanUrl = supabaseUrl.trim().replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(`${cleanUrl}/rest/v1/rpc/get_postgis_editable_columns`, {
      method: 'POST',
      headers: buildSupabaseHeaders(publishableKey),
      body: JSON.stringify({ layer_name: tableName }),
      signal: controller.signal,
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`Gagal memuat kolom PostGIS (${resp.status}): ${errText || resp.statusText}`);
    }
    const cols = await resp.json();
    return Array.isArray(cols) ? cols : [];
  } finally {
    clearTimeout(timer);
  }
}

export async function syncPostgisCustomField(params: {
  supabaseUrl?: string;
  publishableKey?: string;
  tableName: string;
  targetColumn: string;
  updates: Array<{ id: number; val: string }>;
  timeoutMs?: number;
}): Promise<{ updated_count: number; table_name?: string; target_column?: string; data_type?: string }> {
  const {
    supabaseUrl = DEFAULT_SUPABASE_URL,
    publishableKey = DEFAULT_SUPABASE_PUBLISHABLE_KEY,
    tableName,
    targetColumn,
    updates,
    timeoutMs = 20000,
  } = params;

  const cleanUrl = supabaseUrl.trim().replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(`${cleanUrl}/rest/v1/rpc/sync_postgis_custom_field`, {
      method: 'POST',
      headers: buildSupabaseHeaders(publishableKey),
      body: JSON.stringify({
        layer_name: tableName,
        target_column: targetColumn,
        updates,
      }),
      signal: controller.signal,
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`Supabase RPC sync_postgis_custom_field gagal (${resp.status}): ${errText || resp.statusText}`);
    }

    const resJson = await resp.json();
    return resJson || { updated_count: 0 };
  } finally {
    clearTimeout(timer);
  }
}

export async function syncPostgisNamaFinal(params: {
  supabaseUrl?: string;
  publishableKey?: string;
  tableName: string;
  updates: Array<{ id: number; namafinal: string }>;
  timeoutMs?: number;
}): Promise<{ updated_count: number; table_name?: string; target_column?: string }> {
  const {
    supabaseUrl = DEFAULT_SUPABASE_URL,
    publishableKey = DEFAULT_SUPABASE_PUBLISHABLE_KEY,
    tableName,
    updates,
    timeoutMs = 20000,
  } = params;

  const cleanUrl = supabaseUrl.trim().replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(`${cleanUrl}/rest/v1/rpc/sync_postgis_namafinal`, {
      method: 'POST',
      headers: buildSupabaseHeaders(publishableKey),
      body: JSON.stringify({
        layer_name: tableName,
        updates,
      }),
      signal: controller.signal,
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`Supabase RPC sync_postgis_namafinal gagal (${resp.status}): ${errText || resp.statusText}`);
    }

    const resJson = await resp.json();
    return resJson || { updated_count: 0 };
  } finally {
    clearTimeout(timer);
  }
}

export async function loadSupabaseConfigOnce(projectId: string): Promise<SupabaseProjectGeoConfig | null> {
  try {
    const snap = await getDoc(doc(db, FIRESTORE_COLLECTION, FIRESTORE_DOC_ID));
    if (!snap.exists()) return null;
    const data = snap.data() as { byProject?: Record<string, SupabaseProjectGeoConfig> };
    const key = normalizeKey(projectId);
    const raw = data?.byProject?.[key];
    return raw ? sanitizeConfig(raw) : null;
  } catch {
    return null;
  }
}

// ============================================================================
// WEB GIS EDITOR, SPLIT/MERGE POLYGON, & KORIDOR TOOLBOX RPC WRAPPERS
// ============================================================================

async function callSupabasePostgisRpc<T>(params: {
  rpcName: string;
  body: Record<string, any>;
  supabaseUrl?: string;
  publishableKey?: string;
  timeoutMs?: number;
  errorPrefix?: string;
}): Promise<T> {
  const {
    rpcName,
    body,
    supabaseUrl = DEFAULT_SUPABASE_URL,
    publishableKey = DEFAULT_SUPABASE_PUBLISHABLE_KEY,
    timeoutMs = 30000,
    errorPrefix = `Supabase RPC ${rpcName}`,
  } = params;

  const cleanUrl = supabaseUrl.trim().replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(`${cleanUrl}/rest/v1/rpc/${rpcName}`, {
      method: 'POST',
      headers: buildSupabaseHeaders(publishableKey),
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`${errorPrefix} gagal (${resp.status}): ${errText || resp.statusText}`);
    }
    return (await resp.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export interface SplitPreviewPiece {
  source_id: number;
  piece_index: number;
  area_m2: number;
  centroid_x: number;
  centroid_y: number;
  geometry_4326: any;
  parent_attrs: Record<string, any>;
}

export interface SplitPreviewResult {
  total_selected: number;
  split_parent_count: number;
  unchanged_count: number;
  pieces: SplitPreviewPiece[];
}

export async function previewSplitPostgisPolygons(params: {
  tableName: string;
  polygonIds: number[];
  cutterGeoJson: any;
  extendMeters?: number;
  snapMeters?: number;
  supabaseUrl?: string;
  publishableKey?: string;
}): Promise<SplitPreviewResult> {
  return callSupabasePostgisRpc<SplitPreviewResult>({
    rpcName: 'preview_split_postgis_polygons',
    body: {
      layer_name: params.tableName,
      polygon_ids: params.polygonIds,
      cutter_geojson: params.cutterGeoJson,
      extend_meters: params.extendMeters ?? 0.5,
      snap_meters: params.snapMeters ?? 0.25,
    },
    supabaseUrl: params.supabaseUrl,
    publishableKey: params.publishableKey,
    errorPrefix: 'Preview Split Poligon',
  });
}

export async function commitSplitPostgisPolygons(params: {
  tableName: string;
  sourceIds: number[];
  newPolygons: Array<{ geometry_4326: any; attrs: Record<string, any> }>;
  summary?: string;
  supabaseUrl?: string;
  publishableKey?: string;
}): Promise<{ history_id: number; deleted_count: number; inserted_ids: number[] }> {
  return callSupabasePostgisRpc({
    rpcName: 'commit_split_postgis_polygons',
    body: {
      layer_name: params.tableName,
      source_ids: params.sourceIds,
      new_polygons: params.newPolygons,
      summary: params.summary || null,
    },
    supabaseUrl: params.supabaseUrl,
    publishableKey: params.publishableKey,
    errorPrefix: 'Simpan Split Poligon ke PostGIS',
  });
}

export async function commitMergePostgisPolygons(params: {
  tableName: string;
  sourceIds: number[];
  mergedAttrs: Record<string, any>;
  summary?: string;
  supabaseUrl?: string;
  publishableKey?: string;
}): Promise<{ history_id: number; new_id: number; area_m2: number }> {
  return callSupabasePostgisRpc({
    rpcName: 'commit_merge_postgis_polygons',
    body: {
      layer_name: params.tableName,
      source_ids: params.sourceIds,
      merged_attrs: params.mergedAttrs,
      summary: params.summary || null,
    },
    supabaseUrl: params.supabaseUrl,
    publishableKey: params.publishableKey,
    errorPrefix: 'Gabung (Merge) Poligon PostGIS',
  });
}

export async function deletePostgisPolygons(params: {
  tableName: string;
  sourceIds: number[];
  summary?: string;
  supabaseUrl?: string;
  publishableKey?: string;
}): Promise<{ history_id: number; deleted_count: number }> {
  return callSupabasePostgisRpc({
    rpcName: 'delete_postgis_polygons',
    body: {
      layer_name: params.tableName,
      source_ids: params.sourceIds,
      summary: params.summary || null,
    },
    supabaseUrl: params.supabaseUrl,
    publishableKey: params.publishableKey,
    errorPrefix: 'Hapus Poligon PostGIS',
  });
}

export async function updatePostgisPolygonAttrs(params: {
  tableName: string;
  updates: Array<{ id: number; attrs: Record<string, any> }>;
  summary?: string;
  supabaseUrl?: string;
  publishableKey?: string;
}): Promise<{ history_id: number | null; updated_count: number }> {
  return callSupabasePostgisRpc({
    rpcName: 'update_postgis_polygon_attrs',
    body: {
      layer_name: params.tableName,
      updates: params.updates,
      summary: params.summary || null,
    },
    supabaseUrl: params.supabaseUrl,
    publishableKey: params.publishableKey,
    errorPrefix: 'Update Atribut Poligon PostGIS',
  });
}

export interface KoridorNumberingChangeItem {
  id: number;
  desa: string;
  span: string;
  is_building: boolean;
  area_m2: number;
  old_nobiddis: string | null;
  new_nobiddis: string;
  old_nobiddc: number | null;
  new_nobiddc: number;
  old_driven: string | null;
  new_driven: string | null;
}

export interface KoridorNumberingResult {
  dry_run: boolean;
  history_id: number | null;
  updated_count: number;
  land_count: number;
  building_count: number;
  unmatched_buildings_count: number;
  changes: KoridorNumberingChangeItem[];
}

export async function autoNumberPostgisKoridor(params: {
  tableName: string;
  towers: Array<{ urut: number; lng: number; lat: number }>;
  targetDesa?: string | null;
  targetSpan?: string | null;
  polygonIds?: number[] | null;
  alsoUpdateDriven?: boolean;
  dryRun?: boolean;
  supabaseUrl?: string;
  publishableKey?: string;
}): Promise<KoridorNumberingResult> {
  return callSupabasePostgisRpc<KoridorNumberingResult>({
    rpcName: 'auto_number_postgis_koridor',
    body: {
      layer_name: params.tableName,
      towers_jsonb: params.towers,
      target_desa: params.targetDesa || null,
      target_span: params.targetSpan || null,
      polygon_ids: params.polygonIds && params.polygonIds.length > 0 ? params.polygonIds : null,
      also_update_driven: params.alsoUpdateDriven ?? true,
      dry_run: params.dryRun ?? true,
    },
    supabaseUrl: params.supabaseUrl,
    publishableKey: params.publishableKey,
    timeoutMs: 45000,
    errorPrefix: 'Toolbox Penomoran Koridor',
  });
}

export interface AnnotationJoinMatchItem {
  id: number;
  desa: string;
  span: string;
  nobiddis: string;
  old_val: string | null;
  new_val: string;
  distance_m: number;
  point_count: number;
}

export interface AnnotationJoinResult {
  dry_run: boolean;
  history_id: number | null;
  target_column: string;
  matched_count: number;
  skipped_non_empty: number;
  updated_count: number;
  matches: AnnotationJoinMatchItem[];
}

export async function spatialJoinAnnotationsToPostgis(params: {
  tableName: string;
  polygonIds: number[] | null;
  annotations: Array<{ lng: number; lat: number; text: string }>;
  targetColumn?: string;
  onlyFillEmpty?: boolean;
  toleranceMeters?: number;
  joinSeparator?: string;
  dryRun?: boolean;
  supabaseUrl?: string;
  publishableKey?: string;
}): Promise<AnnotationJoinResult> {
  return callSupabasePostgisRpc<AnnotationJoinResult>({
    rpcName: 'spatial_join_annotations_to_postgis',
    body: {
      layer_name: params.tableName,
      polygon_ids: params.polygonIds && params.polygonIds.length > 0 ? params.polygonIds : null,
      annotations: params.annotations,
      target_column: params.targetColumn || 'namaawal',
      only_fill_empty: params.onlyFillEmpty ?? true,
      tolerance_meters: params.toleranceMeters ?? 1.0,
      join_separator: params.joinSeparator ?? ' ',
      dry_run: params.dryRun ?? true,
    },
    supabaseUrl: params.supabaseUrl,
    publishableKey: params.publishableKey,
    timeoutMs: 45000,
    errorPrefix: 'Spatial Join Anotasi',
  });
}

export interface PostgisEditHistoryEntry {
  history_id: number;
  created_at: string;
  layer_name: string;
  action_type: string;
  summary: string | null;
  deleted_count: number;
  inserted_count: number;
  updated_count: number;
  reverted_at: string | null;
}

export async function listPostgisEditHistory(params: {
  tableName: string;
  limit?: number;
  supabaseUrl?: string;
  publishableKey?: string;
}): Promise<PostgisEditHistoryEntry[]> {
  return callSupabasePostgisRpc<PostgisEditHistoryEntry[]>({
    rpcName: 'list_postgis_edit_history',
    body: {
      p_layer_name: params.tableName,
      p_limit: params.limit ?? 20,
    },
    supabaseUrl: params.supabaseUrl,
    publishableKey: params.publishableKey,
    errorPrefix: 'Riwayat Edit PostGIS',
  });
}

export async function undoPostgisEdit(params: {
  historyId: number;
  supabaseUrl?: string;
  publishableKey?: string;
}): Promise<{
  history_id: number;
  removed_inserted_count: number;
  restored_deleted_count: number;
  reverted_attrs_count: number;
}> {
  return callSupabasePostgisRpc({
    rpcName: 'undo_postgis_edit',
    body: {
      p_history_id: params.historyId,
    },
    supabaseUrl: params.supabaseUrl,
    publishableKey: params.publishableKey,
    errorPrefix: 'Undo Edit PostGIS',
  });
}

// Ensure Indonesian DGN95 / UTM zones are registered for client-side DWG->GeoJSON upload reprojection
function ensurePostgisEditorProj4Def(epsgRaw: string): string {
  const clean = epsgRaw.trim().toUpperCase();
  if (clean === 'EPSG:4326' || clean === 'EPSG:3857') return clean;

  if (clean === 'EPSG:23867') {
    proj4.defs(clean, '+proj=utm +zone=47 +datum=DGN95 +units=m +no_defs');
    return clean;
  }
  const utmNorth = clean.match(/^EPSG:326(\d{2})$/);
  if (utmNorth) {
    const z = parseInt(utmNorth[1], 10);
    if (z >= 1 && z <= 60) {
      proj4.defs(clean, `+proj=utm +zone=${z} +datum=WGS84 +units=m +no_defs`);
      return clean;
    }
  }
  const utmSouth = clean.match(/^EPSG:327(\d{2})$/);
  if (utmSouth) {
    const z = parseInt(utmSouth[1], 10);
    if (z >= 1 && z <= 60) {
      proj4.defs(clean, `+proj=utm +zone=${z} +south +datum=WGS84 +units=m +no_defs`);
      return clean;
    }
  }
  const dgnUtmNorth = clean.match(/^EPSG:238(6[6-9]|7\d|8[0-4])$/);
  if (dgnUtmNorth) {
    const z = 46 + (parseInt(dgnUtmNorth[1], 10) - 66);
    proj4.defs(clean, `+proj=utm +zone=${z} +datum=DGN95 +units=m +no_defs`);
    return clean;
  }
  const tm3 = clean.match(/^EPSG:238(3\d|4[0-5])$/);
  if (tm3) {
    const codeNum = parseInt(tm3[1], 10);
    const lon0 = 94.5 + (codeNum - 30) * 3;
    proj4.defs(clean, `+proj=tmerc +lat_0=0 +lon_0=${lon0} +k=0.9999 +x_0=200000 +y_0=1500000 +ellps=WGS84 +units=m +no_defs`);
    return clean;
  }
  return clean;
}

/**
 * Reprojects an uploaded GeoJSON (e.g. DWG->GeoJSON exported in UTM 23867/32647 or TM-3) to WGS84 (EPSG:4326)
 * so it can render on Leaflet and split PostGIS polygons reliably.
 */
export function normalizeUploadedGeoJSONToWgs84(
  rawGeo: any,
  sourceEpsgOverride?: string
): { geojson: any; detectedEpsg: string; reprojected: boolean } {
  const sampleCoord = ((): [number, number] | null => {
    const scanCoords = (c: any): [number, number] | null => {
      if (!Array.isArray(c)) return null;
      if (typeof c[0] === 'number' && typeof c[1] === 'number') return [c[0], c[1]];
      for (const item of c) {
        const res = scanCoords(item);
        if (res) return res;
      }
      return null;
    };
    const feats = rawGeo?.type === 'FeatureCollection' ? rawGeo.features : [rawGeo];
    for (const f of feats || []) {
      const g = f?.geometry || f;
      const found = scanCoords(g?.coordinates);
      if (found) return found;
    }
    return null;
  })();

  const crsName = String(rawGeo?.crs?.properties?.name || '').trim();
  const crsEpsgMatch = crsName.match(/(\d{4,5})$/);
  let detectedEpsg = (sourceEpsgOverride || '').trim().toUpperCase();

  if (!detectedEpsg && crsEpsgMatch) {
    detectedEpsg = `EPSG:${crsEpsgMatch[1]}`;
  }
  if (!detectedEpsg && sampleCoord) {
    const [sx, sy] = sampleCoord;
    if (Math.abs(sx) <= 180 && Math.abs(sy) <= 90) {
      detectedEpsg = 'EPSG:4326';
    } else if (sx > 600000 && sx < 900000 && sy > 0 && sy < 150000) {
      detectedEpsg = 'EPSG:23867';
    } else if (sy > 8000000) {
      detectedEpsg = 'EPSG:32749';
    } else {
      detectedEpsg = 'EPSG:32647';
    }
  }
  if (!detectedEpsg) detectedEpsg = 'EPSG:4326';

  const isWgs84 = detectedEpsg === 'EPSG:4326' && (!sampleCoord || (Math.abs(sampleCoord[0]) <= 180 && Math.abs(sampleCoord[1]) <= 90));
  if (isWgs84) {
    return { geojson: rawGeo, detectedEpsg: 'EPSG:4326', reprojected: false };
  }

  const defCode = ensurePostgisEditorProj4Def(detectedEpsg);
  const transformCoord = (c: any): any => {
    if (!Array.isArray(c)) return c;
    if (typeof c[0] === 'number' && typeof c[1] === 'number') {
      const [lng, lat] = proj4(defCode, 'EPSG:4326', [c[0], c[1]]);
      return [Number(lng.toFixed(7)), Number(lat.toFixed(7))];
    }
    return c.map(transformCoord);
  };

  const transformGeometry = (g: any): any => {
    if (!g || typeof g !== 'object') return g;
    if (g.type === 'GeometryCollection' && Array.isArray(g.geometries)) {
      return { ...g, geometries: g.geometries.map(transformGeometry) };
    }
    if (g.coordinates) {
      return { ...g, coordinates: transformCoord(g.coordinates) };
    }
    return g;
  };

  const out = { ...rawGeo };
  if (out.type === 'FeatureCollection' && Array.isArray(out.features)) {
    out.features = out.features.map((f: any) => ({
      ...f,
      geometry: transformGeometry(f.geometry),
    }));
  } else if (out.type === 'Feature') {
    out.geometry = transformGeometry(out.geometry);
  } else {
    return { geojson: transformGeometry(out), detectedEpsg, reprojected: true };
  }
  delete out.crs;
  return { geojson: out, detectedEpsg, reprojected: true };
}

export interface FeatureSymbologyFlags {
  isRoad: boolean;
  isWater: boolean;
  isBatasDesa: boolean;
  isBuilding1: boolean;
  isBuilding2: boolean;
}

const SYMBOLOGY_CLASS_KEYS = new Set([
  'symbology', 'symbologi', 'simbologi',
  'penutup_lahan', 'penutup', 'landuse', 'land_use',
  'obyek', 'objek', 'jenis_obyek', 'jenis_objek',
  'kategori', 'category', 'kelas', 'class',
  'layer', 'type', 'tipe', 'jenis', 'jenisbang'
]);

const SYMBOLOGY_NAME_KEYS = new Set([
  'namaawal', 'namafinal', 'nama', 'name', 'pemilik', 'owner'
]);

const ROAD_CLASS_RE = /\b(jalan|jln|road|gang|akses|street|sarana_jalan|sarana_jln)\b/i;
const WATER_CLASS_RE = /\b(sungai|kali|saluran|air|river|stream|drainase|parit|rawa|danau|badan_air|badan_sungai|irigasi)\b/i;
const BATAS_DESA_CLASS_RE = /\bbatas[\s_-]?desa\b/i;
const BUILDING_CLASS_RE = /\b(bangunan|building|rumah|pondok|gudang|kios|warung|ruko)\b/i;
const BUILDING2_CLASS_RE = /\b(lantai[\s_-]?2|lt\.?[\s_-]?2|2[\s_-]?lantai|tingkat)\b/i;

/**
 * Classifies GeoJSON feature symbology strictly from symbology/classification/owner-name attributes
 * (ignoring desa, DRIVEN, KECAMATAN, KABUPATEN, and boundary strings like Bts_Utara).
 */
export function classifyFeatureSymbology(
  props: Record<string, any> | null | undefined,
  opts?: {
    isTowerOrJalur?: boolean;
    isBatasDesaLayer?: boolean;
    isBuildingLayer?: boolean;
  }
): FeatureSymbologyFlags {
  const classParts: string[] = [];
  const nameParts: string[] = [];

  if (props && typeof props === 'object') {
    for (const [rawKey, rawVal] of Object.entries(props)) {
      if (rawVal === undefined || rawVal === null) continue;
      const valStr = String(rawVal).trim();
      if (!valStr) continue;
      const keyLower = rawKey.toLowerCase();
      if (SYMBOLOGY_CLASS_KEYS.has(keyLower)) {
        classParts.push(valStr);
      } else if (SYMBOLOGY_NAME_KEYS.has(keyLower)) {
        nameParts.push(valStr);
      }
    }
  }

  const classText = classParts.join(' ');
  const nameText = nameParts.join(' ');

  const isBatasDesa = Boolean(opts?.isBatasDesaLayer) || BATAS_DESA_CLASS_RE.test(classText);
  const hasBuildingClass = !opts?.isTowerOrJalur && (Boolean(opts?.isBuildingLayer) || BUILDING_CLASS_RE.test(classText));
  const isBuilding2 = hasBuildingClass && BUILDING2_CLASS_RE.test(classText);
  const isBuilding1 = hasBuildingClass && !isBuilding2;

  let isRoad = false;
  let isWater = false;

  if (!opts?.isTowerOrJalur && !isBatasDesa && !isBuilding1 && !isBuilding2) {
    // Explicit symbology/classification attribute takes precedence over owner/object name
    if (WATER_CLASS_RE.test(classText)) {
      isWater = true;
    } else if (ROAD_CLASS_RE.test(classText)) {
      isRoad = true;
    } else if (ROAD_CLASS_RE.test(nameText)) {
      isRoad = true;
    } else if (WATER_CLASS_RE.test(nameText)) {
      isWater = true;
    }
  }

  return { isRoad, isWater, isBatasDesa, isBuilding1, isBuilding2 };
}
