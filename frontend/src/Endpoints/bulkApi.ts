import { apiClient } from '@/src/Libs/apiClient';

export const MAX_BULK_IDS = 500;
export const BULK_POLL_INTERVAL_MS = 250;
export const BULK_POLL_TIMEOUT_MS = 120000;

export interface BulkActionResult {
  detail?: string;
  deleted_count?: number;
  restored_count?: number;
  error_count?: number;
  errors?: string[];
  queued?: boolean;
  status?: string;
  task_id?: string;
  count?: number;
  status_url?: string;
}

export interface BulkTaskStatusResponse {
  task_id: string;
  state: string;
  ready: boolean;
  result: BulkActionResult | null;
  error?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pollBulkTaskUntilReady(
  taskId: string,
  pollIntervalMs: number = BULK_POLL_INTERVAL_MS,
  timeoutMs: number = BULK_POLL_TIMEOUT_MS,
): Promise<BulkActionResult> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const statusRes = (await apiClient(
      `/system/bulk-actions/status/${encodeURIComponent(taskId)}/`,
      { method: 'GET' },
    )) as BulkTaskStatusResponse | null | undefined;

    if (statusRes?.ready) {
      if (statusRes.state === 'FAILURE' || statusRes.error) {
        throw new Error(statusRes.error || 'Background bulk operation failed.');
      }
      return statusRes.result ?? { deleted_count: 0, restored_count: 0, error_count: 0, errors: [] };
    }

    await sleep(pollIntervalMs);
  }
  throw new Error('Timed out waiting for background bulk operation to complete.');
}

async function runChunkedBulkPost(
  endpoint: string,
  ids: number[],
  buildBody: (batch: number[]) => Record<string, unknown>,
  pollIntervalMs: number = BULK_POLL_INTERVAL_MS,
): Promise<BulkActionResult> {
  if (ids.length === 0) {
    return {
      deleted_count: 0,
      restored_count: 0,
      error_count: 0,
      errors: [],
    };
  }

  let deletedCount = 0;
  let restoredCount = 0;
  let errorCount = 0;
  const errors: string[] = [];
  let lastDetail: string | undefined;

  for (let i = 0; i < ids.length; i += MAX_BULK_IDS) {
    const batch = ids.slice(i, i + MAX_BULK_IDS);
    const rawRes = (await apiClient(endpoint, {
      method: 'POST',
      body: JSON.stringify(buildBody(batch)),
    })) as BulkActionResult | null | undefined;

    const res =
      rawRes?.queued === true && typeof rawRes.task_id === 'string' && rawRes.task_id.trim() !== ''
        ? await pollBulkTaskUntilReady(rawRes.task_id, pollIntervalMs)
        : rawRes;

    if (res) {
      if (typeof res.deleted_count === 'number') {
        deletedCount += res.deleted_count;
      }
      if (typeof res.restored_count === 'number') {
        restoredCount += res.restored_count;
      }
      if (typeof res.error_count === 'number') {
        errorCount += res.error_count;
      }
      if (Array.isArray(res.errors)) {
        errors.push(...res.errors);
      }
      if (typeof res.detail === 'string' && res.detail.trim()) {
        lastDetail = res.detail;
      }
    }
  }

  return {
    ...(lastDetail !== undefined ? { detail: lastDetail } : {}),
    deleted_count: deletedCount,
    restored_count: restoredCount,
    error_count: errorCount,
    errors,
  };
}

export const bulkApi = {
  delete: async (
    type: string,
    ids: number[],
    options?: { pollIntervalMs?: number },
  ): Promise<BulkActionResult> => {
    return runChunkedBulkPost(
      '/system/bulk-actions/delete/',
      ids,
      (batch) => ({
        type,
        ids: batch,
      }),
      options?.pollIntervalMs,
    );
  },

  restore: async (
    ids: number[],
    options?: { pollIntervalMs?: number },
  ): Promise<BulkActionResult> => {
    return runChunkedBulkPost(
      '/system/bulk-actions/restore/',
      ids,
      (batch) => ({
        ids: batch,
      }),
      options?.pollIntervalMs,
    );
  },

  hardDelete: async (
    ids: number[],
    options?: { pollIntervalMs?: number },
  ): Promise<BulkActionResult> => {
    return runChunkedBulkPost(
      '/system/bulk-actions/hard_delete/',
      ids,
      (batch) => ({
        ids: batch,
      }),
      options?.pollIntervalMs,
    );
  },

  getTaskStatus: async (taskId: string): Promise<BulkTaskStatusResponse> => {
    return apiClient(`/system/bulk-actions/status/${encodeURIComponent(taskId)}/`, {
      method: 'GET',
    }) as Promise<BulkTaskStatusResponse>;
  },
};
