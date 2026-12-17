/**
 * Admin Recovery Engine:
 * 1. Detects duplicate/shared DRIVE_FOLDER_ID across LandRecords in the database.
 * 2. Scans any target folder (or Desa/Span scope) recursively to spot files belonging to other parcels/owners.
 * 3. Provisions brand-new Drive folders + unique DRIVE_FOLDER_IDs for conflicting parcels and
 *    moves misplaced files cleanly without re-uploading or deleting anything.
 */

import { type LandRecord, computeQcAwalProgress } from '../types';
import { getRecordUniqueKey, parseNobid } from './parcelManagement';
import { extractDriveFileIdFromLink } from './ktpOcr';
import {
  buildSanitizedFileName,
  buildSanitizedParcelFolderName,
  collectClaimedDriveFolderIds,
  consolidateAndResolveDesaSpanHierarchy,
  createNewDriveFolder,
  extractDriveFolderId,
  fetchWithTimeout,
  findOrCreateFolder,
  getCategoryForDocType,
  MAIN_FOLDER_NAME,
  PARCEL_ARCHIVE_SUBFOLDER,
  PARCEL_SUBFOLDERS,
  renameFolderInDrive,
  sanitizeTextForDrive,
  type ParcelSubfolderCategory
} from './googleApi';
import {
  listDirectChildrenOfDriveFolder,
  moveAndRenameDriveFile,
  REVERSE_DRIVE_SLOT_OPTIONS,
  SLOT_OPTION_BY_FIELD
} from './reverseDriveSync';

export type RecoverySlotField = keyof LandRecord | 'FORM_INVENT' | '';

export interface DuplicateFolderIdGroup {
  folderId: string;
  records: LandRecord[];
}

export interface FolderFileInspectionItem {
  fileId: string;
  name: string;
  mimeType: string;
  size: number;
  webViewLink: string;
  thumbnailLink?: string;
  currentParentId: string;
  currentSubfolderName: string;
  isArchived: boolean;
  /** Detected owner record key based on DB links & sanitized filename */
  detectedRecordKey: string;
  /** Selected destination record key (user-editable before execution) */
  targetRecordKey: string;
  /** Selected document slot (used for subfolder placement, DB link attach, and optional rename) */
  selectedSlot: RecoverySlotField;
  /** Whether user wants to move this file out to targetRecordKey's folder */
  shouldMove: boolean;
  matchStatus: 'MATCH_PRIMARY' | 'FOREIGN_PARCEL' | 'UNIDENTIFIED';
  matchReason: string;
}

export interface FolderRecoveryGroup {
  folderId: string;
  folderName: string;
  parentSpanId: string;
  /** Records in DB currently pointing to this exact folderId (length > 1 means DB ID collision!) */
  sharingRecords: LandRecord[];
  /** Candidate records (sharingRecords + same Desa/Span neighbors + matched foreign records) */
  candidateRecords: LandRecord[];
  /** Record that keeps this existing folderId; all other sharingRecords will get NEW folder IDs */
  primaryRecordKey: string;
  /** All keys within sharingRecords (besides primaryRecordKey) that should receive new folders & IDs */
  recordsNeedingNewFolderKeys: string[];
  hasDuplicateDbId: boolean;
  foreignFileCount: number;
  totalFilesCount: number;
  files: FolderFileInspectionItem[];
}

export interface RecoveryExecutionResult {
  updatedFullRecords: LandRecord[];
  newFoldersCreated: number;
  renamedFoldersCount: number;
  filesMovedCount: number;
  linksUpdatedCount: number;
  failedActions: string[];
}

const GENERIC_NAME_WORDS = new Set([
  'BAPAK', 'BPK', 'IBU', 'HJ', 'BIN', 'BINTI', 'ALM', 'ALMARHUM',
  'DAN', 'SERTA', 'CS', 'DKI', 'DESA', 'SPAN', 'PEMILIK', 'LAHAN', 'TANAH'
]);

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Zero-API instant scan across all records to detect duplicate/shared DRIVE_FOLDER_ID values.
 */
export function findDuplicateDriveFolderIdGroups(allRecords: LandRecord[]): DuplicateFolderIdGroup[] {
  const byFolderId = new Map<string, LandRecord[]>();

  for (const r of allRecords) {
    const raw = (r.DRIVE_FOLDER_ID || '').trim();
    if (!raw) continue;
    const id = extractDriveFolderId(raw);
    if (!id) continue;
    const list = byFolderId.get(id) || [];
    list.push(r);
    byFolderId.set(id, list);
  }

  const groups: DuplicateFolderIdGroup[] = [];
  byFolderId.forEach((recs, folderId) => {
    if (recs.length > 1) {
      const sorted = [...recs].sort((a, b) => {
        const na = parseNobid(a.NOBID).num;
        const nb = parseNobid(b.NOBID).num;
        if (na !== nb) return na - nb;
        return (a.CODE || '').localeCompare(b.CODE || '');
      });
      groups.push({ folderId, records: sorted });
    }
  });

  return groups;
}

/**
 * Recursively lists every non-folder file inside a parcel Drive folder, preserving subfolder context.
 */
async function listAllFilesInFolderTree(
  accessToken: string,
  rootFolderId: string,
  maxDepth: number = 4
): Promise<Array<{
  fileId: string;
  name: string;
  mimeType: string;
  size: number;
  webViewLink: string;
  thumbnailLink?: string;
  currentParentId: string;
  currentSubfolderName: string;
  isArchived: boolean;
}>> {
  const collected: Array<{
    fileId: string;
    name: string;
    mimeType: string;
    size: number;
    webViewLink: string;
    thumbnailLink?: string;
    currentParentId: string;
    currentSubfolderName: string;
    isArchived: boolean;
  }> = [];

  const queue: Array<{ id: string; pathLabel: string; archived: boolean; depth: number }> = [
    { id: rootFolderId, pathLabel: 'Folder Utama', archived: false, depth: 0 }
  ];
  const visited = new Set<string>([rootFolderId]);

  while (queue.length > 0) {
    const current = queue.shift()!;
    const children = await listDirectChildrenOfDriveFolder(accessToken, current.id);

    for (const ch of children) {
      if (ch.mimeType === 'application/vnd.google-apps.folder') {
        if (current.depth < maxDepth && !visited.has(ch.id)) {
          visited.add(ch.id);
          const isArch =
            current.archived ||
            ch.name.trim().toLowerCase() === PARCEL_ARCHIVE_SUBFOLDER.toLowerCase() ||
            /\b(arsip|archive)\b/i.test(ch.name);
          queue.push({
            id: ch.id,
            pathLabel: current.depth === 0 ? ch.name : `${current.pathLabel} / ${ch.name}`,
            archived: isArch,
            depth: current.depth + 1
          });
        }
      } else {
        collected.push({
          fileId: ch.id,
          name: ch.name,
          mimeType: ch.mimeType || 'application/octet-stream',
          size: Number(ch.size || 0),
          webViewLink: ch.webViewLink || `https://drive.google.com/file/d/${ch.id}/view`,
          thumbnailLink: ch.thumbnailLink,
          currentParentId: current.id,
          currentSubfolderName: current.pathLabel,
          isArchived: current.archived
        });
      }
    }
  }

  return collected;
}

function inferSlotFromFileNameAndSubfolder(fileName: string, subfolderName: string): RecoverySlotField {
  const upper = sanitizeTextForDrive(fileName.replace(/\.[^.]+$/, ''));
  const subLower = (subfolderName || '').toLowerCase();

  if (upper.startsWith('FORM_INVENT') || upper.includes('FORM_INVENT') || subLower.includes('form invent')) {
    return 'FORM_INVENT';
  }
  if (/\bKTP\b/.test(upper.replace(/_/g, ' ')) || upper.startsWith('KTP_')) return 'LINK_KTP';
  if (/\bKK\b/.test(upper.replace(/_/g, ' ')) || upper.startsWith('KK_') || upper.includes('KARTU_KELUARGA')) return 'LINK_KK';
  if (upper.startsWith('ALAS_HAK') || /\b(SHM|SHGB|SKT|SPORADIK|LETTER_C|GIRIK)\b/.test(upper)) return 'LINK_ALAS_HAK';
  if (upper.startsWith('JUAL_BELI') || /\bAJB\b/.test(upper.replace(/_/g, ' '))) return 'LINK_JUAL_BELI';
  if (upper.startsWith('KETERANGAN_WARIS') || upper.includes('KET_WARIS')) return 'LINK_KETERANGAN_WARIS';
  if (upper.startsWith('KUASA_WARIS')) return 'LINK_KUASA_WARIS';
  if (upper.startsWith('SURAT_KUASA')) return 'LINK_SURAT_KUASA';
  if (upper.startsWith('KET_BEDA_NAMA') || upper.includes('BEDA_NAMA')) return 'LINK_KET_BEDA_NAMA';
  if (upper.startsWith('WAKAF')) return 'LINK_WAKAF';
  if (upper.startsWith('KLAIM_TANAMAN')) return 'LINK_KLAIM_TANAMAN';
  if (upper.startsWith('KLAIM_BANGUNAN')) return 'LINK_KLAIM_BANGUNAN';
  if (upper.startsWith('PERALIHAN')) return 'LINK_PERALIHAN_HAK';
  if (upper.startsWith('WAJAH') || upper.includes('SELFI')) return 'LINK_WAJAH_PEMILIK';
  if (upper.includes('BIDANG_4') || upper.includes('FOTO_4')) return 'LINK_DOKUMENTASI_BIDANG_4';
  if (upper.includes('BIDANG_3') || upper.includes('FOTO_3')) return 'LINK_DOKUMENTASI_BIDANG_3';
  if (upper.includes('BIDANG_2') || upper.includes('FOTO_2')) return 'LINK_DOKUMENTASI_BIDANG_2';
  if (upper.includes('DOKUMENTASI') || upper.includes('FOTO') || upper.includes('PATOK')) return 'LINK_DOKUMENTASI_BIDANG';
  if (upper.startsWith('TTD_PEMILIK')) return 'TTD_PEMILIK';
  if (upper.startsWith('TTD_SAKSI_1')) return 'TTD_SAKSI_1';
  if (upper.startsWith('TTD_SAKSI_2')) return 'TTD_SAKSI_2';
  if (upper.startsWith('TTD_TIM_1')) return 'TTD_TIM_1';
  if (upper.startsWith('TTD_TIM_2')) return 'TTD_TIM_2';
  if (upper.startsWith('TTD_KADES')) return 'TTD_KADES';
  if (upper.startsWith('CAP_DESA')) return 'CAP_DESA';
  if (subLower.includes('2. berkas')) return 'LINK_DOKUMEN_LAIN';
  if (subLower.includes('1. dokumentasi')) return 'LINK_DOKUMENTASI_BIDANG';
  return '';
}

function getSignificantNameWords(nama: string): string[] {
  return sanitizeTextForDrive(nama || '')
    .split('_')
    .filter(w => w.length >= 3 && !GENERIC_NAME_WORDS.has(w));
}

function scoreFileAgainstRecord(
  file: { fileId: string; name: string; currentSubfolderName: string },
  rec: LandRecord,
  isSharingFolder: boolean
): { score: number; matchedField: RecoverySlotField; reason: string } {
  // 1. Direct DB fileId match inside any LINK_* / TTD_* / CAP_DESA field
  for (const opt of REVERSE_DRIVE_SLOT_OPTIONS) {
    const rawVal = String((rec as any)[opt.field] || '').trim();
    if (!rawVal) continue;
    const id = extractDriveFileIdFromLink(rawVal);
    if (id && id === file.fileId) {
      return {
        score: 120,
        matchedField: opt.field,
        reason: `Link ${opt.shortLabel} tercatat di DB milik No. ${rec.NOBID} (${rec.NAMA || '-'})`
      };
    }
  }

  const cleanBase = sanitizeTextForDrive(file.name.replace(/\.[^.]+$/, ''));
  const cleanDesa = sanitizeTextForDrive(rec.DESA || '');
  const cleanSpan = sanitizeTextForDrive(rec.SPAN || '');
  const cleanNobid = sanitizeTextForDrive(rec.NOBID || '');
  const inferredSlot = inferSlotFromFileNameAndSubfolder(file.name, file.currentSubfolderName);

  let score = 0;
  const reasons: string[] = [];

  // 2. Exact <DESA>_<SPAN>_<NOBID> match inside sanitized filename
  if (cleanDesa && cleanSpan && cleanNobid) {
    const fullCode = `${cleanDesa}_${cleanSpan}_${cleanNobid}`;
    if (new RegExp(`(?:^|_)${escapeRegExp(fullCode)}(?:_|$)`).test(cleanBase)) {
      score += 75;
      reasons.push(`Kode ${cleanNobid}`);
    } else {
      const spanNobid = `${cleanSpan}_${cleanNobid}`;
      if (new RegExp(`(?:^|_)${escapeRegExp(spanNobid)}(?:_|$)`).test(cleanBase)) {
        score += 55;
        reasons.push(`Span+No.${cleanNobid}`);
      }
    }
  }

  // 3. Owner name words inside filename
  const nameWords = getSignificantNameWords(rec.NAMA || '');
  if (nameWords.length > 0) {
    const baseTokens = new Set(cleanBase.split('_'));
    const matchedWords = nameWords.filter(w => baseTokens.has(w));
    if (matchedWords.length === nameWords.length && (matchedWords.length >= 2 || matchedWords[0].length >= 5)) {
      score += 45;
      reasons.push(`Nama "${matchedWords.join(' ')}"`);
    } else if (matchedWords.length >= 2) {
      score += 30;
      reasons.push(`Nama "${matchedWords.join(' ')}"`);
    } else if (matchedWords.length === 1 && matchedWords[0].length >= 5) {
      score += 18;
      reasons.push(`Kata "${matchedWords[0]}"`);
    }
  }

  // Slight tiebreaker only when name/code already gave evidence and record shares the folder
  if (score > 0 && isSharingFolder) {
    score += 5;
  }

  return {
    score,
    matchedField: inferredSlot,
    reason: reasons.length > 0 ? `Cocok ${reasons.join(' + ')} → No. ${rec.NOBID} (${rec.NAMA || '-'})` : ''
  };
}

/**
 * Picks which parcel in `sharingRecords` should keep the existing folderId (and labels it as primary),
 * based on matching the current Drive folder's name or having the most DB-matched files inside.
 */
function pickBestPrimaryRecord(
  folderName: string,
  sharingRecords: LandRecord[],
  candidateRecords: LandRecord[],
  rawFiles: Array<{ fileId: string; name: string; currentSubfolderName: string }>
): LandRecord {
  if (sharingRecords.length === 0) return candidateRecords[0];
  if (sharingRecords.length === 1) return sharingRecords[0];

  const folderUpper = sanitizeTextForDrive(folderName);
  let best = sharingRecords[0];
  let bestScore = -1;

  for (const rec of sharingRecords) {
    let s = 0;
    const expectedUpper = sanitizeTextForDrive(buildSanitizedParcelFolderName(rec));
    if (folderUpper === expectedUpper) s += 200;
    const codePrefix = sanitizeTextForDrive(`${rec.DESA}_${rec.SPAN}_${rec.NOBID}`);
    if (codePrefix && (folderUpper === codePrefix || folderUpper.startsWith(`${codePrefix}_`))) s += 80;

    // Count files strongly tied to this record
    for (const f of rawFiles) {
      const m = scoreFileAgainstRecord(f, rec, true);
      if (m.score >= 55) s += 15;
    }

    if (s > bestScore) {
      bestScore = s;
      best = rec;
    }
  }

  return best;
}

async function fetchDriveFolderMetadata(
  accessToken: string,
  folderId: string
): Promise<{ id: string; name: string; parents?: string[]; trashed?: boolean } | null> {
  const res = await fetchWithTimeout(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}?fields=id,name,parents,trashed,mimeType&supportsAllDrives=true`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
    15000
  );
  if (!res.ok) {
    if (res.status === 401) {
      throw new Error('Token Google Drive kedaluwarsa (401). Silakan login ulang.');
    }
    return null;
  }
  const data = await res.json();
  if (!data?.id || data.trashed || data.mimeType !== 'application/vnd.google-apps.folder') {
    return null;
  }
  return data;
}

/**
 * Inspects one or more Drive folder IDs (from duplicate DB ID groups, a manual folder/parcel choice,
 * or a full Desa/Span scope scan for mixed files).
 */
export async function inspectFoldersForRecovery(params: {
  accessToken: string;
  allRecords: LandRecord[];
  targetFolderIds: string[];
  onlyMixedOrDuplicate?: boolean;
  onProgress?: (current: number, total: number, message: string) => void;
}): Promise<FolderRecoveryGroup[]> {
  const { accessToken, allRecords, targetFolderIds, onlyMixedOrDuplicate = false, onProgress } = params;

  const uniqueFolderIds = Array.from(
    new Set(targetFolderIds.map(id => extractDriveFolderId(id)).filter(Boolean))
  );

  const recordsByFolderId = new Map<string, LandRecord[]>();
  for (const r of allRecords) {
    const id = extractDriveFolderId(r.DRIVE_FOLDER_ID || '');
    if (!id) continue;
    const list = recordsByFolderId.get(id) || [];
    list.push(r);
    recordsByFolderId.set(id, list);
  }

  const results: FolderRecoveryGroup[] = [];

  for (let i = 0; i < uniqueFolderIds.length; i++) {
    const folderId = uniqueFolderIds[i];
    const sharingRecords = recordsByFolderId.get(folderId) || [];
    onProgress?.(i + 1, uniqueFolderIds.length, `Memeriksa isi folder (${i + 1}/${uniqueFolderIds.length})...`);

    const meta = await fetchDriveFolderMetadata(accessToken, folderId);
    if (!meta) continue;

    const rawFiles = await listAllFilesInFolderTree(accessToken, folderId);

    // Build candidate records: sharingRecords + same Desa/Span records + any record whose name matches folderName
    const candidateMap = new Map<string, LandRecord>();
    const addCandidate = (r: LandRecord) => candidateMap.set(getRecordUniqueKey(r), r);

    sharingRecords.forEach(addCandidate);

    const refDesaSet = new Set<string>(sharingRecords.map(r => (r.DESA || '').trim().toUpperCase()).filter(Boolean));
    const refSpanSet = new Set<string>(sharingRecords.map(r => (r.SPAN || '').trim().toUpperCase()).filter(Boolean));

    // If manual folder ID wasn't in DB, infer Desa/Span candidates by checking folderName prefix against allRecords
    const cleanFolderUpper = sanitizeTextForDrive(meta.name);
    for (const r of allRecords) {
      const rDesa = (r.DESA || '').trim().toUpperCase();
      const rSpan = (r.SPAN || '').trim().toUpperCase();
      if (refDesaSet.size > 0) {
        if (refDesaSet.has(rDesa) && (refSpanSet.size === 0 || refSpanSet.has(rSpan))) {
          addCandidate(r);
        }
      } else {
        const cleanDesa = sanitizeTextForDrive(rDesa);
        const cleanSpan = sanitizeTextForDrive(rSpan);
        if (cleanDesa && cleanSpan && cleanFolderUpper.includes(`${cleanDesa}_${cleanSpan}`)) {
          addCandidate(r);
        }
      }
    }

    // Fallback: if still < 2 candidates, include same-Desa records or allRecords (capped safely via scoring)
    if (candidateMap.size === 0) {
      allRecords.forEach(addCandidate);
    }

    const candidateRecords = Array.from(candidateMap.values()).sort((a, b) => {
      const d = (a.DESA || '').localeCompare(b.DESA || '');
      if (d !== 0) return d;
      const s = (a.SPAN || '').localeCompare(b.SPAN || '', undefined, { numeric: true });
      if (s !== 0) return s;
      return parseNobid(a.NOBID).num - parseNobid(b.NOBID).num;
    });

    const primaryRecord = pickBestPrimaryRecord(meta.name, sharingRecords, candidateRecords, rawFiles);
    const primaryKey = primaryRecord ? getRecordUniqueKey(primaryRecord) : '';
    const sharingKeysSet = new Set(sharingRecords.map(r => getRecordUniqueKey(r)));

    const inspectedFiles: FolderFileInspectionItem[] = rawFiles.map(file => {
      let bestRec: LandRecord | null = null;
      let bestScore = 0;
      let bestField: RecoverySlotField = inferSlotFromFileNameAndSubfolder(file.name, file.currentSubfolderName);
      let bestReason = '';

      for (const cand of candidateRecords) {
        const candKey = getRecordUniqueKey(cand);
        const res = scoreFileAgainstRecord(file, cand, sharingKeysSet.has(candKey));
        if (res.score > bestScore) {
          bestScore = res.score;
          bestRec = cand;
          if (res.matchedField) bestField = res.matchedField;
          bestReason = res.reason;
        }
      }

      if (bestRec && bestScore >= 45) {
        const matchedKey = getRecordUniqueKey(bestRec);
        const isPrimary = matchedKey === primaryKey;
        return {
          ...file,
          detectedRecordKey: matchedKey,
          targetRecordKey: matchedKey,
          selectedSlot: bestField,
          shouldMove: !isPrimary,
          matchStatus: isPrimary ? 'MATCH_PRIMARY' : 'FOREIGN_PARCEL',
          matchReason: isPrimary
            ? `Cocok pemilik utama (${bestReason})`
            : `Terindikasi milik bidang lain! (${bestReason})`
        };
      }

      return {
        ...file,
        detectedRecordKey: '',
        targetRecordKey: primaryKey,
        selectedSlot: bestField,
        shouldMove: false,
        matchStatus: 'UNIDENTIFIED',
        matchReason: primaryKey
          ? 'Nama file acak / belum tertaut DB (Intip berkas untuk memastikan pemiliknya)'
          : 'Belum teridentifikasi — pilih bidang tujuan secara manual'
      };
    });

    const foreignFileCount = inspectedFiles.filter(f => f.matchStatus === 'FOREIGN_PARCEL').length;
    const hasDuplicateDbId = sharingRecords.length > 1;

    // Extra signal during scope scan: if DB has only 1 sharing record, also check if any files were explicitly matched to ANOTHER parcel
    if (onlyMixedOrDuplicate && !hasDuplicateDbId && foreignFileCount === 0) {
      continue;
    }

    const recordsNeedingNewFolderKeys = sharingRecords
      .map(r => getRecordUniqueKey(r))
      .filter(k => k !== primaryKey);

    // Ensure foreign target records that aren't in sharingRecords also appear in recordsNeedingNewFolderKeys ONLY if they lack DRIVE_FOLDER_ID
    for (const f of inspectedFiles) {
      if (f.matchStatus === 'FOREIGN_PARCEL' && f.targetRecordKey && f.targetRecordKey !== primaryKey) {
        const targetRec = candidateMap.get(f.targetRecordKey);
        if (targetRec && !extractDriveFolderId(targetRec.DRIVE_FOLDER_ID || '')) {
          if (!recordsNeedingNewFolderKeys.includes(f.targetRecordKey)) {
            recordsNeedingNewFolderKeys.push(f.targetRecordKey);
          }
        }
      }
    }

    results.push({
      folderId,
      folderName: meta.name,
      parentSpanId: meta.parents?.[0] || '',
      sharingRecords,
      candidateRecords,
      primaryRecordKey: primaryKey,
      recordsNeedingNewFolderKeys,
      hasDuplicateDbId,
      foreignFileCount,
      totalFilesCount: inspectedFiles.length,
      files: inspectedFiles
    });
  }

  return results;
}

/**
 * Executes the recovery plan confirmed by Admin:
 * 1. Mints brand-new unique Google Drive folders (+ 4 subfolders) for any record sharing a duplicate ID
 *    or destination record lacking its own folder ID.
 * 2. Renames primaryRecord's existing folder to match <DESA>_<SPAN>_<NOBID>_<NAMA>.
 * 3. Moves checked files to their destination parcel's subfolder (preserving Drive fileId & webViewLink),
 *    optionally standardizes filename to the destination parcel, and updates DB link fields + QC progress.
 */
export async function executeMixedFolderSeparation(params: {
  accessToken: string;
  uploadsFolderId: string;
  allRecords: LandRecord[];
  plans: FolderRecoveryGroup[];
  renameMovedFilesToTarget?: boolean;
  onProgress?: (current: number, total: number, message: string) => void;
}): Promise<RecoveryExecutionResult> {
  const {
    accessToken,
    uploadsFolderId,
    allRecords,
    plans,
    renameMovedFilesToTarget = true,
    onProgress
  } = params;

  const updatedFullRecords: LandRecord[] = allRecords.map(r => ({ ...r }));
  const indexByKey = new Map<string, number>();
  updatedFullRecords.forEach((r, idx) => {
    indexByKey.set(getRecordUniqueKey(r), idx);
  });

  const claimedFolderIds = collectClaimedDriveFolderIds(updatedFullRecords);
  const cleanRootId = extractDriveFolderId(uploadsFolderId || '');

  let newFoldersCreated = 0;
  let renamedFoldersCount = 0;
  let filesMovedCount = 0;
  let linksUpdatedCount = 0;
  const failedActions: string[] = [];

  const resolvedSpanCache = new Map<string, string>();
  const parcelSubfolderCache = new Map<string, string>();

  const resolveSpanParentForRecord = async (rec: LandRecord, fallbackSpanId?: string): Promise<string> => {
    const compKey = `${sanitizeTextForDrive(rec.DESA)}__${sanitizeTextForDrive(rec.SPAN)}`;
    const cached = resolvedSpanCache.get(compKey);
    if (cached) return cached;

    if (cleanRootId && cleanRootId !== 'guest_bypass') {
      const h = await consolidateAndResolveDesaSpanHierarchy(
        accessToken,
        cleanRootId,
        rec.DESA,
        rec.SPAN,
        fallbackSpanId || undefined
      );
      resolvedSpanCache.set(compKey, h.spanFolderId);
      return h.spanFolderId;
    }
    if (fallbackSpanId) {
      resolvedSpanCache.set(compKey, fallbackSpanId);
      return fallbackSpanId;
    }
    const defaultRootId = await findOrCreateFolder(accessToken, MAIN_FOLDER_NAME);
    const h = await consolidateAndResolveDesaSpanHierarchy(accessToken, defaultRootId, rec.DESA, rec.SPAN);
    resolvedSpanCache.set(compKey, h.spanFolderId);
    return h.spanFolderId;
  };

  const ensureParcelSubfolder = async (parcelFolderId: string, subName: string): Promise<string> => {
    const cacheKey = `${parcelFolderId}::${subName}`;
    const existing = parcelSubfolderCache.get(cacheKey);
    if (existing) return existing;
    const subId = await findOrCreateFolder(accessToken, subName, parcelFolderId);
    parcelSubfolderCache.set(cacheKey, subId);
    return subId;
  };

  const totalOps = plans.reduce(
    (sum, p) =>
      sum +
      p.recordsNeedingNewFolderKeys.length +
      p.files.filter(f => f.shouldMove && f.targetRecordKey).length +
      1,
    0
  );
  let doneOps = 0;

  for (const plan of plans) {
    // 1. Primary parcel retains `plan.folderId` -> rename if needed to match its current <DESA>_<SPAN>_<NOBID>_<NAMA>
    const primaryIdx = plan.primaryRecordKey ? indexByKey.get(plan.primaryRecordKey) : undefined;
    if (primaryIdx !== undefined) {
      const primaryRec = updatedFullRecords[primaryIdx];
      const expectedPrimaryName = buildSanitizedParcelFolderName(primaryRec);
      doneOps++;
      onProgress?.(doneOps, Math.max(1, totalOps), `Memverifikasi folder utama No. ${primaryRec.NOBID} (${primaryRec.NAMA || '-'})...`);
      if (plan.folderName.trim() !== expectedPrimaryName) {
        const ok = await renameFolderInDrive(accessToken, plan.folderId, expectedPrimaryName, { idUnik: primaryRec.ID_UNIK });
        if (ok) renamedFoldersCount++;
      }
      if (!extractDriveFolderId(primaryRec.DRIVE_FOLDER_ID || '')) {
        updatedFullRecords[primaryIdx] = {
          ...primaryRec,
          DRIVE_FOLDER_ID: plan.folderId,
          _lastModified: Date.now()
        };
      }
    }

    // 2. Collect all record keys that need a separate unique Drive folder (duplicates + any destination record lacking one)
    const keysToProvision = new Set<string>(plan.recordsNeedingNewFolderKeys);
    for (const f of plan.files) {
      if (f.shouldMove && f.targetRecordKey && f.targetRecordKey !== plan.primaryRecordKey) {
        keysToProvision.add(f.targetRecordKey);
      }
    }

    for (const targetKey of keysToProvision) {
      if (targetKey === plan.primaryRecordKey) continue;
      const idx = indexByKey.get(targetKey);
      if (idx === undefined) continue;
      const rec = updatedFullRecords[idx];
      const existingRecFolderId = extractDriveFolderId(rec.DRIVE_FOLDER_ID || '');

      // Only create a brand-new folder if its ID is empty OR still equals the shared/conflicting `plan.folderId`!
      const needsBrandNewFolder = !existingRecFolderId || existingRecFolderId === plan.folderId;
      if (needsBrandNewFolder) {
        doneOps++;
        onProgress?.(doneOps, Math.max(1, totalOps), `Membuat folder & ID Drive baru untuk No. ${rec.NOBID} (${rec.NAMA || '-'})...`);
        try {
          const targetSpanId = await resolveSpanParentForRecord(rec, plan.parentSpanId);
          const expectedName = buildSanitizedParcelFolderName(rec);
          const brandNewId = await createNewDriveFolder(accessToken, expectedName, targetSpanId, rec.ID_UNIK);
          if (claimedFolderIds.has(brandNewId)) {
            throw new Error(`ID baru bertabrakan (${brandNewId})`);
          }
          claimedFolderIds.add(brandNewId);

          for (const subCat of PARCEL_SUBFOLDERS) {
            await ensureParcelSubfolder(brandNewId, subCat);
          }

          updatedFullRecords[idx] = {
            ...rec,
            DRIVE_FOLDER_ID: brandNewId,
            _lastModified: Date.now()
          };
          newFoldersCreated++;
        } catch (err: any) {
          failedActions.push(`Buat folder No. ${rec.NOBID}: ${err?.message || 'Error Drive'}`);
        }
      }
    }

    // 3. Move selected files to their target parcel's subfolder & sync DB link columns
    for (const file of plan.files) {
      if (!file.shouldMove || !file.targetRecordKey) continue;
      // Do not move if target is still the primary parcel AND file is already inside this folder (unless separating)
      if (file.targetRecordKey === plan.primaryRecordKey) continue;

      const destIdx = indexByKey.get(file.targetRecordKey);
      if (destIdx === undefined) continue;
      const destRec = updatedFullRecords[destIdx];
      const destParcelFolderId = extractDriveFolderId(destRec.DRIVE_FOLDER_ID || '');
      if (!destParcelFolderId || destParcelFolderId === plan.folderId) {
        failedActions.push(`Lewati pindah "${file.name}": folder tujuan No. ${destRec.NOBID} belum tersedia.`);
        continue;
      }

      doneOps++;
      onProgress?.(doneOps, Math.max(1, totalOps), `Memindahkan "${file.name}" -> No. ${destRec.NOBID}...`);

      try {
        // Resolve destination subfolder
        let targetSubName: string = PARCEL_SUBFOLDERS[1]; // default '2. Berkas'
        if (file.isArchived) {
          targetSubName = PARCEL_ARCHIVE_SUBFOLDER;
        } else if (file.selectedSlot === 'FORM_INVENT') {
          targetSubName = '4. Form Invent';
        } else if (file.selectedSlot && SLOT_OPTION_BY_FIELD.has(file.selectedSlot)) {
          targetSubName = SLOT_OPTION_BY_FIELD.get(file.selectedSlot)!.subfolder;
        } else {
          // Match subfolder by name if standard
          const matchedSub = PARCEL_SUBFOLDERS.find(s =>
            file.currentSubfolderName.toLowerCase().includes(s.toLowerCase())
          );
          if (matchedSub) targetSubName = matchedSub;
        }

        const destSubfolderId = await ensureParcelSubfolder(destParcelFolderId, targetSubName);

        // Compute optional new standardized name if slot is known and rename is enabled
        let finalName: string | undefined;
        if (renameMovedFilesToTarget && !file.isArchived) {
          const ext = (file.name.split('.').pop() || '').toLowerCase() || (file.mimeType.includes('pdf') ? 'pdf' : 'jpg');
          if (file.selectedSlot === 'FORM_INVENT') {
            finalName = buildSanitizedFileName('FORM_INVENT', destRec, ext);
          } else if (file.selectedSlot && SLOT_OPTION_BY_FIELD.has(file.selectedSlot)) {
            const slotOpt = SLOT_OPTION_BY_FIELD.get(file.selectedSlot)!;
            const docTag =
              slotOpt.docType === 'Peralihan_Hak'
                ? `Peralihan_${(destRec.JENIS_PERALIHAN_HAK || 'HAK').replace(/[\s\/\\?%*:|"<>-]/g, '_')}`
                : slotOpt.docType;
            finalName = buildSanitizedFileName(docTag, destRec, ext);
          }
        }

        const ok = await moveAndRenameDriveFile(
          accessToken,
          file.fileId,
          file.currentParentId,
          destSubfolderId,
          finalName
        );
        if (!ok) {
          failedActions.push(`Gagal memindahkan file "${file.name}" ke No. ${destRec.NOBID}`);
          continue;
        }
        filesMovedCount++;

        // Clear any stale link on primaryRec (or other sharingRecords) pointing to this moved fileId
        for (const shareRec of plan.sharingRecords) {
          const shareIdx = indexByKey.get(getRecordUniqueKey(shareRec));
          if (shareIdx === undefined || shareIdx === destIdx) continue;
          const sRec = { ...updatedFullRecords[shareIdx] };
          let sChanged = false;
          for (const opt of REVERSE_DRIVE_SLOT_OPTIONS) {
            const curVal = String((sRec as any)[opt.field] || '').trim();
            if (curVal && extractDriveFileIdFromLink(curVal) === file.fileId) {
              (sRec as any)[opt.field] = '';
              sChanged = true;
            }
          }
          if (sChanged) {
            const prog = computeQcAwalProgress(sRec);
            sRec.PROGRES_BERKAS_PERSEN = prog.percentLabel;
            sRec.STATUS_KELENGKAPAN_BERKAS = prog.statusKelengkapan;
            sRec._lastModified = Date.now();
            updatedFullRecords[shareIdx] = sRec;
          }
        }

        // Attach link onto destination record if slot is valid and not archived
        if (!file.isArchived && file.selectedSlot && file.selectedSlot !== 'FORM_INVENT' && SLOT_OPTION_BY_FIELD.has(file.selectedSlot)) {
          const latestDest = { ...updatedFullRecords[destIdx] };
          const existingLink = String((latestDest as any)[file.selectedSlot] || '').trim();
          const existingId = extractDriveFileIdFromLink(existingLink);
          if (!existingLink || existingId === file.fileId) {
            (latestDest as any)[file.selectedSlot] = file.webViewLink;
            const prog = computeQcAwalProgress(latestDest);
            latestDest.PROGRES_BERKAS_PERSEN = prog.percentLabel;
            latestDest.STATUS_KELENGKAPAN_BERKAS = prog.statusKelengkapan;
            latestDest._lastModified = Date.now();
            updatedFullRecords[destIdx] = latestDest;
            linksUpdatedCount++;
          }
        }
      } catch (err: any) {
        failedActions.push(`Error pindah "${file.name}": ${err?.message || 'Error Drive'}`);
      }
    }
  }

  return {
    updatedFullRecords,
    newFoldersCreated,
    renamedFoldersCount,
    filesMovedCount,
    linksUpdatedCount,
    failedActions
  };
}
