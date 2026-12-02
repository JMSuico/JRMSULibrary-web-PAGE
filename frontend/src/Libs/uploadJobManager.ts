import { useEffect, useState } from 'react';
import {
  reconstructFormData,
  serializeFormDataParts,
  uploadJobStore,
  type AdminModuleKey,
  type UploadJobRecord,
} from './uploadJobStore';
import { revalidateCacheByPrefix } from './swrCache';
import { removeToastExternal, upsertToastExternal } from '../Hooks/useToast';

export const UPLOAD_JOB_CONCURRENCY = 2;

export interface EnqueueUploadJobInput {
  module?: AdminModuleKey;
  label?: string;
  actionLabel?: string;
  endpoint: string;
  method?: 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  formData?: FormData;
  jsonBody?: unknown;
  idempotencyKey?: string;
  maxAttempts?: number;
  revalidatePrefixes?: string[];
  meta?: Record<string, unknown>;
  onSuccess?: (result: unknown, job: UploadJobRecord) => void;
  onError?: (error: Error, job: UploadJobRecord) => void;
}

interface RetryConfig {
  baseBackoffMs: number;
  maxRetryAfterMs: number;
}

interface JobCallbackEntry {
  onSuccess?: (result: unknown, job: UploadJobRecord) => void;
  onError?: (error: Error, job: UploadJobRecord) => void;
  resolve?: (result: unknown) => void;
  reject?: (err: Error) => void;
}

const DEFAULT_RETRY_CONFIG: RetryConfig = {
  baseBackoffMs: 600,
  maxRetryAfterMs: 15000,
};

let retryConfig: RetryConfig = { ...DEFAULT_RETRY_CONFIG };
let activeWorkers = 0;
let csrfRefreshInFlight: Promise<void> | null = null;
const scheduledRetryTimers = new Set<ReturnType<typeof setTimeout>>();
const idleWaiters = new Set<() => void>();
const subscribers = new Set<(jobs: UploadJobRecord[]) => void>();
const callbackRegistry = new Map<string, JobCallbackEntry>();
const completionPromises = new Map<string, Promise<unknown>>();
let autoListenersInitialized = false;

const isRetryableStatus = (status: number): boolean =>
  status === 429 || status === 408 || status >= 500;

const notifyJobSubscribers = (): void => {
  const snapshot = uploadJobStore.getJobs();
  subscribers.forEach((listener) => listener(snapshot));
};

const checkIfIdle = (): void => {
  const pending = uploadJobStore.getPendingJobs();
  if (activeWorkers === 0 && pending.length === 0 && scheduledRetryTimers.size === 0) {
    idleWaiters.forEach((resolve) => resolve());
    idleWaiters.clear();
  }
};

const getCsrfTokenFromCookie = (): string => {
  try {
    if (typeof document === 'undefined' || !document.cookie) return '';
    const match = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : '';
  } catch {
    return '';
  }
};

const ensureFreshCsrfToken = async (): Promise<void> => {
  if (!csrfRefreshInFlight) {
    csrfRefreshInFlight = (async () => {
      try {
        await fetch('/api/csrf/', { method: 'GET', credentials: 'include' });
      } catch {
        // Ignore network failure while refreshing CSRF cookie
      } finally {
        csrfRefreshInFlight = null;
      }
    })();
  }
  await csrfRefreshInFlight;
};

const normalizeApiUrl = (endpoint: string): string => {
  if (endpoint.startsWith('/api/') || endpoint === '/api' || endpoint.startsWith('http')) {
    return endpoint;
  }
  return endpoint.startsWith('/') ? `/api${endpoint}` : `/api/${endpoint}`;
};

const buildLoadingToastMessage = (job: UploadJobRecord): string => {
  if (job.status === 'retrying') {
    return `Retrying upload: ${job.label}...`;
  }
  return `Uploading ${job.label}...`;
};

const emitLoadingToast = (job: UploadJobRecord): void => {
  upsertToastExternal(`upload-job:${job.id}`, buildLoadingToastMessage(job), 'loading');
};

const emitTerminalSuccessToast = (job: UploadJobRecord): void => {
  upsertToastExternal(
    `upload-job:${job.id}`,
    `${job.label} uploaded successfully`,
    'success',
    { durationMs: 3500 },
  );
};

const emitTerminalErrorToast = (job: UploadJobRecord, message: string): void => {
  upsertToastExternal(
    `upload-job:${job.id}`,
    `Failed to upload ${job.label}: ${message}`,
    'error',
    { durationMs: 6000 },
  );
};

const parseRetryDelayMs = (res: Response | null, attempt: number): number => {
  if (res) {
    const retryAfter = res.headers?.get?.('Retry-After');
    if (retryAfter) {
      const seconds = Number(retryAfter);
      if (Number.isFinite(seconds) && seconds > 0) {
        return Math.min(seconds * 1000, retryConfig.maxRetryAfterMs);
      }
    }
  }
  const exp = retryConfig.baseBackoffMs * Math.pow(2, Math.max(0, attempt - 1));
  return Math.min(exp, retryConfig.maxRetryAfterMs);
};

const isOnlineNow = (): boolean => {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
      return navigator.onLine;
    }
  } catch {
    // Ignore
  }
  return true;
};

const extractErrorMessage = async (res: Response): Promise<string> => {
  try {
    const data: unknown = await res.json();
    if (typeof data === 'object' && data !== null) {
      const record = data as Record<string, unknown>;
      if (typeof record.error === 'string' && record.error) return record.error;
      if (typeof record.detail === 'string' && record.detail) return record.detail;
      if (typeof record.message === 'string' && record.message) return record.message;
      const firstKey = Object.keys(record)[0];
      if (firstKey && Array.isArray(record[firstKey]) && record[firstKey].length > 0) {
        return String(record[firstKey][0]);
      }
    }
  } catch {
    // Ignore parse error
  }
  return res.statusText || `HTTP Error ${res.status}`;
};

class NonRetryableUploadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NonRetryableUploadError';
  }
}

const executeSingleJob = async (jobId: string): Promise<void> => {
  const initialJob = uploadJobStore.getJob(jobId);
  if (!initialJob || initialJob.status === 'succeeded' || initialJob.status === 'failed') {
    return;
  }

  const attemptNum = initialJob.attempt + 1;
  const activeJob = uploadJobStore.putJob({
    ...initialJob,
    status: 'uploading',
    attempt: attemptNum,
    updatedAt: Date.now(),
  });
  notifyJobSubscribers();
  emitLoadingToast(activeJob);

  const url = normalizeApiUrl(activeJob.endpoint);

  const sendAttempt = async (): Promise<Response> => {
    const csrf = getCsrfTokenFromCookie();
    const headers: Record<string, string> = {
      'X-Idempotency-Key': activeJob.idempotencyKey,
    };
    if (csrf) {
      headers['X-CSRFToken'] = csrf;
    }

    let body: BodyInit | undefined;
    if (activeJob.payloadType === 'formdata') {
      try {
        body = reconstructFormData(activeJob.formParts);
      } catch (err: unknown) {
        const msg =
          err instanceof Error && err.message
            ? err.message
            : 'Upload attachment could not be restored from local storage; please re-select the file and retry.';
        throw new NonRetryableUploadError(msg);
      }
    } else if (activeJob.jsonBody !== undefined && activeJob.jsonBody !== null) {
      headers['Content-Type'] = 'application/json';
      body = activeJob.jsonBody;
    }

    return await fetch(url, {
      method: activeJob.method,
      headers,
      body,
      credentials: 'include',
      cache: 'no-store',
    });
  };

  let response: Response | null = null;
  try {
    response = await sendAttempt();
    if (response.status === 403 && attemptNum === 1) {
      await ensureFreshCsrfToken();
      response = await sendAttempt();
    }

    if (response.ok) {
      let parsedBody: unknown = null;
      if (response.status !== 204) {
        try {
          parsedBody = await response.json();
        } catch {
          parsedBody = null;
        }
      }

      const completedJob = uploadJobStore.putJob({
        ...activeJob,
        status: 'succeeded',
        lastStatus: response.status,
        nextRetryAt: null,
        errorMessage: undefined,
        updatedAt: Date.now(),
      });

      emitTerminalSuccessToast(completedJob);

      const cb = callbackRegistry.get(jobId);
      try {
        cb?.onSuccess?.(parsedBody, completedJob);
      } catch {
        // Do not fail or retry a job already confirmed on the server
      }
      cb?.resolve?.(parsedBody);
      callbackRegistry.delete(jobId);
      completionPromises.delete(jobId);

      completedJob.revalidatePrefixes.forEach((prefix) => revalidateCacheByPrefix(prefix));
      if (typeof window !== 'undefined' && response.status !== 202) {
        window.dispatchEvent(new CustomEvent('cms_updated'));
      }

      notifyJobSubscribers();
      return;
    }

    const errMsg = await extractErrorMessage(response);
    if (isRetryableStatus(response.status) && attemptNum < activeJob.maxAttempts) {
      const delayMs = parseRetryDelayMs(response, attemptNum);
      const retryingJob = uploadJobStore.putJob({
        ...activeJob,
        status: 'retrying',
        lastStatus: response.status,
        nextRetryAt: Date.now() + delayMs,
        errorMessage: errMsg,
        updatedAt: Date.now(),
      });
      emitLoadingToast(retryingJob);
      notifyJobSubscribers();

      const timer = setTimeout(() => {
        scheduledRetryTimers.delete(timer);
        const current = uploadJobStore.getJob(jobId);
        if (current && current.status === 'retrying') {
          uploadJobStore.putJob({ ...current, status: 'queued', updatedAt: Date.now() });
          notifyJobSubscribers();
          pumpQueue();
        }
        checkIfIdle();
      }, delayMs);
      scheduledRetryTimers.add(timer);
      return;
    }

    const failedJob = uploadJobStore.putJob({
      ...activeJob,
      status: 'failed',
      lastStatus: response.status,
      nextRetryAt: null,
      errorMessage: errMsg,
      updatedAt: Date.now(),
    });
    emitTerminalErrorToast(failedJob, errMsg);
    const errorObj = new Error(errMsg);
    const cb = callbackRegistry.get(jobId);
    cb?.onError?.(errorObj, failedJob);
    cb?.reject?.(errorObj);
    callbackRegistry.delete(jobId);
    completionPromises.delete(jobId);
    notifyJobSubscribers();
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : 'Network connection lost';
    const isNonRetryable = err instanceof NonRetryableUploadError;
    if (!isNonRetryable && attemptNum < activeJob.maxAttempts) {
      const delayMs = parseRetryDelayMs(null, attemptNum);
      const retryingJob = uploadJobStore.putJob({
        ...activeJob,
        status: 'retrying',
        nextRetryAt: Date.now() + delayMs,
        errorMessage: errMsg,
        updatedAt: Date.now(),
      });
      emitLoadingToast(retryingJob);
      notifyJobSubscribers();

      const timer = setTimeout(() => {
        scheduledRetryTimers.delete(timer);
        const current = uploadJobStore.getJob(jobId);
        if (current && current.status === 'retrying') {
          uploadJobStore.putJob({ ...current, status: 'queued', updatedAt: Date.now() });
          notifyJobSubscribers();
          pumpQueue();
        }
        checkIfIdle();
      }, delayMs);
      scheduledRetryTimers.add(timer);
      return;
    }

    const failedJob = uploadJobStore.putJob({
      ...activeJob,
      status: 'failed',
      nextRetryAt: null,
      errorMessage: errMsg,
      updatedAt: Date.now(),
    });
    emitTerminalErrorToast(failedJob, errMsg);
    const errorObj = err instanceof Error ? err : new Error(errMsg);
    const cb = callbackRegistry.get(jobId);
    cb?.onError?.(errorObj, failedJob);
    cb?.reject?.(errorObj);
    callbackRegistry.delete(jobId);
    completionPromises.delete(jobId);
    notifyJobSubscribers();
  }
};

const pumpQueue = (): void => {
  if (!isOnlineNow()) {
    checkIfIdle();
    return;
  }

  while (activeWorkers < UPLOAD_JOB_CONCURRENCY) {
    const nextJob = uploadJobStore
      .getJobs()
      .find((job) => job.status === 'queued');
    if (!nextJob) break;

    activeWorkers += 1;
    void executeSingleJob(nextJob.id).finally(() => {
      activeWorkers -= 1;
      pumpQueue();
      checkIfIdle();
    });
  }
  checkIfIdle();
};

const ensureOnlineListener = (): void => {
  if (autoListenersInitialized || typeof window === 'undefined') return;
  autoListenersInitialized = true;
  window.addEventListener('online', () => {
    void resumePendingUploadJobs();
  });
};

export const enqueueUploadJob = async (input: EnqueueUploadJobInput): Promise<UploadJobRecord> => {
  ensureOnlineListener();
  const id = `job-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const idempotencyKey =
    input.idempotencyKey ??
    (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`);

  const label = input.label ?? input.actionLabel ?? 'item';
  const payloadType: 'formdata' | 'json' = input.formData ? 'formdata' : 'json';
  const formParts = input.formData ? await serializeFormDataParts(input.formData) : undefined;
  const jsonBody =
    input.jsonBody !== undefined
      ? typeof input.jsonBody === 'string'
        ? input.jsonBody
        : JSON.stringify(input.jsonBody)
      : null;

  const now = Date.now();
  const job: UploadJobRecord = {
    id,
    module: input.module ?? 'books',
    label,
    endpoint: input.endpoint,
    method: input.method ?? 'POST',
    payloadType,
    formParts,
    jsonBody,
    idempotencyKey,
    status: 'queued',
    attempt: 0,
    maxAttempts: input.maxAttempts ?? 5,
    nextRetryAt: null,
    revalidatePrefixes: input.revalidatePrefixes ?? [],
    meta: input.meta,
    createdAt: now,
    updatedAt: now,
  };

  let resolveCompletion!: (value: unknown) => void;
  let rejectCompletion!: (reason: Error) => void;
  const completion = new Promise<unknown>((resolve, reject) => {
    resolveCompletion = resolve;
    rejectCompletion = reject;
  });
  completion.catch(() => {});

  callbackRegistry.set(id, {
    onSuccess: input.onSuccess,
    onError: input.onError,
    resolve: resolveCompletion,
    reject: rejectCompletion,
  });
  completionPromises.set(id, completion);

  const persisted = await uploadJobStore.persistJobAsync(job);
  emitLoadingToast(persisted);
  notifyJobSubscribers();
  pumpQueue();
  return persisted;
};

export const waitForJobCompletion = (jobId: string): Promise<unknown> =>
  completionPromises.get(jobId) ?? Promise.resolve(null);

export const resumePendingUploadJobs = async (): Promise<void> => {
  ensureOnlineListener();
  await uploadJobStore.hydrateFromIndexedDb();
  const jobs = uploadJobStore.getJobs();
  const pending = jobs.filter(
    (job) => job.status === 'queued' || job.status === 'uploading' || job.status === 'retrying',
  );

  // Immediately re-hydrate persistent 'loading' toasts BEFORE issuing/completing any HTTP requests
  pending.forEach((job) => {
    const resetJob =
      job.status === 'uploading' || job.status === 'retrying'
        ? uploadJobStore.putJob({ ...job, status: 'queued', nextRetryAt: null, updatedAt: Date.now() })
        : job;
    emitLoadingToast(resetJob);
  });

  // Prune old completed jobs older than 1 hour cleanly
  const oneHourAgo = Date.now() - 3600_000;
  jobs
    .filter((job) => (job.status === 'succeeded' || job.status === 'failed') && job.updatedAt < oneHourAgo)
    .forEach((oldJob) => {
      removeToastExternal(`upload-job:${oldJob.id}`);
      uploadJobStore.deleteJob(oldJob.id);
    });

  notifyJobSubscribers();
  pumpQueue();
};

export const waitForUploadJobsIdle = async (): Promise<void> => {
  if (
    activeWorkers === 0 &&
    uploadJobStore.getPendingJobs().length === 0 &&
    scheduledRetryTimers.size === 0
  ) {
    return;
  }
  await new Promise<void>((resolve) => {
    idleWaiters.add(resolve);
  });
};

export const getActiveUploadJobs = (module?: AdminModuleKey): UploadJobRecord[] =>
  uploadJobStore
    .getPendingJobs()
    .filter((job) => (module ? job.module === module : true));

export const subscribeUploadJobs = (
  listener: (jobs: UploadJobRecord[]) => void,
): (() => void) => {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
};

export const useUploadJobs = (module?: AdminModuleKey): UploadJobRecord[] => {
  const [jobs, setJobs] = useState<UploadJobRecord[]>(() =>
    uploadJobStore.getJobs().filter((j) => (module ? j.module === module : true)),
  );

  useEffect(() => {
    const update = (all: UploadJobRecord[]): void => {
      setJobs(module ? all.filter((j) => j.module === module) : all);
    };
    const unsubscribe = subscribeUploadJobs(update);
    update(uploadJobStore.getJobs());
    return unsubscribe;
  }, [module]);

  return jobs;
};

export const setUploadRetryConfigForTests = (patch: Partial<RetryConfig>): void => {
  retryConfig = { ...retryConfig, ...patch };
};

export const resetInMemoryRuntimeForTests = (): void => {
  activeWorkers = 0;
  csrfRefreshInFlight = null;
  scheduledRetryTimers.forEach((timer) => clearTimeout(timer));
  scheduledRetryTimers.clear();
  idleWaiters.forEach((resolve) => resolve());
  idleWaiters.clear();
  callbackRegistry.clear();
  completionPromises.clear();
  uploadJobStore.resetMemoryOnlyForTests();
  retryConfig = { ...DEFAULT_RETRY_CONFIG };
};
