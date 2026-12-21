import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { db } from './firebase';

export type PrintJobStatus = 'PENDING' | 'COMPLETED';

export interface FormInventPrintJob {
  id: string;
  projectId: string;
  recordKey: string;
  code: string;
  desa: string;
  span: string;
  nobid: string;
  nama: string;
  requestedBy: string;
  requestedAt: string;
  status: PrintJobStatus;
  completedAt?: string;
  completedBy?: string;
  note?: string;
}

const PRINT_QUEUE_COLLECTION = 'form_invent_print_queue';

function sanitizeDocPart(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .slice(0, 120) || 'unknown';
}

export function buildPrintJobDocId(projectId: string, recordKey: string): string {
  return `${sanitizeDocPart(projectId)}__${sanitizeDocPart(recordKey)}`;
}

/**
 * Subscribe live ke antrean cetak Form Invent untuk 1 project.
 * Payload sengaja sangat ringan (< 1 KB per item) agar tim lapangan ber-sinyal lemah tetap bisa mengajukan/cek status.
 */
export function subscribeFormInventPrintQueue(
  projectId: string,
  callback: (jobs: FormInventPrintJob[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  if (!projectId) {
    callback([]);
    return () => {};
  }

  const q = query(
    collection(db, PRINT_QUEUE_COLLECTION),
    where('projectId', '==', projectId)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const jobs: FormInventPrintJob[] = [];
      snapshot.forEach((snap) => {
        const data = snap.data() as Partial<FormInventPrintJob>;
        jobs.push({
          id: snap.id,
          projectId: String(data.projectId || projectId),
          recordKey: String(data.recordKey || ''),
          code: String(data.code || ''),
          desa: String(data.desa || ''),
          span: String(data.span || ''),
          nobid: String(data.nobid || ''),
          nama: String(data.nama || ''),
          requestedBy: String(data.requestedBy || ''),
          requestedAt: String(data.requestedAt || ''),
          status: data.status === 'COMPLETED' ? 'COMPLETED' : 'PENDING',
          completedAt: data.completedAt ? String(data.completedAt) : undefined,
          completedBy: data.completedBy ? String(data.completedBy) : undefined,
          note: data.note ? String(data.note) : undefined,
        });
      });

      jobs.sort((a, b) => {
        if (a.status !== b.status) return a.status === 'PENDING' ? -1 : 1;
        return b.requestedAt.localeCompare(a.requestedAt);
      });

      callback(jobs);
    },
    (err) => {
      console.error('subscribeFormInventPrintQueue error:', err);
      if (onError) onError(err);
    }
  );
}

/**
 * Mengajukan atau memperbarui permohonan cetak Form Invent dari tim lapangan ke Admin kantor.
 * Menggunakan doc ID deterministik `${projectId}__${recordKey}` supaya tidak duplikat untuk bidang yang sama.
 */
export async function enqueueFormInventPrintRequest(params: {
  projectId: string;
  recordKey: string;
  code: string;
  desa: string;
  span: string;
  nobid: string;
  nama: string;
  requestedBy: string;
  note?: string;
}): Promise<string> {
  const { projectId, recordKey, code, desa, span, nobid, nama, requestedBy, note } = params;
  if (!projectId || !recordKey) {
    throw new Error('Project ID dan Record Key wajib ada untuk mengajukan antrean cetak.');
  }

  const docId = buildPrintJobDocId(projectId, recordKey);
  const payload: Omit<FormInventPrintJob, 'id' | 'completedAt' | 'completedBy'> & {
    completedAt?: string | null;
    completedBy?: string | null;
  } = {
    projectId,
    recordKey,
    code: String(code || recordKey),
    desa: String(desa || '-'),
    span: String(span || '-'),
    nobid: String(nobid || '-'),
    nama: String(nama || '-'),
    requestedBy: String(requestedBy || 'Tim Lapangan'),
    requestedAt: new Date().toISOString(),
    status: 'PENDING',
    note: note ? String(note).slice(0, 240) : '',
    completedAt: null,
    completedBy: null,
  };

  await setDoc(doc(db, PRINT_QUEUE_COLLECTION, docId), payload, { merge: true });
  return docId;
}

/**
 * Mengajukan banyak bidang sekaligus ke antrean cetak Admin kantor.
 */
export async function enqueueBatchFormInventPrintRequests(
  projectId: string,
  items: Array<{
    recordKey: string;
    code: string;
    desa: string;
    span: string;
    nobid: string;
    nama: string;
  }>,
  requestedBy: string,
  note?: string
): Promise<number> {
  if (!projectId || items.length === 0) return 0;

  const now = new Date().toISOString();
  const cleanNote = note ? String(note).slice(0, 240) : '';
  const batch = writeBatch(db);
  let count = 0;

  for (const item of items) {
    if (!item.recordKey) continue;
    const docId = buildPrintJobDocId(projectId, item.recordKey);
    batch.set(
      doc(db, PRINT_QUEUE_COLLECTION, docId),
      {
        projectId,
        recordKey: item.recordKey,
        code: String(item.code || item.recordKey),
        desa: String(item.desa || '-'),
        span: String(item.span || '-'),
        nobid: String(item.nobid || '-'),
        nama: String(item.nama || '-'),
        requestedBy: String(requestedBy || 'Tim Lapangan'),
        requestedAt: now,
        status: 'PENDING',
        note: cleanNote,
        completedAt: null,
        completedBy: null,
      },
      { merge: true }
    );
    count++;
  }

  if (count > 0) {
    await batch.commit();
  }
  return count;
}

/**
 * Menandai antrean cetak PENDING yang cocok dengan recordKeys sebagai COMPLETED
 * setelah PDF Form Invent selesai dicetak & di-push ke Drive oleh Admin.
 * Hanya memperbarui dokumen PENDING yang memang ada agar tidak membuat entri kosong baru.
 */
export async function markFormInventPrintCompleted(
  projectId: string,
  recordKeys: string[],
  completedBy: string
): Promise<number> {
  if (!projectId || recordKeys.length === 0) return 0;

  const keySet = new Set(recordKeys.filter(Boolean));
  if (keySet.size === 0) return 0;

  const q = query(
    collection(db, PRINT_QUEUE_COLLECTION),
    where('projectId', '==', projectId),
    where('status', '==', 'PENDING')
  );
  const snap = await getDocs(q);
  const matchedDocRefs = snap.docs
    .filter((d) => {
      const rk = String((d.data() as Partial<FormInventPrintJob>)?.recordKey || '');
      return rk && keySet.has(rk);
    })
    .map((d) => d.ref);

  if (matchedDocRefs.length === 0) return 0;

  const now = new Date().toISOString();
  const cleanBy = String(completedBy || 'Admin Kantor');

  for (let i = 0; i < matchedDocRefs.length; i += 400) {
    const chunk = matchedDocRefs.slice(i, i + 400);
    const batch = writeBatch(db);
    for (const ref of chunk) {
      batch.update(ref, {
        status: 'COMPLETED',
        completedAt: now,
        completedBy: cleanBy,
      });
    }
    await batch.commit();
  }
  return matchedDocRefs.length;
}

export async function removeFormInventPrintRequest(jobId: string): Promise<void> {
  if (!jobId) return;
  await deleteDoc(doc(db, PRINT_QUEUE_COLLECTION, jobId));
}

export async function reopenFormInventPrintRequest(jobId: string, requestedBy: string): Promise<void> {
  if (!jobId) return;
  await updateDoc(doc(db, PRINT_QUEUE_COLLECTION, jobId), {
    status: 'PENDING',
    requestedBy: String(requestedBy || 'Tim Lapangan'),
    requestedAt: new Date().toISOString(),
    completedAt: null,
    completedBy: null,
  });
}
