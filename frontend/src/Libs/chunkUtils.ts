export function getErrorMessage(err: unknown, fallback = 'An unexpected error occurred'): string {
  if (err instanceof Error && err.message) {
    return err.message;
  }
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.length > 0) {
      return msg;
    }
  }
  return fallback;
}

export function dedupById<T extends { id: number }>(items: readonly T[]): T[] {
  const seen = new Set<number>();
  const deduped: T[] = [];
  for (const item of items) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      deduped.push(item);
    }
  }
  return deduped;
}

export async function processInChunks<T>(
  items: T[],
  chunkSize: number,
  processItem: (item: T) => Promise<unknown>,
  onProgress: (processedCount: number, totalCount: number, currentChunkSize: number) => void,
): Promise<void> {
  const step = Math.max(1, Math.floor(chunkSize) || 1);
  let processedCount = 0;
  let failures = 0;
  let firstErrorMessage: string | null = null;

  for (let i = 0; i < items.length; i += step) {
    const chunk = items.slice(i, i + step);
    const results = await Promise.allSettled(chunk.map(processItem));

    for (const result of results) {
      if (result.status === 'rejected') {
        failures += 1;
        if (firstErrorMessage === null) {
          firstErrorMessage =
            result.reason instanceof Error ? result.reason.message : String(result.reason);
        }
      }
    }

    processedCount += chunk.length;
    onProgress(processedCount, items.length, chunk.length);
  }

  if (failures > 0) {
    const detail = firstErrorMessage ? ` (${firstErrorMessage})` : '';
    throw new Error(`${failures} of ${items.length} items failed to process${detail}`);
  }
}
