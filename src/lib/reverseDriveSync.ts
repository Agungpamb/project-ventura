/**
 * Admin Reverse Workflow: Scan Google Drive parcel folders -> detect unlinked files ->
 * auto-recommend LandRecord document categories -> optionally rename & move into standard subfolders ->
 * batch-attach Drive links into Google Sheets & Firestore cache.
 */

import { type LandRecord, computeQcAwalProgress } from '../types';
import { getRecordUniqueKey } from './parcelManagement';
import {
  fetchWithTimeout,
  findOrCreateFolder,
  getCategoryForDocType,
  buildSanitizedFileName,
  archiveReplacedParcelFiles,
  extractDriveFolderId,
  auditProjectDriveFolders,
  PARCEL_ARCHIVE_SUBFOLDER,
  type ParcelSubfolderCategory
} from './googleApi';
import { extractDriveFileIdFromLink } from './ktpOcr';

export interface ReverseDriveSlotOption {
  field: keyof LandRecord;
  docType: string;
  label: string;
  shortLabel: string;
  subfolder: ParcelSubfolderCategory;
  group: 'Dokumentasi & Foto' | 'Berkas Identitas & Kepemilikan' | 'Tanda Tangan & Cap';
}

export const REVERSE_DRIVE_SLOT_OPTIONS: readonly ReverseDriveSlotOption[] = [
  // Berkas Identitas & Kepemilikan (Subfolder 2)
  { field: 'LINK_KTP', docType: 'KTP', label: 'Scan / Foto KTP Pemilik', shortLabel: 'KTP', subfolder: '2. Berkas', group: 'Berkas Identitas & Kepemilikan' },
  { field: 'LINK_KK', docType: 'KK', label: 'Scan Kartu Keluarga (KK)', shortLabel: 'KK', subfolder: '2. Berkas', group: 'Berkas Identitas & Kepemilikan' },
  { field: 'LINK_ALAS_HAK', docType: 'Alas_Hak', label: 'Alas Hak (SHM/SKT/Sporadik/Surat Ket.)', shortLabel: 'Alas Hak', subfolder: '2. Berkas', group: 'Berkas Identitas & Kepemilikan' },
  { field: 'LINK_PERALIHAN_HAK', docType: 'Peralihan_Hak', label: 'Dokumen Peralihan Hak (Umum)', shortLabel: 'Peralihan Hak', subfolder: '2. Berkas', group: 'Berkas Identitas & Kepemilikan' },
  { field: 'LINK_JUAL_BELI', docType: 'Jual_Beli', label: 'Akta Jual Beli (AJB) / Kwitansi', shortLabel: 'Jual Beli / AJB', subfolder: '2. Berkas', group: 'Berkas Identitas & Kepemilikan' },
  { field: 'LINK_KETERANGAN_WARIS', docType: 'Keterangan_Waris', label: 'Surat Keterangan Waris', shortLabel: 'Ket. Waris', subfolder: '2. Berkas', group: 'Berkas Identitas & Kepemilikan' },
  { field: 'LINK_KUASA_WARIS', docType: 'Kuasa_Waris', label: 'Surat Kuasa Waris', shortLabel: 'Kuasa Waris', subfolder: '2. Berkas', group: 'Berkas Identitas & Kepemilikan' },
  { field: 'LINK_SURAT_KUASA', docType: 'Surat_Kuasa', label: 'Surat Kuasa', shortLabel: 'Surat Kuasa', subfolder: '2. Berkas', group: 'Berkas Identitas & Kepemilikan' },
  { field: 'LINK_KET_BEDA_NAMA', docType: 'Ket_Beda_Nama', label: 'Surat Keterangan Beda Nama', shortLabel: 'Ket. Beda Nama', subfolder: '2. Berkas', group: 'Berkas Identitas & Kepemilikan' },
  { field: 'LINK_WAKAF', docType: 'Wakaf', label: 'Akta / Dokumen Wakaf', shortLabel: 'Wakaf', subfolder: '2. Berkas', group: 'Berkas Identitas & Kepemilikan' },
  { field: 'LINK_KLAIM_TANAMAN', docType: 'Klaim_Tanaman', label: 'Surat Klaim Tanaman', shortLabel: 'Klaim Tanaman', subfolder: '2. Berkas', group: 'Berkas Identitas & Kepemilikan' },
  { field: 'LINK_KLAIM_BANGUNAN', docType: 'Klaim_Bangunan', label: 'Surat Klaim Bangunan', shortLabel: 'Klaim Bangunan', subfolder: '2. Berkas', group: 'Berkas Identitas & Kepemilikan' },
  { field: 'LINK_DOKUMEN_LAIN', docType: 'Dokumen_Lain', label: 'Dokumen Pendukung / Lainnya', shortLabel: 'Dokumen Lain', subfolder: '2. Berkas', group: 'Berkas Identitas & Kepemilikan' },

  // Dokumentasi & Foto (Subfolder 1)
  { field: 'LINK_DOKUMENTASI_BIDANG', docType: 'Dokumentasi_Bidang', label: 'Photo Inventarisasi / Lapangan 1', shortLabel: 'Foto 1', subfolder: '1. Dokumentasi Lapangan dan Foto Warga', group: 'Dokumentasi & Foto' },
  { field: 'LINK_DOKUMENTASI_BIDANG_2', docType: 'Dokumentasi_Bidang_2', label: 'Photo Inventarisasi / Lapangan 2', shortLabel: 'Foto 2', subfolder: '1. Dokumentasi Lapangan dan Foto Warga', group: 'Dokumentasi & Foto' },
  { field: 'LINK_DOKUMENTASI_BIDANG_3', docType: 'Dokumentasi_Bidang_3', label: 'Photo Inventarisasi / Lapangan 3', shortLabel: 'Foto 3', subfolder: '1. Dokumentasi Lapangan dan Foto Warga', group: 'Dokumentasi & Foto' },
  { field: 'LINK_DOKUMENTASI_BIDANG_4', docType: 'Dokumentasi_Bidang_4', label: 'Photo Inventarisasi / Lapangan 4', shortLabel: 'Foto 4', subfolder: '1. Dokumentasi Lapangan dan Foto Warga', group: 'Dokumentasi & Foto' },
  { field: 'LINK_WAJAH_PEMILIK', docType: 'Wajah_Pemilik', label: 'Foto Wajah / Selfi Pemilik', shortLabel: 'Selfi / Wajah', subfolder: '1. Dokumentasi Lapangan dan Foto Warga', group: 'Dokumentasi & Foto' },

  // Tanda Tangan & Cap (Subfolder 3)
  { field: 'TTD_PEMILIK', docType: 'TTD_PEMILIK', label: 'Tanda Tangan Pemilik', shortLabel: 'TTD Pemilik', subfolder: '3. Dokumen', group: 'Tanda Tangan & Cap' },
  { field: 'TTD_SAKSI_1', docType: 'TTD_SAKSI_1', label: 'Tanda Tangan Saksi 1', shortLabel: 'TTD Saksi 1', subfolder: '3. Dokumen', group: 'Tanda Tangan & Cap' },
  { field: 'TTD_SAKSI_2', docType: 'TTD_SAKSI_2', label: 'Tanda Tangan Saksi 2', shortLabel: 'TTD Saksi 2', subfolder: '3. Dokumen', group: 'Tanda Tangan & Cap' },
  { field: 'TTD_TIM_1', docType: 'TTD_TIM_1', label: 'Tanda Tangan Tim 1', shortLabel: 'TTD Tim 1', subfolder: '3. Dokumen', group: 'Tanda Tangan & Cap' },
  { field: 'TTD_TIM_2', docType: 'TTD_TIM_2', label: 'Tanda Tangan Tim 2', shortLabel: 'TTD Tim 2', subfolder: '3. Dokumen', group: 'Tanda Tangan & Cap' },
  { field: 'TTD_KADES', docType: 'TTD_KADES', label: 'Tanda Tangan Kepala Desa / Lurah', shortLabel: 'TTD Kades', subfolder: '3. Dokumen', group: 'Tanda Tangan & Cap' },
  { field: 'CAP_DESA', docType: 'CAP_DESA', label: 'Cap / Stempel Desa', shortLabel: 'Cap Desa', subfolder: '3. Dokumen', group: 'Tanda Tangan & Cap' }
] as const;

export const SLOT_OPTION_BY_FIELD = new Map<keyof LandRecord, ReverseDriveSlotOption>(
  REVERSE_DRIVE_SLOT_OPTIONS.map(opt => [opt.field, opt])
);

const PHOTO_SLOT_SEQUENCE: Array<keyof LandRecord> = [
  'LINK_DOKUMENTASI_BIDANG',
  'LINK_DOKUMENTASI_BIDANG_2',
  'LINK_DOKUMENTASI_BIDANG_3',
  'LINK_DOKUMENTASI_BIDANG_4'
];

export type RecommendationConfidence = 'high' | 'medium' | 'manual' | 'skip';

export interface ScannedDriveFileItem {
  fileId: string;
  name: string;
  mimeType: string;
  size: number;
  webViewLink: string;
  thumbnailLink?: string;
  currentParentId: string;
  currentSubfolderName: string;
  modifiedTime?: string;
  recommendedField: keyof LandRecord | '';
  selectedField: keyof LandRecord | '';
  confidence: RecommendationConfidence;
  reason: string;
}

export interface ParcelReverseScanResult {
  recordKey: string;
  record: LandRecord;
  parcelFolderId: string;
  folderResolvedViaAudit: boolean;
  totalFilesInFolder: number;
  alreadyLinkedCount: number;
  emptySlotCount: number;
  unlinkedFiles: ScannedDriveFileItem[];
}

export interface ReverseScanSummary {
  scannedParcels: number;
  parcelsWithFolder: number;
  parcelsWithOrphanFiles: number;
  totalOrphanFiles: number;
  autoRecommendedCount: number;
  results: ParcelReverseScanResult[];
}

interface RawDriveChild {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  webViewLink?: string;
  thumbnailLink?: string;
  parents?: string[];
  modifiedTime?: string;
}

export async function listDirectChildrenOfDriveFolder(
  accessToken: string,
  folderId: string
): Promise<RawDriveChild[]> {
  const items: RawDriveChild[] = [];
  let pageToken = '';

  do {
    const q = `'${folderId}' in parents and trashed = false`;
    const params = new URLSearchParams({
      q,
      fields: 'nextPageToken,files(id,name,mimeType,size,webViewLink,thumbnailLink,parents,modifiedTime)',
      pageSize: '200',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true'
    });
    if (pageToken) params.set('pageToken', pageToken);

    const res = await fetchWithTimeout(
      `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
      25000
    );
    if (!res.ok) {
      if (res.status === 401) {
        throw new Error('Token Google Drive kedaluwarsa (401). Silakan perbarui sesi Google Anda.');
      }
      break;
    }
    const data = await res.json();
    if (Array.isArray(data.files)) {
      items.push(...data.files);
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken);

  return items;
}

function isArchiveFolderName(name: string): boolean {
  const n = (name || '').trim().toLowerCase();
  return (
    n === PARCEL_ARCHIVE_SUBFOLDER.toLowerCase() ||
    /\b(arsip|archive|backup|lama|old)\b/i.test(n)
  );
}

function isFormInventFolderName(name: string): boolean {
  return /form[\s_-]*invent/i.test(name || '');
}

function isImageFile(name: string, mimeType: string): boolean {
  const m = (mimeType || '').toLowerCase();
  if (m.startsWith('image/')) return true;
  return /\.(jpg|jpeg|png|webp|heic|bmp)$/i.test(name || '');
}

function isPdfFile(name: string, mimeType: string): boolean {
  const m = (mimeType || '').toLowerCase();
  return m.includes('pdf') || /\.pdf$/i.test(name || '');
}

/**
 * Collect all Drive file IDs already linked in any document/signature column of this LandRecord.
 */
function getExistingLinkedFileIds(record: LandRecord): Set<string> {
  const ids = new Set<string>();
  for (const opt of REVERSE_DRIVE_SLOT_OPTIONS) {
    const val = String((record as any)[opt.field] || '').trim();
    if (!val) continue;
    const id = extractDriveFileIdFromLink(val);
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * Check which fields are currently occupied in the database record.
 */
export function getOccupiedDbFields(record: LandRecord): Set<keyof LandRecord> {
  const occupied = new Set<keyof LandRecord>();
  for (const opt of REVERSE_DRIVE_SLOT_OPTIONS) {
    const val = String((record as any)[opt.field] || '').trim();
    if (val && val !== '-') occupied.add(opt.field);
  }
  return occupied;
}

/**
 * Recommend the best LandRecord category for each unlinked file in a parcel folder.
 * Strictly prioritizes EMPTY database slots so existing database links are never overwritten automatically.
 */
function recommendCategoriesForParcelFiles(
  record: LandRecord,
  rawFiles: Array<{
    fileId: string;
    name: string;
    mimeType: string;
    size: number;
    webViewLink: string;
    thumbnailLink?: string;
    currentParentId: string;
    currentSubfolderName: string;
    modifiedTime?: string;
  }>
): ScannedDriveFileItem[] {
  // Start claimed set with all slots already filled in DB so we only auto-recommend EMPTY slots
  const claimed = getOccupiedDbFields(record);

  const pickNextEmptyPhotoSlot = (): keyof LandRecord | '' => {
    for (const f of PHOTO_SLOT_SEQUENCE) {
      if (!claimed.has(f)) {
        claimed.add(f);
        return f;
      }
    }
    return '';
  };

  const claimIfEmpty = (field: keyof LandRecord): keyof LandRecord | '' => {
    if (!claimed.has(field)) {
      claimed.add(field);
      return field;
    }
    return '';
  };

  // Sort deterministically so Photo 1..4 assign in natural name order
  const sorted = [...rawFiles].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  );

  const results: ScannedDriveFileItem[] = sorted.map(f => ({
    ...f,
    recommendedField: '',
    selectedField: '',
    confidence: 'manual',
    reason: 'Nama file acak — klik Intip untuk pilih kategori'
  }));

  // PASS 1: Explicit keyword detection from filename
  for (const item of results) {
    const baseName = item.name.replace(/\.[^.]+$/, '');
    const norm = baseName.replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

    // Form Invent PDFs (in 4. Form Invent or named Form_Invent) are NOT a LINK_* column
    if (isFormInventFolderName(item.currentSubfolderName) || /\b(form[\s_-]*invent|formulir[\s_-]*invent|inventarisasi)\b/i.test(norm)) {
      item.recommendedField = '';
      item.selectedField = '';
      item.confidence = 'skip';
      item.reason = 'File Form Invent (otomatis dilewati)';
      continue;
    }

    const keywordRules: Array<{
      re: RegExp;
      field?: keyof LandRecord;
      isPhotoSlot?: boolean;
      label: string;
    }> = [
      { re: /\bttd\b.*\bpemilik\b|\bpemilik\b.*\bttd\b/i, field: 'TTD_PEMILIK', label: 'TTD Pemilik' },
      { re: /\bttd\b.*\bsaksi\s*1\b|\bsaksi\s*1\b.*\bttd\b/i, field: 'TTD_SAKSI_1', label: 'TTD Saksi 1' },
      { re: /\bttd\b.*\bsaksi\s*2\b|\bsaksi\s*2\b.*\bttd\b/i, field: 'TTD_SAKSI_2', label: 'TTD Saksi 2' },
      { re: /\bttd\b.*\btim\s*1\b|\btim\s*1\b.*\bttd\b/i, field: 'TTD_TIM_1', label: 'TTD Tim 1' },
      { re: /\bttd\b.*\btim\s*2\b|\btim\s*2\b.*\bttd\b/i, field: 'TTD_TIM_2', label: 'TTD Tim 2' },
      { re: /\bttd\b.*\b(kades|lurah|kepala\s*desa)\b/i, field: 'TTD_KADES', label: 'TTD Kades' },
      { re: /\b(cap|stempel)\b.*\bdesa\b|\bcap\s*desa\b/i, field: 'CAP_DESA', label: 'Cap Desa' },
      { re: /\bkuasa\s*waris\b/i, field: 'LINK_KUASA_WARIS', label: 'Kuasa Waris' },
      { re: /\b(ket(?:erangan)?\s*waris|ahli\s*waris|waris|skw)\b/i, field: 'LINK_KETERANGAN_WARIS', label: 'Ket. Waris' },
      { re: /\b(jual\s*beli|ajb|akta\s*jual|ppjb|kwitansi)\b/i, field: 'LINK_JUAL_BELI', label: 'Jual Beli / AJB' },
      { re: /\b(surat\s*kuasa|kuasa)\b/i, field: 'LINK_SURAT_KUASA', label: 'Surat Kuasa' },
      { re: /\b(beda\s*nama|ket\s*nama)\b/i, field: 'LINK_KET_BEDA_NAMA', label: 'Ket. Beda Nama' },
      { re: /\bwakaf\b/i, field: 'LINK_WAKAF', label: 'Wakaf' },
      { re: /\bklaim\s*tanaman\b/i, field: 'LINK_KLAIM_TANAMAN', label: 'Klaim Tanaman' },
      { re: /\bklaim\s*bangunan\b/i, field: 'LINK_KLAIM_BANGUNAN', label: 'Klaim Bangunan' },
      { re: /\bperalihan\b/i, field: 'LINK_PERALIHAN_HAK', label: 'Peralihan Hak' },
      { re: /\b(e\s*ktp|ktp|identitas)\b/i, field: 'LINK_KTP', label: 'KTP' },
      { re: /\b(kk|kartu\s*keluarga)\b/i, field: 'LINK_KK', label: 'KK' },
      { re: /\b(alas\s*hak|shm|shgb|shgu|hak\s*pakai|serti[fp]ikat|sporadik|seporadik|skt|skgr|letter\s*c|girik|petok|surat\s*tanah|surat\s*ket(?:erangan)?)\b/i, field: 'LINK_ALAS_HAK', label: 'Alas Hak' },
      { re: /\b(selfi|selfie|wajah|foto\s*pemilik|pemilik\s*lahan|foto\s*warga|orang)\b/i, field: 'LINK_WAJAH_PEMILIK', label: 'Selfi / Wajah Pemilik' },
      { re: /\b(dok(?:umentasi)?\s*bidang\s*4|foto\s*(?:bidang|lahan)?\s*4|bidang\s*4)\b/i, field: 'LINK_DOKUMENTASI_BIDANG_4', label: 'Foto 4' },
      { re: /\b(dok(?:umentasi)?\s*bidang\s*3|foto\s*(?:bidang|lahan)?\s*3|bidang\s*3)\b/i, field: 'LINK_DOKUMENTASI_BIDANG_3', label: 'Foto 3' },
      { re: /\b(dok(?:umentasi)?\s*bidang\s*2|foto\s*(?:bidang|lahan)?\s*2|bidang\s*2)\b/i, field: 'LINK_DOKUMENTASI_BIDANG_2', label: 'Foto 2' },
      { re: /\b(dok(?:umentasi)?\s*bidang|foto\s*bidang|foto\s*lahan|foto\s*lapangan|dokumentasi|patok|lokasi|lahan|kebun|tanaman)\b/i, isPhotoSlot: true, label: 'Foto Lapangan' },
      { re: /\b(dokumen\s*lain|pendukung|tambahan|lampiran)\b/i, field: 'LINK_DOKUMEN_LAIN', label: 'Dokumen Lain' }
    ];

    for (const rule of keywordRules) {
      if (!rule.re.test(norm)) continue;
      if (rule.isPhotoSlot) {
        const slot = pickNextEmptyPhotoSlot();
        if (slot) {
          item.recommendedField = slot;
          item.selectedField = slot;
          item.confidence = 'high';
          item.reason = `Cocok kata kunci "${rule.label}" → slot kosong`;
        } else {
          item.confidence = 'manual';
          item.reason = `Terdeteksi "${rule.label}", namun seluruh slot Foto 1–4 sudah terisi`;
        }
        break;
      }
      if (rule.field) {
        const assigned = claimIfEmpty(rule.field);
        if (assigned) {
          item.recommendedField = assigned;
          item.selectedField = assigned;
          item.confidence = 'high';
          item.reason = `Cocok nama file "${rule.label}"`;
        } else {
          item.confidence = 'manual';
          item.reason = `Terdeteksi "${rule.label}", namun kolom di DB sudah terisi (pilih manual jika ingin ganti)`;
        }
        break;
      }
    }
  }

  // PASS 2: Subfolder & MIME heuristic for unmatched files (e.g. IMG_20261214.jpg / WhatsApp Image ...)
  for (const item of results) {
    if (item.recommendedField || item.confidence === 'skip') continue;

    const subLower = (item.currentSubfolderName || '').toLowerCase();
    const isImg = isImageFile(item.name, item.mimeType);
    const isPdf = isPdfFile(item.name, item.mimeType);
    const looksLikeCameraPhoto = /^(img|dsc|pxl|wa|whatsapp|photo|pic|cam|dcim|20\d{6})/i.test(item.name);

    if (isImg && (subLower.includes('dokumentasi') || subLower.includes('foto') || looksLikeCameraPhoto)) {
      const slot = pickNextEmptyPhotoSlot();
      if (slot) {
        item.recommendedField = slot;
        item.selectedField = slot;
        item.confidence = 'medium';
        item.reason = subLower.includes('dokumentasi')
          ? `Foto di subfolder "${item.currentSubfolderName}" → slot kosong`
          : `Format foto kamera/WA → direkomendasikan ke slot kosong`;
        continue;
      }
    }

    if (isPdf && subLower.includes('berkas')) {
      item.confidence = 'manual';
      item.reason = 'PDF nama acak di 2. Berkas — klik Intip lalu pilih kategori';
      continue;
    }

    if (isImg) {
      item.confidence = 'manual';
      item.reason = 'Gambar nama acak — klik Intip untuk tentukan (KTP / Selfi / Foto)';
    } else if (isPdf) {
      item.confidence = 'manual';
      item.reason = 'PDF nama acak — klik Intip untuk tentukan kategori berkas';
    }
  }

  return results;
}

/**
 * Scan Google Drive parcel folders for unlinked files on parcels that have empty DB link slots.
 */
export async function scanOrphanDriveFilesForRecords(
  accessToken: string,
  uploadsFolderId: string,
  scopedRecords: LandRecord[],
  onProgress?: (current: number, total: number, message: string) => void
): Promise<ReverseScanSummary> {
  if (!accessToken || accessToken === 'GUEST_BYPASS') {
    throw new Error('Token Google Drive diperlukan untuk memindai isi folder.');
  }

  // Step 1: Resolve folder IDs for records that don't yet have DRIVE_FOLDER_ID saved
  const folderIdByKey = new Map<string, { folderId: string; fromAudit: boolean }>();
  const recordsMissingFolderId: LandRecord[] = [];

  for (const r of scopedRecords) {
    const key = getRecordUniqueKey(r);
    const existingId = extractDriveFolderId(r.DRIVE_FOLDER_ID);
    if (existingId) {
      folderIdByKey.set(key, { folderId: existingId, fromAudit: false });
    } else {
      recordsMissingFolderId.push(r);
    }
  }

  if (recordsMissingFolderId.length > 0 && uploadsFolderId) {
    onProgress?.(0, scopedRecords.length, `Mencocokkan folder Drive untuk ${recordsMissingFolderId.length} bidang tanpa Folder ID...`);
    try {
      const auditRes = await auditProjectDriveFolders(
        accessToken,
        uploadsFolderId,
        recordsMissingFolderId,
        (cur, tot, msg) => onProgress?.(0, scopedRecords.length, `Mencari folder (${cur}/${tot}): ${msg}`)
      );
      for (const a of auditRes) {
        if (a.currentDriveFolderId) {
          const k = getRecordUniqueKey(a.record);
          folderIdByKey.set(k, { folderId: a.currentDriveFolderId, fromAudit: true });
        }
      }
    } catch (e) {
      console.warn('Pencarian folder otomatis untuk bidang tanpa DRIVE_FOLDER_ID gagal:', e);
    }
  }

  // Step 2: Parallel scan of each parcel folder (concurrency = 4)
  const results: ParcelReverseScanResult[] = [];
  let parcelsWithFolder = 0;
  let completed = 0;
  let cursor = 0;
  const total = scopedRecords.length;
  const CONCURRENCY = 4;

  const worker = async () => {
    while (cursor < total) {
      const idx = cursor++;
      const record = scopedRecords[idx];
      const recordKey = getRecordUniqueKey(record);
      const resolved = folderIdByKey.get(recordKey);

      if (!resolved?.folderId) {
        completed++;
        onProgress?.(completed, total, `Melewati ${record.CODE || record.NOBID} (belum punya folder Drive)`);
        continue;
      }

      parcelsWithFolder++;
      const parcelFolderId = resolved.folderId;

      try {
        const rootChildren = await listDirectChildrenOfDriveFolder(accessToken, parcelFolderId);
        const collectedRaw: Array<{
          fileId: string;
          name: string;
          mimeType: string;
          size: number;
          webViewLink: string;
          thumbnailLink?: string;
          currentParentId: string;
          currentSubfolderName: string;
          modifiedTime?: string;
        }> = [];

        const subfoldersToScan: RawDriveChild[] = [];
        for (const ch of rootChildren) {
          if (ch.mimeType === 'application/vnd.google-apps.folder') {
            if (!isArchiveFolderName(ch.name)) {
              subfoldersToScan.push(ch);
            }
          } else {
            collectedRaw.push({
              fileId: ch.id,
              name: ch.name,
              mimeType: ch.mimeType || 'application/octet-stream',
              size: Number(ch.size || 0),
              webViewLink: ch.webViewLink || `https://drive.google.com/file/d/${ch.id}/view`,
              thumbnailLink: ch.thumbnailLink,
              currentParentId: parcelFolderId,
              currentSubfolderName: 'Root Folder Bidang',
              modifiedTime: ch.modifiedTime
            });
          }
        }

        // Scan each non-archive subfolder (1. Dokumentasi, 2. Berkas, 3. Dokumen, etc.)
        for (const sub of subfoldersToScan) {
          const subChildren = await listDirectChildrenOfDriveFolder(accessToken, sub.id);
          for (const ch of subChildren) {
            if (ch.mimeType === 'application/vnd.google-apps.folder') continue;
            collectedRaw.push({
              fileId: ch.id,
              name: ch.name,
              mimeType: ch.mimeType || 'application/octet-stream',
              size: Number(ch.size || 0),
              webViewLink: ch.webViewLink || `https://drive.google.com/file/d/${ch.id}/view`,
              thumbnailLink: ch.thumbnailLink,
              currentParentId: sub.id,
              currentSubfolderName: sub.name,
              modifiedTime: ch.modifiedTime
            });
          }
        }

        const existingIds = getExistingLinkedFileIds(record);
        const unlinkedRaw = collectedRaw.filter(f => !existingIds.has(f.fileId));
        const occupiedFields = getOccupiedDbFields(record);
        const emptySlotCount = Math.max(0, REVERSE_DRIVE_SLOT_OPTIONS.length - occupiedFields.size);

        if (unlinkedRaw.length > 0) {
          const recommended = recommendCategoriesForParcelFiles(record, unlinkedRaw);
          results.push({
            recordKey,
            record,
            parcelFolderId,
            folderResolvedViaAudit: resolved.fromAudit,
            totalFilesInFolder: collectedRaw.length,
            alreadyLinkedCount: collectedRaw.length - unlinkedRaw.length,
            emptySlotCount,
            unlinkedFiles: recommended
          });
        }
      } catch (err: any) {
        if (String(err?.message || '').includes('401')) {
          throw err;
        }
        console.warn(`Gagal memindai folder bidang ${record.CODE}:`, err);
      }

      completed++;
      onProgress?.(completed, total, `Memindai (${completed}/${total}): ${record.DESA} · ${record.SPAN} · No.${record.NOBID}`);
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, total)) }, () => worker()));

  // Sort results nicely by Desa -> Span -> Nobid
  results.sort((a, b) => {
    const d = (a.record.DESA || '').localeCompare(b.record.DESA || '');
    if (d !== 0) return d;
    const s = (a.record.SPAN || '').localeCompare(b.record.SPAN || '', undefined, { numeric: true });
    if (s !== 0) return s;
    return (Number(a.record.NOBID) || 0) - (Number(b.record.NOBID) || 0);
  });

  const totalOrphanFiles = results.reduce((sum, r) => sum + r.unlinkedFiles.length, 0);
  const autoRecommendedCount = results.reduce(
    (sum, r) => sum + r.unlinkedFiles.filter(f => Boolean(f.selectedField)).length,
    0
  );

  return {
    scannedParcels: total,
    parcelsWithFolder,
    parcelsWithOrphanFiles: results.length,
    totalOrphanFiles,
    autoRecommendedCount,
    results
  };
}

/**
 * Move and/or rename a file in Google Drive in a single PATCH request.
 */
export async function moveAndRenameDriveFile(
  accessToken: string,
  fileId: string,
  currentParentId: string,
  targetFolderId: string,
  newName?: string
): Promise<boolean> {
  const params = new URLSearchParams({
    supportsAllDrives: 'true',
    fields: 'id,name,parents'
  });
  if (targetFolderId && targetFolderId !== currentParentId) {
    params.set('addParents', targetFolderId);
    if (currentParentId) {
      params.set('removeParents', currentParentId);
    }
  }

  const res = await fetchWithTimeout(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?${params.toString()}`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(newName ? { name: newName } : {})
    },
    25000
  );
  return res.ok;
}

export interface ApplyReverseSyncResult {
  updatedFullRecords: LandRecord[];
  updatedParcelsCount: number;
  attachedLinksCount: number;
  organizedFilesCount: number;
  archivedOldCount: number;
  failedFiles: string[];
}

/**
 * Apply confirmed reverse-sync mappings:
 *  - Optionally moves & renames each mapped file into its standard parcel subfolder (Opsi B)
 *  - Archives any overwritten DB link file into "5. Arsip"
 *  - Attaches all Drive links + DRIVE_FOLDER_ID + recalculated progress into updatedFullRecords
 */
export async function applyReverseDriveSyncBatch(params: {
  accessToken: string;
  uploadsFolderId: string;
  allRecords: LandRecord[];
  scanResults: ParcelReverseScanResult[];
  organizeInDrive: boolean;
  onProgress?: (current: number, total: number, message: string) => void;
}): Promise<ApplyReverseSyncResult> {
  const { accessToken, uploadsFolderId, allRecords, scanResults, organizeInDrive, onProgress } = params;

  const activeParcels = scanResults
    .map(p => ({
      ...p,
      mappedFiles: p.unlinkedFiles.filter(f => Boolean(f.selectedField))
    }))
    .filter(p => p.mappedFiles.length > 0);

  const totalFiles = activeParcels.reduce((sum, p) => sum + p.mappedFiles.length, 0);
  if (totalFiles === 0) {
    return {
      updatedFullRecords: allRecords,
      updatedParcelsCount: 0,
      attachedLinksCount: 0,
      organizedFilesCount: 0,
      archivedOldCount: 0,
      failedFiles: []
    };
  }

  let mainFolderId = uploadsFolderId;
  if (organizeInDrive && !mainFolderId) {
    mainFolderId = await findOrCreateFolder(accessToken, 'SIP_Berkas_Pertanahan_Desa');
  }

  const patchedByKey = new Map<string, LandRecord>();
  let processed = 0;
  let attachedLinksCount = 0;
  let organizedFilesCount = 0;
  let archivedOldCount = 0;
  const failedFiles: string[] = [];

  for (const parcel of activeParcels) {
    const updatedRec: LandRecord = JSON.parse(JSON.stringify(parcel.record));
    // Always ensure DRIVE_FOLDER_ID is attached if previously empty
    if (!updatedRec.DRIVE_FOLDER_ID && parcel.parcelFolderId) {
      updatedRec.DRIVE_FOLDER_ID = parcel.parcelFolderId;
    }

    // Cache subfolder IDs per parcel so we don't re-create/re-query subfolders for every file
    const subfolderIdCache = new Map<ParcelSubfolderCategory, string>();

    for (const file of parcel.mappedFiles) {
      const targetField = file.selectedField as keyof LandRecord;
      const slotOpt = SLOT_OPTION_BY_FIELD.get(targetField);
      if (!slotOpt) continue;

      processed++;
      onProgress?.(
        processed,
        totalFiles,
        `${organizeInDrive ? 'Merapikan & menempelkan' : 'Menempelkan'} (${processed}/${totalFiles}): ${parcel.record.NOBID} · ${slotOpt.shortLabel}`
      );

      const previousUrl = String((updatedRec as any)[targetField] || '').trim();

      try {
        if (organizeInDrive) {
          const category = getCategoryForDocType(slotOpt.docType);
          let targetSubfolderId = subfolderIdCache.get(category);
          if (!targetSubfolderId) {
            // Find or create standard subfolder directly inside parcel.parcelFolderId!
            targetSubfolderId = await findOrCreateFolder(accessToken, category, parcel.parcelFolderId);
            subfolderIdCache.set(category, targetSubfolderId);
          }

          const extFromName = (file.name.split('.').pop() || '').toLowerCase();
          const fallbackExt = isPdfFile(file.name, file.mimeType) ? 'pdf' : 'jpg';
          const ext = extFromName && extFromName.length <= 5 ? extFromName : fallbackExt;

          const finalDocTypeLabel =
            slotOpt.docType === 'Peralihan_Hak'
              ? `Peralihan_${(updatedRec.JENIS_PERALIHAN_HAK || 'HAK').replace(/[\s\/\\?%*:|"<>-]/g, '_')}`
              : slotOpt.docType;

          const newFileName = buildSanitizedFileName(finalDocTypeLabel, updatedRec, ext);
          const needsMoveOrRename =
            file.currentParentId !== targetSubfolderId || file.name !== newFileName;

          if (needsMoveOrRename) {
            const ok = await moveAndRenameDriveFile(
              accessToken,
              file.fileId,
              file.currentParentId,
              targetSubfolderId,
              newFileName
            );
            if (ok) {
              organizedFilesCount++;
            } else {
              failedFiles.push(`${file.name} (gagal rename/pindah, link tetap ditempel)`);
            }
          }

          // If this slot already had a previous file link in DB and Admin chose to replace it, archive the old one
          if (previousUrl) {
            const prevId = extractDriveFileIdFromLink(previousUrl);
            if (prevId && prevId !== file.fileId) {
              try {
                const archRes = await archiveReplacedParcelFiles({
                  accessToken,
                  parcelFolderId: parcel.parcelFolderId,
                  targetFolderId: targetSubfolderId,
                  newFileId: file.fileId,
                  docTypeTag: finalDocTypeLabel,
                  previousFileUrl: previousUrl
                });
                archivedOldCount += archRes.archivedCount;
              } catch {
                // ignore non-critical archive error
              }
            }
          }
        }

        // Attach canonical Google Drive view link to the database field
        const canonicalLink = file.webViewLink || `https://drive.google.com/file/d/${file.fileId}/view`;
        (updatedRec as any)[targetField] = canonicalLink;
        attachedLinksCount++;
      } catch (err: any) {
        failedFiles.push(`${file.name}: ${err?.message || 'Error'}`);
      }
    }

    // Recalculate QC Awal progress & kelengkapan berkas automatically
    const prog = computeQcAwalProgress(updatedRec);
    updatedRec.PROGRES_BERKAS_PERSEN = prog.percentLabel;
    updatedRec.STATUS_KELENGKAPAN_BERKAS = prog.statusKelengkapan;

    patchedByKey.set(parcel.recordKey, updatedRec);
  }

  const updatedFullRecords = allRecords.map(r => {
    const key = getRecordUniqueKey(r);
    return patchedByKey.get(key) || r;
  });

  return {
    updatedFullRecords,
    updatedParcelsCount: patchedByKey.size,
    attachedLinksCount,
    organizedFilesCount,
    archivedOldCount,
    failedFiles
  };
}
