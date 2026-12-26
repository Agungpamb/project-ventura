import { doc, getDoc, setDoc, onSnapshot, deleteField } from 'firebase/firestore';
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
