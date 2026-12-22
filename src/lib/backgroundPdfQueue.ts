import { type LandRecord, type InventoryFormPdfConfig } from '../types';
import { generateInventoryPDF } from './pdfGenerator';
import {
  buildSanitizedFileName,
  findOrCreateFolder,
  getOrCreateParcelFolderHierarchy,
  uploadFileToDrive,
  archiveReplacedParcelFiles,
  PARCEL_ARCHIVE_SUBFOLDER
} from './googleApi';
import { getRecordUniqueKey } from './parcelManagement';
import { markFormInventPrintCompleted } from './printQueueStorage';

export type BackgroundPdfJobMode = 'download' | 'drive';
export type BackgroundPdfJobStatus = 'queued' | 'running' | 'success' | 'error';

export interface BackgroundPdfJob {
  id: string;
  mode: BackgroundPdfJobMode;
  status: BackgroundPdfJobStatus;
  recordCode: string;
  recordName: string;
  desa: string;
  fileName: string;
  stepText: string;
  createdAt: number;
  finishedAt?: number;
  blobUrl?: string;
  driveFileUrl?: string;
  driveFolderUrl?: string;
  note?: string;
  errorText?: string;
}

export interface EnqueueBackgroundPdfJobParams {
  mode: BackgroundPdfJobMode;
  record: LandRecord;
  allRecords?: LandRecord[];
  activeProjectId?: string;
  activeProjectName?: string;
  inventoryPdfConfig?: InventoryFormPdfConfig;
  loadedGeoJSONs?: any[];
  uploadsFolderId?: string;
  accessToken?: string | null;
  onUpdateRecord?: (updatedRecord: LandRecord) => Promise<void>;
}

interface InternalJobEntry {
  job: BackgroundPdfJob;
  params: EnqueueBackgroundPdfJobParams;
}

const listeners = new Set<(jobs: BackgroundPdfJob[]) => void>();
let entries: InternalJobEntry[] = [];
let isProcessing = false;

function emit() {
  const snapshot = entries.map(e => ({ ...e.job }));
  listeners.forEach(fn => {
    try {
      fn(snapshot);
    } catch {}
  });
}

function updateJob(id: string, patch: Partial<BackgroundPdfJob>) {
  entries = entries.map(e =>
    e.job.id === id ? { ...e, job: { ...e.job, ...patch } } : e
  );
  emit();
}

export function getBackgroundPdfJobs(): BackgroundPdfJob[] {
  return entries.map(e => ({ ...e.job }));
}

export function subscribeBackgroundPdfJobs(listener: (jobs: BackgroundPdfJob[]) => void): () => void {
  listeners.add(listener);
  listener(getBackgroundPdfJobs());
  return () => {
    listeners.delete(listener);
  };
}

export function dismissBackgroundPdfJob(id: string): void {
  const target = entries.find(e => e.job.id === id);
  if (target?.job.blobUrl) {
    try {
      URL.revokeObjectURL(target.job.blobUrl);
    } catch {}
  }
  entries = entries.filter(e => e.job.id !== id);
  emit();
}

export function clearCompletedBackgroundPdfJobs(): void {
  entries.forEach(e => {
    if ((e.job.status === 'success' || e.job.status === 'error') && e.job.blobUrl) {
      try {
        URL.revokeObjectURL(e.job.blobUrl);
      } catch {}
    }
  });
  entries = entries.filter(e => e.job.status === 'queued' || e.job.status === 'running');
  emit();
}

function triggerBlobDownload(blobUrl: string, fileName: string) {
  try {
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = fileName;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    window.setTimeout(() => {
      try {
        document.body.removeChild(a);
      } catch {}
    }, 300);
  } catch (e) {
    console.warn('[BackgroundPdfQueue] Auto download gagal, user dapat klik Unduh Ulang:', e);
  }
}

async function processQueue() {
  if (isProcessing) return;
  isProcessing = true;

  try {
    while (true) {
      const next = entries.find(e => e.job.status === 'queued');
      if (!next) break;

      const { job, params } = next;
      const {
        mode,
        record,
        allRecords,
        activeProjectId,
        activeProjectName,
        inventoryPdfConfig,
        loadedGeoJSONs,
        uploadsFolderId,
        accessToken,
        onUpdateRecord
      } = params;

      try {
        updateJob(job.id, {
          status: 'running',
          stepText: 'Merender Citra Drone COG, 4 foto & 4 halaman PDF...'
        });

        const assetWarnings: string[] = [];
        const docInstance = await generateInventoryPDF(
          record,
          activeProjectName || 'KOMPENSASI JALUR TRANSMISI',
          {
            pdfConfig: inventoryPdfConfig,
            projectId: activeProjectId,
            projectGeoJSONs: loadedGeoJSONs,
            allRecords,
            accessToken,
            strictAssetRender: mode === 'drive',
            onAssetWarnings: (warns) => {
              assetWarnings.push(...warns);
            }
          }
        );

        const pdfBlob = docInstance.output('blob');
        const blobUrl = URL.createObjectURL(pdfBlob);

        if (mode === 'download') {
          updateJob(job.id, {
            stepText: 'Mengunduh berkas PDF ke perangkat...'
          });
          triggerBlobDownload(blobUrl, job.fileName);
          updateJob(job.id, {
            status: 'success',
            blobUrl,
            stepText:
              assetWarnings.length > 0
                ? 'Selesai diunduh (ada aset gagal termuat!)'
                : 'Selesai diunduh!',
            note:
              assetWarnings.length > 0
                ? `Peringatan sinyal: ${assetWarnings.join('; ')}. Disarankan Ajukan Cetak ke Admin Kantor.`
                : undefined,
            finishedAt: Date.now()
          });
        } else {
          // mode === 'drive'
          const validToken =
            accessToken && accessToken !== 'GUEST_BYPASS' && accessToken !== 'null'
              ? accessToken
              : null;
          if (!validToken) {
            throw new Error('Koneksi Google Drive belum aktif. Hubungkan akun Google terlebih dahulu.');
          }

          updateJob(job.id, {
            stepText: 'Menyiapkan folder "4. Form Invent" di Google Drive...'
          });

          const mainFolderId =
            uploadsFolderId || (await findOrCreateFolder(validToken, 'SIP_Berkas_Pertanahan_Desa'));
          const hierarchy = await getOrCreateParcelFolderHierarchy(
            validToken,
            mainFolderId,
            record,
            '4. Form Invent'
          );

          updateJob(job.id, {
            stepText: 'Mengunggah PDF ke Google Drive & mengarsipkan versi lama...'
          });

          const pdfFile = new File([pdfBlob], job.fileName, { type: 'application/pdf' });
          const uploadRes = await uploadFileToDrive(
            validToken,
            pdfFile,
            'FORM_INVENT',
            record,
            hierarchy.targetFolderId
          );

          const archiveRes = await archiveReplacedParcelFiles({
            accessToken: validToken,
            parcelFolderId: hierarchy.parcelFolderId,
            targetFolderId: hierarchy.targetFolderId,
            newFileId: uploadRes.fileId,
            docTypeTag: 'FORM_INVENT'
          });

          if (onUpdateRecord && hierarchy.parcelFolderId && record.DRIVE_FOLDER_ID !== hierarchy.parcelFolderId) {
            try {
              await onUpdateRecord({
                ...record,
                DRIVE_FOLDER_ID: hierarchy.parcelFolderId
              });
            } catch (err) {
              console.warn('[BackgroundPdfQueue] Gagal sync DRIVE_FOLDER_ID:', err);
            }
          }

          const archiveNote =
            archiveRes.archivedCount > 0
              ? `${archiveRes.archivedCount} versi lama diarsipkan ke "${PARCEL_ARCHIVE_SUBFOLDER}"`
              : undefined;

          if (activeProjectId) {
            void markFormInventPrintCompleted(
              activeProjectId,
              [getRecordUniqueKey(record)],
              'Push Background Queue'
            ).catch(() => {});
          }

          updateJob(job.id, {
            status: 'success',
            blobUrl,
            driveFileUrl: uploadRes.webViewLink,
            driveFolderUrl: `https://drive.google.com/drive/folders/${hierarchy.targetFolderId}`,
            stepText: 'Tersimpan di Google Drive (4. Form Invent)!',
            note: archiveNote,
            finishedAt: Date.now()
          });
        }
      } catch (err: any) {
        console.error('[BackgroundPdfQueue] Job failed:', err);
        updateJob(job.id, {
          status: 'error',
          stepText: 'Gagal memproses PDF',
          errorText: err?.message || 'Terjadi kesalahan saat membuat PDF.',
          finishedAt: Date.now()
        });
      }
    }
  } finally {
    isProcessing = false;
  }
}

export function enqueueBackgroundPdfJob(params: EnqueueBackgroundPdfJobParams): BackgroundPdfJob {
  const fileName = buildSanitizedFileName('FORM_INVENT', params.record, 'pdf');
  const job: BackgroundPdfJob = {
    id: `pdf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    mode: params.mode,
    status: 'queued',
    recordCode: params.record.CODE || params.record.NOBID || 'BIDANG',
    recordName: params.record.NAMA || '-',
    desa: params.record.DESA || '-',
    fileName,
    stepText: 'Menunggu antrean latar belakang...',
    createdAt: Date.now()
  };

  // Prepend newest on top for immediate visibility, keep at most 12 history items
  entries = [{ job, params }, ...entries].slice(0, 12);
  emit();
  void processQueue();
  return job;
}
