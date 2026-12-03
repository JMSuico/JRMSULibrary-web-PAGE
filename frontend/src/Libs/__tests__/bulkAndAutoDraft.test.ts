import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { processInChunks } from '../chunkUtils';
import { bulkApi } from '../../Endpoints/bulkApi';
import { aiApi } from '../../Endpoints/aiApi';

class MockStorage implements Storage {
  private store = new Map<string, string>();

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
}

interface CapturedRequest {
  url: string;
  method: string;
  headers: HeadersInit | undefined;
  signal: AbortSignal | null | undefined;
  bodyText: string | null;
}

const mockLocal = new MockStorage();
const mockSession = new MockStorage();
const windowListeners = new Map<string, Set<(event: Event) => void>>();
const dispatchedEvents: Array<{ type: string; detail: unknown }> = [];

const mockWindow = {
  localStorage: mockLocal,
  sessionStorage: mockSession,
  location: {
    origin: 'http://localhost:3000',
    pathname: '/admin/books',
    href: 'http://localhost:3000/admin/books',
  },
  addEventListener: (type: string, listener: (event: Event) => void): void => {
    const existing = windowListeners.get(type) ?? new Set<(event: Event) => void>();
    existing.add(listener);
    windowListeners.set(type, existing);
  },
  removeEventListener: (type: string, listener: (event: Event) => void): void => {
    windowListeners.get(type)?.delete(listener);
  },
  dispatchEvent: (event: Event): boolean => {
    const detail = 'detail' in event ? (event as CustomEvent<unknown>).detail : undefined;
    dispatchedEvents.push({ type: event.type, detail });
    const listeners = windowListeners.get(event.type);
    if (listeners) {
      listeners.forEach((listener) => listener(event));
    }
    return true;
  },
};

const mockDocument = {
  cookie: 'csrftoken=test-csrf-token',
};

const mockNavigator = {
  onLine: true,
};

Object.defineProperty(globalThis, 'window', {
  value: mockWindow,
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, 'localStorage', {
  value: mockLocal,
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, 'sessionStorage', {
  value: mockSession,
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, 'document', {
  value: mockDocument,
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, 'navigator', {
  value: mockNavigator,
  configurable: true,
  writable: true,
});

const originalFetch = globalThis.fetch;

const readHeader = (headers: HeadersInit | undefined, headerName: string): string | null => {
  if (!headers) return null;
  const target = headerName.toLowerCase();
  if (headers instanceof Headers) {
    return headers.get(headerName);
  }
  if (Array.isArray(headers)) {
    const found = headers.find(([key]) => key.toLowerCase() === target);
    return found ? found[1] : null;
  }
  const match = Object.entries(headers).find(([key]) => key.toLowerCase() === target);
  return match ? match[1] : null;
};

const installMockFetch = (
  handler: (req: CapturedRequest, index: number) => Promise<Response> | Response,
): CapturedRequest[] => {
  const captured: CapturedRequest[] = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const req: CapturedRequest = {
      url,
      method: (init?.method ?? 'GET').toUpperCase(),
      headers: init?.headers,
      signal: init?.signal,
      bodyText: typeof init?.body === 'string' ? init.body : null,
    };
    captured.push(req);
    return handler(req, captured.length - 1);
  };
  Object.defineProperty(globalThis, 'fetch', {
    value: mockFetch,
    configurable: true,
    writable: true,
  });
  return captured;
};

beforeEach(() => {
  mockLocal.clear();
  mockSession.clear();
  windowListeners.clear();
  dispatchedEvents.length = 0;
  mockDocument.cookie = 'csrftoken=test-csrf-token';
  mockNavigator.onLine = true;
});

afterEach(() => {
  Object.defineProperty(globalThis, 'fetch', {
    value: originalFetch,
    configurable: true,
    writable: true,
  });
});

describe('bulkApi chunking (MAX_BULK_IDS = 500)', () => {
  it('bulkApi.delete auto-chunks 1200 IDs into 3 POST requests (500, 500, 200) and aggregates deleted_count', async () => {
    const captured = installMockFetch((req) => {
      const parsed = JSON.parse(req.bodyText ?? '{}') as { type?: string; ids?: number[] };
      const count = Array.isArray(parsed.ids) ? parsed.ids.length : 0;
      return new Response(JSON.stringify({ deleted_count: count }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const ids = Array.from({ length: 1200 }, (_, i) => i + 1);
    const result = (await bulkApi.delete('BOOK', ids)) as unknown as { deleted_count: number };

    assert.equal(captured.length, 3, 'Expected 1200 IDs to be split into 3 chunked POST requests');

    const chunkLengths = captured.map((req) => {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/api/system/bulk-actions/delete/');
      const parsed = JSON.parse(req.bodyText ?? '{}') as { type: string; ids: number[] };
      assert.equal(parsed.type, 'BOOK');
      return parsed.ids.length;
    });

    assert.deepEqual(chunkLengths, [500, 500, 200]);

    const sentIds = captured.flatMap(
      (req) => (JSON.parse(req.bodyText ?? '{}') as { ids: number[] }).ids,
    );
    assert.deepEqual(sentIds, ids);
    assert.equal(result?.deleted_count, 1200, 'Expected aggregated deleted_count across all chunks');
  });

  it('bulkApi.restore auto-chunks batches > 500 IDs into <= 500 ID requests', async () => {
    const captured = installMockFetch((req) => {
      const parsed = JSON.parse(req.bodyText ?? '{}') as { ids?: number[] };
      const count = Array.isArray(parsed.ids) ? parsed.ids.length : 0;
      return new Response(JSON.stringify({ restored_count: count }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const ids = Array.from({ length: 1050 }, (_, i) => i + 1);
    await bulkApi.restore(ids);

    assert.equal(captured.length, 3, 'Expected 1050 IDs to be split into 3 chunked POST requests');
    const chunkLengths = captured.map((req) => {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/api/system/bulk-actions/restore/');
      const parsed = JSON.parse(req.bodyText ?? '{}') as { ids: number[] };
      return parsed.ids.length;
    });
    assert.deepEqual(chunkLengths, [500, 500, 50]);

    const sentIds = captured.flatMap(
      (req) => (JSON.parse(req.bodyText ?? '{}') as { ids: number[] }).ids,
    );
    assert.deepEqual(sentIds, ids);
  });

  it('bulkApi.hardDelete auto-chunks batches > 500 IDs into <= 500 ID requests', async () => {
    const captured = installMockFetch((req) => {
      const parsed = JSON.parse(req.bodyText ?? '{}') as { ids?: number[] };
      const count = Array.isArray(parsed.ids) ? parsed.ids.length : 0;
      return new Response(JSON.stringify({ deleted_count: count }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const ids = Array.from({ length: 1001 }, (_, i) => i + 1);
    await bulkApi.hardDelete(ids);

    assert.equal(captured.length, 3, 'Expected 1001 IDs to be split into 3 chunked POST requests');
    const chunkLengths = captured.map((req) => {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/api/system/bulk-actions/hard_delete/');
      const parsed = JSON.parse(req.bodyText ?? '{}') as { ids: number[] };
      return parsed.ids.length;
    });
    assert.deepEqual(chunkLengths, [500, 500, 1]);

    const sentIds = captured.flatMap(
      (req) => (JSON.parse(req.bodyText ?? '{}') as { ids: number[] }).ids,
    );
    assert.deepEqual(sentIds, ids);
  });
});

describe('processInChunks failure isolation', () => {
  it('attempts all 25 items across chunks of 10 when item #3 rejects and throws a summary Error with failure count', async () => {
    const items = Array.from({ length: 25 }, (_, i) => i + 1);
    const attempted: number[] = [];
    const progressCalls: Array<{ processedCount: number; totalCount: number; currentChunkSize: number }> = [];

    await assert.rejects(
      async () => {
        await processInChunks(
          items,
          10,
          async (item) => {
            attempted.push(item);
            if (item === 3) {
              throw new Error('Item 3 failed intentionally');
            }
          },
          (processedCount, totalCount, currentChunkSize) => {
            progressCalls.push({ processedCount, totalCount, currentChunkSize });
          },
        );
      },
      (error: unknown) => {
        assert.ok(error instanceof Error, 'Expected rejection to be an Error instance');
        assert.match(error.message, /\b1\b/, 'Summary error must include failure count (1)');
        assert.match(error.message, /fail/i, 'Summary error must describe the failure');
        return true;
      },
    );

    assert.equal(
      attempted.length,
      25,
      `Expected all 25 items to be attempted instead of aborting chunks 2..3; attempted ${attempted.length}`,
    );
    assert.deepEqual(
      [...attempted].sort((a, b) => a - b),
      items,
      'Expected items 1..25 (including 11..25) to all be attempted',
    );
    assert.equal(
      progressCalls.at(-1)?.processedCount,
      25,
      'Expected progress callback to complete through all 25 items',
    );
  });

  it('isolates multiple failures across distinct chunks and reports total failure count', async () => {
    const items = Array.from({ length: 25 }, (_, i) => i + 1);
    const attempted: number[] = [];
    const failingIds = new Set([3, 14, 25]);

    await assert.rejects(
      async () => {
        await processInChunks(
          items,
          10,
          async (item) => {
            attempted.push(item);
            if (failingIds.has(item)) {
              throw new Error(`Item ${item} rejected`);
            }
          },
          () => {},
        );
      },
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /\b3\b/, 'Summary error must include total failure count (3)');
        assert.match(error.message, /fail/i);
        return true;
      },
    );

    assert.equal(attempted.length, 25, 'All 25 items must still be attempted across all chunks');
    assert.deepEqual([...attempted].sort((a, b) => a - b), items);
  });
});

describe('aiApi.draftReply idempotency & AbortSignal forwarding', () => {
  it('attaches a deterministic non-empty X-Idempotency-Key header on /api/ai/draft-reply/ for identical email fields', async () => {
    const captured = installMockFetch(async () =>
      new Response(JSON.stringify({ draft: 'Thank you for contacting JRMSU Library.' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const payloadA = {
      sender_name: 'Maria Clara',
      sender_email: 'maria@jrmsu.edu.ph',
      subject: 'Thesis Access Inquiry',
      message_text: 'How can I request digital access to archived theses?',
      inquiry_type: 'research',
    };

    const payloadB = {
      ...payloadA,
      subject: 'Book Renewal Request',
      message_text: 'Please extend my borrowed book by 7 days.',
    };

    await aiApi.draftReply(payloadA);
    await aiApi.draftReply({ ...payloadA });
    await aiApi.draftReply(payloadB);

    assert.equal(captured.length, 3);
    for (const req of captured) {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/api/ai/draft-reply/');
    }

    const key1 = readHeader(captured[0].headers, 'X-Idempotency-Key');
    const key2 = readHeader(captured[1].headers, 'X-Idempotency-Key');
    const key3 = readHeader(captured[2].headers, 'X-Idempotency-Key');

    assert.ok(key1 && key1.trim().length > 0, 'Expected non-empty X-Idempotency-Key header on first call');
    assert.ok(key2 && key2.trim().length > 0, 'Expected non-empty X-Idempotency-Key header on repeat call');
    assert.equal(key1, key2, 'Expected deterministic X-Idempotency-Key for identical email fields');
    assert.notEqual(key3, key1, 'Expected distinct X-Idempotency-Key when email fields change');
  });

  it('forwards optional AbortSignal and explicit idempotencyKey options to fetch', async () => {
    const captured = installMockFetch(async () =>
      new Response(JSON.stringify({ draft: 'Custom keyed draft' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const controller = new AbortController();
    const res = await aiApi.draftReply(
      {
        sender_name: 'Juan Dela Cruz',
        sender_email: 'juan@jrmsu.edu.ph',
        subject: 'Library Hours',
        message_text: 'Are you open on Saturdays?',
      },
      {
        signal: controller.signal,
        idempotencyKey: 'custom-draft-idem-key-001',
      },
    );

    assert.equal(res.draft, 'Custom keyed draft');
    assert.equal(captured.length, 1);
    assert.equal(captured[0].signal, controller.signal, 'Expected AbortSignal to be forwarded to fetch');
    assert.equal(
      readHeader(captured[0].headers, 'X-Idempotency-Key'),
      'custom-draft-idem-key-001',
      'Expected explicit idempotencyKey option to populate X-Idempotency-Key header',
    );
  });

  it('propagates AbortError when the forwarded AbortSignal is aborted', async () => {
    const captured = installMockFetch(async (req) => {
      if (req.signal?.aborted) {
        throw new DOMException('The operation was aborted.', 'AbortError');
      }
      return new Response(JSON.stringify({ draft: 'Should not resolve' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      async () => {
        await aiApi.draftReply(
          {
            sender_name: 'Jose Rizal',
            subject: 'Cancel Test',
            message_text: 'Testing abort propagation',
          },
          { signal: controller.signal },
        );
      },
      (error: unknown) => {
        assert.ok(error instanceof DOMException && error.name === 'AbortError');
        return true;
      },
    );

    assert.equal(captured.length, 1);
    assert.equal(captured[0].signal, controller.signal);
  });
});
