export type UploadJobStatus = 'queued' | 'uploading' | 'retrying' | 'succeeded' | 'failed';

export type AdminModuleKey =
  | 'dashboard'
  | 'books'
  | 'batches'
  | 'sections'
  | 'content'
  | 'personnel'
  | 'references'
  | 'eresources'
  | 'email'
  | 'users'
  | 'analytics'
  | 'reports'
  | 'settings'
  | 'recycle-bin';

export interface SerializedFormPart {
  name: string;
  kind: 'text' | 'blob';
  textValue?: string;
  fileName?: string;
  mimeType?: string;
  bytesBase64?: string;
  blob?: Blob;
}

export interface UploadJobRecord {
  id: string;
  module: AdminModuleKey;
  label: string;
  endpoint: string;
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  payloadType: 'formdata' | 'json';
  formParts?: SerializedFormPart[];
  jsonBody?: string | null;
  idempotencyKey: string;
  status: UploadJobStatus;
  attempt: number;
  maxAttempts: number;
  nextRetryAt: number | null;
  lastStatus?: number;
  errorMessage?: string;
  revalidatePrefixes: string[];
  meta?: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

const META_STORAGE_KEY = 'jrmsu_upload_job_meta_v1';
const DB_NAME = 'jrmsu_admin_upload_jobs_v1';
const STORE_NAME = 'jobs';
const MAX_LOCALSTORAGE_BYTES = 2_500_000;
const MAX_SUCCEEDED_RECORDS = 60;
const IDB_OPEN_TIMEOUT_MS = 2500;
const IDB_TX_TIMEOUT_MS = 3000;

const inMemoryJobs = new Map<string, UploadJobRecord>();
const pendingStatusSet = new Set<UploadJobStatus>(['queued', 'uploading', 'retrying']);

const bytesToBase64 = (bytes: Uint8Array): string => {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
};

const base64ToBytes = (b64: string): Uint8Array => {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
};

const partToPersistable = async (part: SerializedFormPart): Promise<SerializedFormPart> => {
  if (part.kind === 'text') {
    return { name: part.name, kind: 'text', textValue: part.textValue ?? '' };
  }
  let bytesBase64 = part.bytesBase64;
  if (!bytesBase64 && part.blob) {
    const ab = await part.blob.arrayBuffer();
    bytesBase64 = bytesToBase64(new Uint8Array(ab));
  }
  return {
    name: part.name,
    kind: 'blob',
    fileName: part.fileName || 'upload.bin',
    mimeType: part.mimeType || 'application/octet-stream',
    bytesBase64,
    blob: part.blob,
  };
};

export const serializeFormDataParts = async (formData: FormData): Promise<SerializedFormPart[]> => {
  const parts: SerializedFormPart[] = [];
  const entries = Array.from(formData.entries());
  for (const [name, value] of entries) {
    if (typeof value === 'string') {
      parts.push({ name, kind: 'text', textValue: value });
    } else {
      const ab = await value.arrayBuffer();
      const mimeType = value.type || 'application/octet-stream';
      const fileName = 'name' in value && typeof value.name === 'string' && value.name ? value.name : 'upload.bin';
      parts.push({
        name,
        kind: 'blob',
        fileName,
        mimeType,
        bytesBase64: bytesToBase64(new Uint8Array(ab)),
        blob: new Blob([ab], { type: mimeType }),
      });
    }
  }
  return parts;
};

export const reconstructFormData = (parts: SerializedFormPart[] = []): FormData => {
  const form = new FormData();
  parts.forEach((part) => {
    if (part.kind === 'text') {
      form.append(part.name, part.textValue ?? '');
      return;
    }
    let blob: Blob | null = null;
    if (part.bytesBase64) {
      const bytes = base64ToBytes(part.bytesBase64);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      blob = new Blob([copy.buffer], { type: part.mimeType || 'application/octet-stream' });
    } else if (part.blob) {
      blob = part.blob.slice(0, part.blob.size, part.mimeType || part.blob.type || 'application/octet-stream');
    }
    if (blob) {
      form.append(part.name, blob, part.fileName || 'upload.bin');
    } else {
      throw new Error(
        `Upload attachment "${part.fileName || part.name}" could not be restored from local storage; please re-select the file and retry.`,
      );
    }
  });
  return form;
};

const getLocalStorage = (): Storage | null => {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof localStorage !== 'undefined') {
      return localStorage;
    }
  } catch {
    return null;
  }
  return null;
};

const readLocalRecords = (): UploadJobRecord[] => {
  const storage = getLocalStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(META_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is UploadJobRecord => typeof item === 'object' && item !== null && 'id' in item);
  } catch {
    return [];
  }
};

const stripBlobsForJson = (job: UploadJobRecord, includeSmallBytes: boolean): UploadJobRecord => ({
  ...job,
  formParts: job.formParts?.map((part) =>
    part.kind === 'text'
      ? { name: part.name, kind: 'text', textValue: part.textValue }
      : {
          name: part.name,
          kind: 'blob',
          fileName: part.fileName,
          mimeType: part.mimeType,
          bytesBase64: includeSmallBytes ? part.bytesBase64 : undefined,
        },
  ),
});

const stripSucceededPayloads = (job: UploadJobRecord): UploadJobRecord =>
  job.status === 'succeeded' ? stripBlobsForJson(job, false) : job;

const enforceSucceededRecordCap = (jobs: UploadJobRecord[]): UploadJobRecord[] => {
  const succeeded = jobs
    .filter((j) => j.status === 'succeeded')
    .sort((a, b) => a.updatedAt - b.updatedAt || a.createdAt - b.createdAt);
  if (succeeded.length <= MAX_SUCCEEDED_RECORDS) {
    return jobs;
  }
  const evictIds = new Set(
    succeeded.slice(0, succeeded.length - MAX_SUCCEEDED_RECORDS).map((j) => j.id),
  );
  evictIds.forEach((id) => inMemoryJobs.delete(id));
  return jobs.filter((j) => !evictIds.has(j.id));
};

const writeLocalRecords = (jobs: UploadJobRecord[]): void => {
  const storage = getLocalStorage();
  if (!storage) return;

  const normalized = enforceSucceededRecordCap(jobs).map((job) =>
    job.status === 'succeeded' ? stripBlobsForJson(job, false) : stripBlobsForJson(job, true),
  );

  // Evict oldest terminal 'succeeded' records first, then oldest 'failed' records;
  // NEVER strip bytesBase64 from pending ('queued' | 'uploading' | 'retrying') jobs.
  let candidate = [...normalized];
  let serialized = JSON.stringify(candidate);

  if (serialized.length > MAX_LOCALSTORAGE_BYTES) {
    const succeededByAge = candidate
      .filter((j) => j.status === 'succeeded')
      .sort((a, b) => a.updatedAt - b.updatedAt || a.createdAt - b.createdAt);
    for (const oldSucceeded of succeededByAge) {
      if (serialized.length <= MAX_LOCALSTORAGE_BYTES) break;
      candidate = candidate.filter((j) => j.id !== oldSucceeded.id);
      serialized = JSON.stringify(candidate);
    }
  }

  if (serialized.length > MAX_LOCALSTORAGE_BYTES) {
    const failedByAge = candidate
      .filter((j) => j.status === 'failed')
      .sort((a, b) => a.updatedAt - b.updatedAt || a.createdAt - b.createdAt);
    for (const oldFailed of failedByAge) {
      if (serialized.length <= MAX_LOCALSTORAGE_BYTES) break;
      candidate = candidate.filter((j) => j.id !== oldFailed.id);
      serialized = JSON.stringify(candidate);
    }
  }

  try {
    storage.setItem(META_STORAGE_KEY, serialized);
  } catch {
    try {
      const pendingOnly = candidate.filter((j) => pendingStatusSet.has(j.status));
      storage.setItem(META_STORAGE_KEY, JSON.stringify(pendingOnly));
    } catch {
      // Ignore quota exceeded without corrupting pending job blobs
    }
  }
};

const openIdb = async (): Promise<IDBDatabase | null> => {
  if (typeof indexedDB === 'undefined') return null;
  return await new Promise<IDBDatabase | null>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (db: IDBDatabase | null): void => {
      if (settled) {
        if (db) {
          try {
            db.close();
          } catch {
            // Ignore close error after timeout
          }
        }
        return;
      }
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      resolve(db);
    };

    timer = setTimeout(() => {
      finish(null);
    }, IDB_OPEN_TIMEOUT_MS);

    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => finish(request.result);
      request.onerror = () => finish(null);
      request.onblocked = () => finish(null);
    } catch {
      finish(null);
    }
  });
};

const removeJobAsync = async (id: string): Promise<void> => {
  const db = await openIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      try {
        db.close();
      } catch {
        // Ignore close error
      }
      resolve();
    };

    timer = setTimeout(finish, IDB_TX_TIMEOUT_MS);

    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = finish;
      tx.onerror = finish;
      tx.onabort = finish;
    } catch {
      finish();
    }
  });
};

const syncFromStorageIfNeeded = (): void => {
  if (inMemoryJobs.size > 0) return;
  const stored = readLocalRecords();
  stored.forEach((job) => {
    inMemoryJobs.set(job.id, stripSucceededPayloads(job));
  });
};

export const uploadJobStore = {
  getJobs: (): UploadJobRecord[] => {
    syncFromStorageIfNeeded();
    return Array.from(inMemoryJobs.values()).sort((a, b) => a.createdAt - b.createdAt);
  },

  getPendingJobs: (): UploadJobRecord[] =>
    uploadJobStore.getJobs().filter((job) => pendingStatusSet.has(job.status)),

  getJob: (id: string): UploadJobRecord | undefined => {
    syncFromStorageIfNeeded();
    return inMemoryJobs.get(id);
  },

  putJob: (job: UploadJobRecord): UploadJobRecord => {
    syncFromStorageIfNeeded();
    const clonedBase: UploadJobRecord = {
      ...job,
      revalidatePrefixes: [...job.revalidatePrefixes],
      formParts: job.formParts?.map((p) => ({ ...p })),
      meta: job.meta ? { ...job.meta } : undefined,
    };
    const cloned = stripSucceededPayloads(clonedBase);
    inMemoryJobs.set(cloned.id, cloned);
    const trimmed = enforceSucceededRecordCap(uploadJobStore.getJobs());
    writeLocalRecords(trimmed);
    if (cloned.status === 'succeeded') {
      void removeJobAsync(cloned.id);
    }
    return cloned;
  },

  persistJobAsync: async (job: UploadJobRecord): Promise<UploadJobRecord> => {
    if (job.status === 'succeeded') {
      const saved = uploadJobStore.putJob(job);
      await removeJobAsync(saved.id);
      return saved;
    }

    const persistedParts = job.formParts
      ? await Promise.all(job.formParts.map((part) => partToPersistable(part)))
      : undefined;
    const saved = uploadJobStore.putJob({ ...job, formParts: persistedParts });

    const db = await openIdb();
    if (db) {
      await new Promise<void>((resolve) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;

        const finish = (): void => {
          if (settled) return;
          settled = true;
          if (timer !== undefined) {
            clearTimeout(timer);
          }
          try {
            db.close();
          } catch {
            // Ignore close error
          }
          resolve();
        };

        timer = setTimeout(finish, IDB_TX_TIMEOUT_MS);

        try {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).put(stripBlobsForJson(saved, true));
          tx.oncomplete = finish;
          tx.onerror = finish;
          tx.onabort = finish;
        } catch {
          finish();
        }
      });
    }
    return saved;
  },

  hydrateFromIndexedDb: async (): Promise<UploadJobRecord[]> => {
    syncFromStorageIfNeeded();
    const db = await openIdb();
    if (!db) {
      return uploadJobStore.getJobs();
    }
    const idbJobs = await new Promise<UploadJobRecord[]>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const finish = (jobs: UploadJobRecord[]): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) {
          clearTimeout(timer);
        }
        try {
          db.close();
        } catch {
          // Ignore close error
        }
        resolve(jobs);
      };

      timer = setTimeout(() => {
        finish([]);
      }, IDB_TX_TIMEOUT_MS);

      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => {
          const result = Array.isArray(req.result) ? (req.result as UploadJobRecord[]) : [];
          finish(result);
        };
        req.onerror = () => finish([]);
        tx.onerror = () => finish([]);
        tx.onabort = () => finish([]);
      } catch {
        finish([]);
      }
    });

    idbJobs.forEach((rawIdbJob) => {
      const idbJob = stripSucceededPayloads(rawIdbJob);
      if (idbJob.status === 'succeeded') {
        void removeJobAsync(idbJob.id);
      }
      const local = inMemoryJobs.get(idbJob.id);
      if (!local || idbJob.updatedAt >= local.updatedAt) {
        inMemoryJobs.set(idbJob.id, idbJob);
      } else if (!local.formParts?.length && idbJob.formParts?.length) {
        inMemoryJobs.set(idbJob.id, { ...local, formParts: idbJob.formParts });
      }
    });
    writeLocalRecords(uploadJobStore.getJobs());
    return uploadJobStore.getJobs();
  },

  deleteJob: (id: string): void => {
    syncFromStorageIfNeeded();
    inMemoryJobs.delete(id);
    writeLocalRecords(uploadJobStore.getJobs());
    void removeJobAsync(id);
  },

  clearJobs: (): void => {
    inMemoryJobs.clear();
    const storage = getLocalStorage();
    if (storage) {
      try {
        storage.removeItem(META_STORAGE_KEY);
      } catch {
        // Ignore
      }
    }
  },

  resetMemoryOnlyForTests: (): void => {
    inMemoryJobs.clear();
  },
};
