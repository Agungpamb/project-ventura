import { db } from './firebase';
import { doc, getDoc, setDoc, deleteDoc, collection, getDocs } from 'firebase/firestore';

export interface SavedGeoJSONLayer {
  id: string;
  name: string;
  type: 'bidang' | 'jalur' | 'tower';
  data: any;
  visible?: boolean;
  isDefault?: boolean;
  fieldMapping?: any;
  projectId?: string;
  createdAt?: string;
  updatedAt?: string;
  chunked?: boolean;
  totalChunks?: number;
  chunkStorage?: 'inline' | 'sibling' | 'subcollection';
  driveFileId?: string | null;
  driveFolderId?: string | null;
  driveModifiedTime?: string | null;
  source?: 'drive' | 'upload' | 'deployed' | 'supabase';
  supabaseTable?: string | null;
}

/**
 * Returns true if a Firestore document inside `geojson_layers` is a sibling chunk doc
 * (stored at `geojson_layers/{parentLayerId}__chunk_{i}` so large GeoJSONs never depend
 * on subcollection security rules).
 */
export function isGeoJSONChunkDoc(docSnap: any): boolean {
  const id = typeof docSnap?.id === 'string' ? docSnap.id : '';
  if (id.includes('__chunk_')) return true;
  try {
    const data = typeof docSnap?.data === 'function' ? docSnap.data() : docSnap;
    return Boolean(data?.isChunkDoc === true);
  } catch {
    return false;
  }
}

/**
 * Generates a deterministic Firestore document ID for a Drive-synced GeoJSON layer
 * so repeated syncs overwrite the same layer instead of creating duplicates.
 */
export function getDriveLayerDocId(projectId: string, type: 'bidang' | 'jalur' | 'tower'): string {
  const safeProj = (projectId || 'global').replace(/[^a-zA-Z0-9_-]+/g, '_');
  return `drive_${safeProj}_${type}`;
}

/**
 * Removes a layer from localStorage cache cleanly.
 */
export function removeLayerFromLocalStorage(id: string): void {
  try {
    const localGeoJSONs = JSON.parse(localStorage.getItem('local_geojson_layers') || '[]');
    const filtered = localGeoJSONs.filter((l: any) => l.id !== id);
    localStorage.setItem('local_geojson_layers', JSON.stringify(filtered));
  } catch (e) {
    console.warn('Failed removing layer from localStorage:', e);
  }
}

/**
 * Safely saves a layer to localStorage without throwing QuotaExceededError
 */
export function saveLayerToLocalStorage(layer: SavedGeoJSONLayer): void {
  try {
    const localGeoJSONs = JSON.parse(localStorage.getItem('local_geojson_layers') || '[]');
    const filtered = localGeoJSONs.filter((l: any) => l.id !== layer.id);
    
    // Test payload size
    const payloadString = JSON.stringify([...filtered, layer]);
    if (payloadString.length < 4000000) { // ~4MB threshold for localStorage safety
      filtered.push(layer);
      localStorage.setItem('local_geojson_layers', JSON.stringify(filtered));
    } else {
      // Store lightweight version without full feature dump in localStorage
      const lightweightLayer = {
        ...layer,
        data: {
          type: layer.data?.type || 'FeatureCollection',
          features: layer.data?.features ? layer.data.features.slice(0, 50) : []
        }
      };
      filtered.push(lightweightLayer);
      localStorage.setItem('local_geojson_layers', JSON.stringify(filtered));
    }
  } catch (e) {
    console.warn('LocalStorage quota exceeded or unavailable, skipping local cache update:', e);
  }
}

/**
 * Computes UTF-8 byte length of a string (for accurate Firestore 1MB document limit checks).
 */
function getUtf8ByteLength(str: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str).length;
  }
  return str.length * 2;
}

/**
 * Splits GeoJSON features into JSON-serialized chunks guaranteed to stay well under Firestore's 1MB doc limit.
 */
function buildFeatureJsonChunks(features: any[], maxChunkBytes: number = 450000): string[] {
  const chunks: string[] = [];
  let currentBatch: any[] = [];
  let currentBytes = 2; // "[]"

  for (const feat of features) {
    const featStr = JSON.stringify(feat);
    const featBytes = getUtf8ByteLength(featStr) + 1; // +1 for comma

    if (currentBatch.length > 0 && currentBytes + featBytes > maxChunkBytes) {
      chunks.push(JSON.stringify(currentBatch));
      currentBatch = [feat];
      currentBytes = 2 + featBytes;
    } else {
      currentBatch.push(feat);
      currentBytes += featBytes;
    }
  }

  if (currentBatch.length > 0) {
    chunks.push(JSON.stringify(currentBatch));
  }

  return chunks;
}

/**
 * Saves a GeoJSON layer to Firestore.
 * Serializes GeoJSON payloads as JSON strings (`dataJson` / `featuresJson`) because Cloud Firestore
 * does not support nested arrays (which GeoJSON LineString/Polygon/MultiPolygon coordinates require).
 * Automatically chunks large feature collections (>= 650KB) into top-level sibling documents
 * (`geojson_layers/{id}__chunk_{i}`) so it works reliably with top-level `geojson_layers/{layerId}`
 * Firestore security rules without requiring subcollection `/chunks` rules.
 */
export async function saveGeoJSONLayerToFirestore(layer: SavedGeoJSONLayer): Promise<void> {
  const {
    id,
    name,
    type,
    data,
    visible = true,
    isDefault = false,
    fieldMapping = null,
    projectId = 'global',
    driveFileId = null,
    driveFolderId = null,
    driveModifiedTime = null,
    source = 'upload'
  } = layer;

  const nowIso = new Date().toISOString();
  const docRef = doc(db, 'geojson_layers', id);
  const safeData = data && typeof data === 'object' ? data : { type: 'FeatureCollection', features: [] };
  const dataString = JSON.stringify(safeData);
  const totalBytes = getUtf8ByteLength(dataString);

  // Check previous chunk count (if any) so we can clean up stale sibling chunk docs cleanly
  let prevTotalChunks = 0;
  try {
    const prevSnap = await getDoc(docRef);
    if (prevSnap.exists()) {
      const prevData = prevSnap.data();
      if (typeof prevData?.totalChunks === 'number' && prevData.totalChunks > 0) {
        prevTotalChunks = prevData.totalChunks;
      }
    }
  } catch {
    // Ignore read failure before write
  }

  const cleanupStaleSiblingChunks = async (keepCount: number) => {
    const deletePromises: Promise<void>[] = [];
    for (let i = keepCount; i < prevTotalChunks; i++) {
      deletePromises.push(
        deleteDoc(doc(db, 'geojson_layers', `${id}__chunk_${i}`)).catch(() => undefined)
      );
    }
    if (deletePromises.length > 0) {
      await Promise.all(deletePromises);
    }
  };

  // Best-effort cleanup of legacy subcollection chunks (silently ignored if subcollection rules are not deployed)
  const cleanupLegacySubcollectionChunks = async () => {
    try {
      const existingChunks = await getDocs(collection(docRef, 'chunks'));
      const deletePromises: Promise<void>[] = [];
      existingChunks.forEach(cSnap => {
        deletePromises.push(deleteDoc(cSnap.ref));
      });
      if (deletePromises.length > 0) {
        await Promise.all(deletePromises);
      }
    } catch {
      // Ignore if chunks subcollection does not exist or subcollection rule is not published
    }
  };

  // Under 650KB: Save directly in single document as JSON string (avoids Firestore nested array error)
  if (totalBytes < 650000) {
    await cleanupStaleSiblingChunks(0);
    await cleanupLegacySubcollectionChunks();
    await setDoc(docRef, {
      name,
      type,
      dataJson: dataString,
      data: null,
      visible,
      isDefault,
      fieldMapping,
      projectId,
      driveFileId,
      driveFolderId,
      driveModifiedTime,
      source,
      createdAt: layer.createdAt || nowIso,
      updatedAt: layer.updatedAt || nowIso,
      chunked: false,
      chunkStorage: 'inline',
      totalChunks: 0,
      totalFeatures: Array.isArray(safeData.features) ? safeData.features.length : 0
    });
    return;
  }

  // Large GeoJSON (>= 650KB): Chunk features array across top-level sibling documents as JSON strings
  // (`geojson_layers/{id}__chunk_{i}` — avoids subcollection permission errors)
  const features = Array.isArray(safeData.features) ? safeData.features : [];
  const featureJsonChunks = buildFeatureJsonChunks(features, 450000);

  // 1. Write sibling chunks first so any snapshot listener reading the parent doc immediately sees complete chunks
  for (let i = 0; i < featureJsonChunks.length; i++) {
    const chunkRef = doc(db, 'geojson_layers', `${id}__chunk_${i}`);
    await setDoc(chunkRef, {
      isChunkDoc: true,
      parentLayerId: id,
      projectId,
      chunkIndex: i,
      featuresJson: featureJsonChunks[i],
      updatedAt: nowIso
    });
  }

  // 2. Remove any leftover sibling/legacy chunks from an older larger version
  await cleanupStaleSiblingChunks(featureJsonChunks.length);
  await cleanupLegacySubcollectionChunks();

  // 3. Save metadata document in root collection (triggers realtime onSnapshot for all roles)
  const { features: _omitFeatures, ...metaWithoutFeatures } = safeData;
  await setDoc(docRef, {
    name,
    type,
    dataJson: JSON.stringify({ ...metaWithoutFeatures, type: safeData.type || 'FeatureCollection', features: [] }),
    data: null,
    visible,
    isDefault,
    fieldMapping,
    projectId,
    driveFileId,
    driveFolderId,
    driveModifiedTime,
    source,
    createdAt: layer.createdAt || nowIso,
    updatedAt: layer.updatedAt || nowIso,
    chunked: true,
    chunkStorage: 'sibling',
    totalChunks: featureJsonChunks.length,
    totalFeatures: features.length
  });
}

function parseChunkFeaturesPayload(cData: any, chunkLabel: string, layerId: string): any[] {
  if (!cData) return [];
  if (typeof cData.featuresJson === 'string' && cData.featuresJson.trim()) {
    try {
      const parsed = JSON.parse(cData.featuresJson);
      if (Array.isArray(parsed)) return parsed;
    } catch (e) {
      console.warn(`Gagal parsing chunk ${chunkLabel} dari ${layerId}:`, e);
    }
  } else if (Array.isArray(cData.features)) {
    return cData.features;
  }
  return [];
}

/**
 * Reconstructs a full layer from a Firestore doc snapshot (assembling sibling or legacy subcollection chunks if needed).
 * Supports both JSON-stringified payloads (`dataJson`/`featuresJson`) and legacy object payloads.
 */
export async function loadGeoJSONLayerDoc(
  docSnap: any,
  siblingChunkMap?: Map<string, any>
): Promise<SavedGeoJSONLayer> {
  const item = docSnap.data();
  const layerId = docSnap.id;

  let layerData: any = item.data;
  if (typeof item.dataJson === 'string' && item.dataJson.trim()) {
    try {
      layerData = JSON.parse(item.dataJson);
    } catch (parseErr) {
      console.warn(`Gagal parsing dataJson GeoJSON ${layerId}:`, parseErr);
    }
  }

  // Reconstruct chunked features (prefers sibling chunk docs; falls back to legacy subcollection chunks)
  if (item.chunked && item.totalChunks > 0) {
    try {
      const chunkDocs: { index: number; features: any[] }[] = [];

      // 1. Try top-level sibling chunks first (`geojson_layers/{layerId}__chunk_{i}`)
      const siblingPromises: Promise<{ index: number; features: any[] } | null>[] = [];
      for (let i = 0; i < item.totalChunks; i++) {
        const chunkDocId = `${layerId}__chunk_${i}`;
        const cachedSnap = siblingChunkMap?.get(chunkDocId);
        if (cachedSnap) {
          const cData = typeof cachedSnap.data === 'function' ? cachedSnap.data() : cachedSnap;
          siblingPromises.push(
            Promise.resolve({
              index: cData?.chunkIndex ?? i,
              features: parseChunkFeaturesPayload(cData, chunkDocId, layerId)
            })
          );
        } else if (item.chunkStorage !== 'subcollection') {
          siblingPromises.push(
            getDoc(doc(db, 'geojson_layers', chunkDocId))
              .then(cSnap => {
                if (!cSnap.exists()) return null;
                const cData = cSnap.data();
                return {
                  index: cData?.chunkIndex ?? i,
                  features: parseChunkFeaturesPayload(cData, chunkDocId, layerId)
                };
              })
              .catch(() => null)
          );
        }
      }

      const siblingResults = (await Promise.all(siblingPromises)).filter(
        (r): r is { index: number; features: any[] } => r !== null
      );

      if (siblingResults.length > 0) {
        chunkDocs.push(...siblingResults);
      } else {
        // 2. Fallback to legacy subcollection (`geojson_layers/{layerId}/chunks`) for older saved layers
        const chunksSnap = await getDocs(collection(doc(db, 'geojson_layers', layerId), 'chunks'));
        chunksSnap.forEach(cSnap => {
          const cData = cSnap.data();
          chunkDocs.push({
            index: cData.chunkIndex ?? 0,
            features: parseChunkFeaturesPayload(cData, cSnap.id, layerId)
          });
        });
      }

      chunkDocs.sort((a, b) => a.index - b.index);
      const allFeatures = chunkDocs.flatMap(c => c.features);

      layerData = {
        ...(layerData && typeof layerData === 'object' ? layerData : {}),
        type: layerData?.type || 'FeatureCollection',
        features: allFeatures
      };
    } catch (err) {
      console.warn(`Gagal memuat chunk GeoJSON ${layerId}:`, err);
    }
  }

  return {
    id: layerId,
    name: item.name || '',
    type: item.type || 'bidang',
    data: layerData,
    visible: item.visible !== undefined ? item.visible : true,
    isDefault: item.isDefault || false,
    fieldMapping: item.fieldMapping || null,
    projectId: item.projectId || 'global',
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    chunked: item.chunked,
    chunkStorage: item.chunkStorage,
    totalChunks: item.totalChunks,
    driveFileId: item.driveFileId || null,
    driveFolderId: item.driveFolderId || null,
    driveModifiedTime: item.driveModifiedTime || null,
    source: item.source || (item.isDefault ? 'deployed' : 'upload')
  };
}

/**
 * Loads all parent GeoJSON layers from a Firestore `geojson_layers` collection snapshot,
 * automatically indexing sibling chunk documents in-memory so reconstruction requires ZERO extra reads.
 */
export async function loadGeoJSONLayersFromSnapshotDocs(snapshotDocs: any[]): Promise<SavedGeoJSONLayer[]> {
  const siblingChunkMap = new Map<string, any>();
  const parentDocs: any[] = [];

  for (const d of snapshotDocs) {
    if (isGeoJSONChunkDoc(d)) {
      siblingChunkMap.set(d.id, d);
    } else {
      parentDocs.push(d);
    }
  }

  const layers = await Promise.all(
    parentDocs.map(docSnap => loadGeoJSONLayerDoc(docSnap, siblingChunkMap).catch(() => null))
  );
  return layers.filter((l): l is SavedGeoJSONLayer => l !== null);
}

/**
 * Deletes a GeoJSON layer along with both sibling chunks and any legacy chunk subcollection.
 */
export async function deleteGeoJSONLayerFromFirestore(id: string, isChunked?: boolean): Promise<void> {
  let totalChunks = 0;
  try {
    const parentSnap = await getDoc(doc(db, 'geojson_layers', id));
    if (parentSnap.exists()) {
      const pData = parentSnap.data();
      if (typeof pData?.totalChunks === 'number') {
        totalChunks = pData.totalChunks;
      }
    }
  } catch {}

  // Delete top-level sibling chunks
  if (totalChunks > 0 || isChunked) {
    const maxCount = Math.max(totalChunks, 20);
    const siblingDeletes: Promise<void>[] = [];
    for (let i = 0; i < maxCount; i++) {
      if (totalChunks > 0 && i >= totalChunks) break;
      siblingDeletes.push(
        deleteDoc(doc(db, 'geojson_layers', `${id}__chunk_${i}`)).catch(() => undefined)
      );
    }
    if (siblingDeletes.length > 0) {
      await Promise.all(siblingDeletes);
    }
  }

  // Best-effort cleanup of legacy subcollection chunks
  try {
    const chunksSnap = await getDocs(collection(doc(db, 'geojson_layers', id), 'chunks'));
    const deletePromises: Promise<void>[] = [];
    chunksSnap.forEach(cSnap => {
      deletePromises.push(deleteDoc(cSnap.ref));
    });
    if (deletePromises.length > 0) {
      await Promise.all(deletePromises);
    }
  } catch {}

  await deleteDoc(doc(db, 'geojson_layers', id));
}

export const DEPLOYED_GEOJSON_CONFIGS = [
  {
    id: 'deployed_bidang_warga',
    name: 'KOMPENSASI ROW 150 kV JELOK - SANGGARAHAN (Bidang Warga)',
    type: 'bidang' as const,
    candidates: [
      '/geojson/KOMPENSASI ROW 150 kV JELOK - SANGGARAHAN_BIDANG_WARGA.geojson',
      '/geojson/bidang_warga.geojson',
      '/geojson/bidang_tanah.geojson',
      '/geojson/bidang.geojson'
    ]
  },
  {
    id: 'deployed_jalur_utuh',
    name: 'KOMPENSASI ROW 150 kV JELOK - SANGGARAHAN (Jalur Utuh)',
    type: 'jalur' as const,
    candidates: [
      '/geojson/KOMPENSASI ROW 150 kV JELOK - SANGGARAHAN_JALUR_UTUH.geojson',
      '/geojson/jalur_utuh.geojson',
      '/geojson/jalur.geojson'
    ]
  },
  {
    id: 'deployed_tapak_tower',
    name: 'KOMPENSASI ROW 150 kV JELOK - SANGGARAHAN (Tapak Tower)',
    type: 'tower' as const,
    candidates: [
      '/geojson/KOMPENSASI ROW 150 kV JELOK - SANGGARAHAN_TAPAK_TOWER.geojson',
      '/geojson/tapak_tower.geojson',
      '/geojson/tower.geojson'
    ]
  }
];

/**
 * Fetches default deployed GeoJSON files from /public/geojson/
 */
export async function loadDeployedDefaultGeoJSONs(): Promise<SavedGeoJSONLayer[]> {
  const results: SavedGeoJSONLayer[] = [];

  for (const config of DEPLOYED_GEOJSON_CONFIGS) {
    for (const path of config.candidates) {
      try {
        const res = await fetch(encodeURI(path));
        if (res.ok) {
          const contentType = res.headers.get('content-type') || '';
          if (contentType.includes('html')) continue; // Skip HTML fallback page

          const data = await res.json();
          if (data && (data.type === 'FeatureCollection' || Array.isArray(data.features))) {
            results.push({
              id: config.id,
              name: config.name,
              type: config.type,
              data: data,
              visible: true,
              isDefault: true,
              fieldMapping: null,
              projectId: 'proj-1'
            });
            break;
          }
        }
      } catch (err) {
        // Try next candidate path
      }
    }
  }

  return results;
}

