import { apiClient } from '@/src/Libs/apiClient';

export const MAX_BULK_IDS = 500;

export interface BulkActionResult {
  detail?: string;
  deleted_count?: number;
  restored_count?: number;
  error_count?: number;
  errors?: string[];
}

async function runChunkedBulkPost(
  endpoint: string,
  ids: number[],
  buildBody: (batch: number[]) => Record<string, unknown>,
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
    const res = (await apiClient(endpoint, {
      method: 'POST',
      body: JSON.stringify(buildBody(batch)),
    })) as BulkActionResult | null | undefined;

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
  delete: async (type: string, ids: number[]): Promise<BulkActionResult> => {
    return runChunkedBulkPost('/system/bulk-actions/delete/', ids, (batch) => ({
      type,
      ids: batch,
    }));
  },

  restore: async (ids: number[]): Promise<BulkActionResult> => {
    return runChunkedBulkPost('/system/bulk-actions/restore/', ids, (batch) => ({
      ids: batch,
    }));
  },

  hardDelete: async (ids: number[]): Promise<BulkActionResult> => {
    return runChunkedBulkPost('/system/bulk-actions/hard_delete/', ids, (batch) => ({
      ids: batch,
    }));
  },
};
