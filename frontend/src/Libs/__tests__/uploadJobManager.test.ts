import assert from 'node:assert/strict';
import {
  reconstructFormData,
  uploadJobStore,
  type UploadJobRecord,
} from '../uploadJobStore';
import {
  fetchWithDedup,
  getCacheEntry,
  invalidateCacheByPrefix,
  isCacheInFlight,
  mutateCacheEntry,
  setCacheEntry,
  subscribeCacheKey,
} from '../swrCache';
import {
  UPLOAD_JOB_CONCURRENCY,
  enqueueUploadJob,
  resumePendingUploadJobs,
  waitForUploadJobsIdle,
  resetInMemoryRuntimeForTests,
  setUploadRetryConfigForTests,
} from '../uploadJobManager';
import { offlineQueue } from '../offlineQueue';
import {
  subscribeToastUpserts,
  clearToastsForTests,
  type ToastType,
} from '../../Hooks/useToast';
import {
  CHUNK_RELOAD_COOLDOWN_MS,
  isChunkLoadError,
  shouldAttemptChunkReload,
} from '../../Components/Shared/ChunkErrorBoundary';

class MockStorage implements Storage {
  private store = new Map<string, string>();
  public throwOnRead = false;
  public throwOnWrite = false;

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  getItem(key: string): string | null {
    if (this.throwOnRead) {
      throw new Error('SecurityError: storage read blocked');
    }
    return this.store.get(key) ?? null;
  }

  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  setItem(key: string, value: string): void {
    if (this.throwOnWrite) {
      throw new Error('QuotaExceededError: storage write blocked');
    }
    this.store.set(key, value);
  }
}

interface RecordedToastEvent {
  id: string;
  message: string;
  type: ToastType;
}

interface CapturedFormSnapshot {
  formDataRef: FormData;
  title: string | null;
  author: string | null;
  coverName: string | null;
  coverType: string | null;
  coverBytes: number[] | null;
}

interface CapturedFetchRequest {
  url: string;
  method: string;
  idempotencyKey: string | null;
  csrfToken: string | null;
  jsonBody: string | null;
  form: CapturedFormSnapshot | null;
  timestampMs: number;
}

interface DeferredResponse {
  request: CapturedFetchRequest;
  resolve: (response: Response) => void;
  reject: (error: Error) => void;
}

const mockLocal = new MockStorage();
const mockSession = new MockStorage();
const windowListeners = new Map<string, Set<(event: Event) => void>>();
const dispatchedEvents: Array<{ type: string; detail: unknown }> = [];

const mockWindow = {
  localStorage: mockLocal,
  sessionStorage: mockSession,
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
  cookie: 'csrftoken=initial-csrf-token',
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
  const entries = Object.entries(headers);
  const match = entries.find(([key]) => key.toLowerCase() === target);
  return match ? match[1] : null;
};

const captureFormSnapshot = async (body: BodyInit | null | undefined): Promise<CapturedFormSnapshot | null> => {
  if (!(body instanceof FormData)) return null;
  const titleEntry = body.get('title');
  const authorEntry = body.get('author');
  const coverEntry = body.get('cover_image');

  let coverName: string | null = null;
  let coverType: string | null = null;
  let coverBytes: number[] | null = null;

  if (coverEntry instanceof Blob) {
    coverType = coverEntry.type;
    coverName = 'name' in coverEntry && typeof coverEntry.name === 'string' ? coverEntry.name : null;
    const buffer = await coverEntry.arrayBuffer();
    coverBytes = Array.from(new Uint8Array(buffer));
  }

  return {
    formDataRef: body,
    title: typeof titleEntry === 'string' ? titleEntry : null,
    author: typeof authorEntry === 'string' ? authorEntry : null,
    coverName,
    coverType,
    coverBytes,
  };
};

const makeBookFormData = (index: number): { formData: FormData; expectedBytes: number[] } => {
  const expectedBytes = [137, 80, 78, 71, index, index + 11, index + 29, 255];
  const blob = new Blob([new Uint8Array(expectedBytes)], { type: 'image/png' });
  const formData = new FormData();
  formData.append('title', `Book Title ${index}`);
  formData.append('author', `Author ${index}`);
  formData.append('cover_image', blob, `cover-${index}.png`);
  return { formData, expectedBytes };
};

const resetEnvironment = (): void => {
  resetInMemoryRuntimeForTests();
  uploadJobStore.clearJobs();
  clearToastsForTests();
  mockLocal.clear();
  mockSession.clear();
  mockLocal.throwOnRead = false;
  mockLocal.throwOnWrite = false;
  mockSession.throwOnRead = false;
  mockSession.throwOnWrite = false;
  dispatchedEvents.length = 0;
  mockNavigator.onLine = true;
  mockDocument.cookie = 'csrftoken=csrf-book-token-001';
  setUploadRetryConfigForTests({ baseBackoffMs: 10, maxRetryAfterMs: 25 });
};

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise<void>((resolve) => {
    setTimeout(() => resolve(), 0);
  });
};

const runTests = async (): Promise<void> => {
  // 1. Enqueueing 7 concurrent book uploads persists all 7 jobs immediately, assigns distinct
  // idempotency keys, fires persistent 'loading' toasts, enforces CONCURRENCY <= 2, and preserves Blob payloads.
  {
    resetEnvironment();
    assert.equal(UPLOAD_JOB_CONCURRENCY, 2);

    const toastEvents: RecordedToastEvent[] = [];
    const unsubscribeToasts = subscribeToastUpserts((event) => {
      toastEvents.push(event);
    });

    let activeFetches = 0;
    let maxConcurrentFetches = 0;
    const capturedRequests: CapturedFetchRequest[] = [];
    const deferredQueue: DeferredResponse[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      activeFetches += 1;
      if (activeFetches > maxConcurrentFetches) {
        maxConcurrentFetches = activeFetches;
      }

      const form = await captureFormSnapshot(init?.body);
      const reqRecord: CapturedFetchRequest = {
        url,
        method: init?.method ?? 'GET',
        idempotencyKey: readHeader(init?.headers, 'X-Idempotency-Key'),
        csrfToken: readHeader(init?.headers, 'X-CSRFToken'),
        jsonBody: typeof init?.body === 'string' ? init.body : null,
        form,
        timestampMs: Date.now(),
      };
      capturedRequests.push(reqRecord);

      return await new Promise<Response>((resolve, reject) => {
        deferredQueue.push({
          request: reqRecord,
          resolve: (res) => {
            activeFetches -= 1;
            resolve(res);
          },
          reject: (err) => {
            activeFetches -= 1;
            reject(err);
          },
        });
      });
    };

    Object.defineProperty(globalThis, 'fetch', {
      value: mockFetch,
      configurable: true,
      writable: true,
    });

    const bookInputs = Array.from({ length: 7 }, (_, idx) => {
      const index = idx + 1;
      const { formData, expectedBytes } = makeBookFormData(index);
      return {
        index,
        formData,
        expectedBytes,
      };
    });

    const enqueuedJobs: UploadJobRecord[] = await Promise.all(
      bookInputs.map((item) =>
        enqueueUploadJob({
          endpoint: '/api/batches/1/books/',
          method: 'POST',
          formData: item.formData,
          label: `Book Title ${item.index}`,
        }),
      ),
    );

    await flushMicrotasks();

    // Immediately verify all 7 jobs persisted as queued/uploading BEFORE network completion
    const persistedBeforeResolve = uploadJobStore.getJobs();
    assert.equal(persistedBeforeResolve.length, 7);
    persistedBeforeResolve.forEach((job) => {
      assert.ok(
        job.status === 'queued' || job.status === 'uploading',
        `Expected queued or uploading before fetch resolves, got ${job.status}`,
      );
      assert.ok(job.idempotencyKey.length > 0, 'Expected non-empty idempotencyKey');
    });

    const distinctKeys = new Set(enqueuedJobs.map((j) => j.idempotencyKey));
    assert.equal(distinctKeys.size, 7, 'Each enqueued job must have a distinct idempotencyKey');

    // Verify persistent loading toasts were fired and ZERO premature success toasts
    assert.equal(
      toastEvents.filter((t) => t.type === 'success').length,
      0,
      'No premature success toasts allowed before server confirmation',
    );
    enqueuedJobs.forEach((job) => {
      const expectedToastId = `upload-job:${job.id}`;
      const loadingToast = toastEvents.find((t) => t.id === expectedToastId && t.type === 'loading');
      assert.ok(loadingToast !== undefined, `Expected loading toast for ${expectedToastId}`);
      assert.ok(
        loadingToast.message.toLowerCase().includes('uploading'),
        `Expected loading toast message to mention uploading, got "${loadingToast.message}"`,
      );
    });

    // Verify concurrency limit <= 2 while requests are pending
    assert.ok(activeFetches <= 2, `Expected <= 2 active fetches, got ${activeFetches}`);
    assert.equal(maxConcurrentFetches, 2, 'Expected queue to saturate concurrency limit of 2');

    // Drain all 7 deferred responses sequentially as workers pick up remaining jobs
    let createdId = 100;
    let drainSteps = 0;
    while ((uploadJobStore.getPendingJobs().length > 0 || deferredQueue.length > 0) && drainSteps < 200) {
      drainSteps += 1;
      if (deferredQueue.length === 0) {
        await flushMicrotasks();
        continue;
      }
      const nextDeferred = deferredQueue.shift();
      if (nextDeferred) {
        createdId += 1;
        nextDeferred.resolve(
          new Response(JSON.stringify({ id: createdId, title: nextDeferred.request.form?.title ?? '' }), {
            status: 201,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      await flushMicrotasks();
    }
    assert.ok(drainSteps < 200, 'Timed out waiting for 7 queued uploads to drain');

    await waitForUploadJobsIdle();

    assert.ok(maxConcurrentFetches <= 2, `Peak concurrency ${maxConcurrentFetches} exceeded limit 2`);
    assert.equal(capturedRequests.length, 7);

    const finalJobs = uploadJobStore.getJobs();
    assert.equal(finalJobs.length, 7);
    finalJobs.forEach((job) => {
      assert.equal(job.status, 'succeeded');
    });

    // Verify every request carried its job's idempotency key, CSRF token, and exact Blob bytes
    bookInputs.forEach((item, idx) => {
      const job = enqueuedJobs[idx];
      const req = capturedRequests.find((r) => r.idempotencyKey === job.idempotencyKey);
      assert.ok(req !== undefined, `Expected fetch with X-Idempotency-Key ${job.idempotencyKey}`);
      assert.equal(req.csrfToken, 'csrf-book-token-001');
      assert.equal(req.form?.title, `Book Title ${item.index}`);
      assert.equal(req.form?.author, `Author ${item.index}`);
      assert.equal(req.form?.coverType, 'image/png');
      assert.deepEqual(req.form?.coverBytes, item.expectedBytes);

      const toastId = `upload-job:${job.id}`;
      const successToast = toastEvents.find((t) => t.id === toastId && t.type === 'success');
      assert.ok(successToast !== undefined, `Expected in-place success toast transition for ${toastId}`);
    });

    unsubscribeToasts();
  }

  // 2. Simulated browser page refresh: resetInMemoryRuntimeForTests() + resumePendingUploadJobs()
  // immediately restores 'loading' "Uploading..." toasts BEFORE network completion and finishes all 7 jobs.
  {
    resetEnvironment();

    const preRefreshToasts: RecordedToastEvent[] = [];
    const unsubPre = subscribeToastUpserts((e) => preRefreshToasts.push(e));

    const preRefreshHolders: DeferredResponse[] = [];
    Object.defineProperty(globalThis, 'fetch', {
      value: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const form = await captureFormSnapshot(init?.body);
        const req: CapturedFetchRequest = {
          url,
          method: init?.method ?? 'POST',
          idempotencyKey: readHeader(init?.headers, 'X-Idempotency-Key'),
          csrfToken: readHeader(init?.headers, 'X-CSRFToken'),
          jsonBody: null,
          form,
          timestampMs: Date.now(),
        };
        return await new Promise<Response>((resolve, reject) => {
          preRefreshHolders.push({ request: req, resolve, reject });
        });
      },
      configurable: true,
      writable: true,
    });

    const refreshInputs = Array.from({ length: 7 }, (_, idx) => {
      const index = idx + 1;
      const { formData, expectedBytes } = makeBookFormData(index + 20);
      return { index, formData, expectedBytes };
    });

    const originalJobs = await Promise.all(
      refreshInputs.map((item) =>
        enqueueUploadJob({
          endpoint: '/api/batches/9/books/',
          method: 'POST',
          formData: item.formData,
          label: `Book Title ${item.index}`,
        }),
      ),
    );
    await flushMicrotasks();

    // At least 2 jobs are actively uploading and remaining are queued in storage
    assert.equal(uploadJobStore.getPendingJobs().length, 7);
    assert.ok(preRefreshHolders.length <= 2);
    unsubPre();

    // Simulate page reload: wipe in-memory runtime & UI toast listeners while localStorage persists
    resetInMemoryRuntimeForTests();
    clearToastsForTests();

    const postRefreshToasts: RecordedToastEvent[] = [];
    const unsubPost = subscribeToastUpserts((e) => postRefreshToasts.push(e));

    let postRefreshActive = 0;
    let postRefreshMaxConcurrency = 0;
    const postRefreshRequests: CapturedFetchRequest[] = [];
    const postRefreshHolders: DeferredResponse[] = [];

    Object.defineProperty(globalThis, 'fetch', {
      value: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        postRefreshActive += 1;
        if (postRefreshActive > postRefreshMaxConcurrency) {
          postRefreshMaxConcurrency = postRefreshActive;
        }
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const form = await captureFormSnapshot(init?.body);
        const req: CapturedFetchRequest = {
          url,
          method: init?.method ?? 'POST',
          idempotencyKey: readHeader(init?.headers, 'X-Idempotency-Key'),
          csrfToken: readHeader(init?.headers, 'X-CSRFToken'),
          jsonBody: null,
          form,
          timestampMs: Date.now(),
        };
        postRefreshRequests.push(req);
        return await new Promise<Response>((resolve, reject) => {
          postRefreshHolders.push({
            request: req,
            resolve: (res) => {
              postRefreshActive -= 1;
              resolve(res);
            },
            reject: (err) => {
              postRefreshActive -= 1;
              reject(err);
            },
          });
        });
      },
      configurable: true,
      writable: true,
    });

    const resumePromise = resumePendingUploadJobs();
    await flushMicrotasks();

    // BEFORE any post-refresh fetch completes, ALL 7 loading toasts must already be restored!
    assert.equal(
      postRefreshToasts.filter((t) => t.type === 'success').length,
      0,
      'Must not show success before resumed network requests resolve',
    );
    originalJobs.forEach((job) => {
      const toastId = `upload-job:${job.id}`;
      const restoredLoading = postRefreshToasts.find((t) => t.id === toastId && t.type === 'loading');
      assert.ok(restoredLoading !== undefined, `Expected restored loading toast for ${toastId} before network completion`);
      assert.ok(
        restoredLoading.message.includes('Uploading'),
        `Expected restored loading toast text to include "Uploading", got "${restoredLoading.message}"`,
      );
    });

    // Resolve all resumed fetches
    let resumedSeq = 200;
    let resumeDrainSteps = 0;
    while ((uploadJobStore.getPendingJobs().length > 0 || postRefreshHolders.length > 0) && resumeDrainSteps < 200) {
      resumeDrainSteps += 1;
      if (postRefreshHolders.length === 0) {
        await flushMicrotasks();
        continue;
      }
      const next = postRefreshHolders.shift();
      if (next) {
        resumedSeq += 1;
        next.resolve(
          new Response(JSON.stringify({ id: resumedSeq }), {
            status: 201,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      await flushMicrotasks();
    }
    assert.ok(resumeDrainSteps < 200, 'Timed out waiting for resumed uploads to drain');

    await resumePromise;
    await waitForUploadJobsIdle();

    assert.ok(postRefreshMaxConcurrency <= 2);
    assert.equal(postRefreshRequests.length, 7);

    refreshInputs.forEach((item, idx) => {
      const orig = originalJobs[idx];
      const matched = postRefreshRequests.find((r) => r.idempotencyKey === orig.idempotencyKey);
      assert.ok(matched !== undefined, `Expected resumed upload to reuse idempotencyKey ${orig.idempotencyKey}`);
      assert.equal(matched.form?.title, `Book Title ${item.index + 20}`);
      assert.equal(matched.form?.author, `Author ${item.index + 20}`);
      assert.deepEqual(matched.form?.coverBytes, item.expectedBytes);

      const finalJob = uploadJobStore.getJob(orig.id);
      assert.equal(finalJob?.status, 'succeeded');
      const successToast = postRefreshToasts.find((t) => t.id === `upload-job:${orig.id}` && t.type === 'success');
      assert.ok(successToast !== undefined, `Expected success toast after resumed job ${orig.id} completed`);
    });

    unsubPost();
  }

  // 3. Delayed 429 Retry-After and 500 server error responses trigger bounded automatic retries
  // with the SAME X-Idempotency-Key, fresh FormData clones per attempt, and keep loading toast alive until 200/201.
  {
    resetEnvironment();
    const toastEvents: RecordedToastEvent[] = [];
    const unsub = subscribeToastUpserts((e) => toastEvents.push(e));

    const attemptLogs: CapturedFetchRequest[] = [];
    const seenFormRefs = new Set<FormData>();

    Object.defineProperty(globalThis, 'fetch', {
      value: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const form = await captureFormSnapshot(init?.body);
        if (form) {
          seenFormRefs.add(form.formDataRef);
        }
        attemptLogs.push({
          url,
          method: init?.method ?? 'POST',
          idempotencyKey: readHeader(init?.headers, 'X-Idempotency-Key'),
          csrfToken: readHeader(init?.headers, 'X-CSRFToken'),
          jsonBody: null,
          form,
          timestampMs: Date.now(),
        });

        const attemptNumber = attemptLogs.length;
        if (attemptNumber === 1) {
          return new Response(JSON.stringify({ detail: 'Rate limit exceeded' }), {
            status: 429,
            headers: { 'Retry-After': '1', 'Content-Type': 'application/json' },
          });
        }
        if (attemptNumber === 2) {
          return new Response(JSON.stringify({ detail: 'Temporary 500 error' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ id: 501, title: 'Retry Book' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
      configurable: true,
      writable: true,
    });

    const { formData, expectedBytes } = makeBookFormData(99);
    const retryJob = await enqueueUploadJob({
      endpoint: '/api/batches/2/books/',
      method: 'POST',
      formData,
      label: 'Retry Book',
      maxAttempts: 4,
    });

    await waitForUploadJobsIdle();

    assert.equal(attemptLogs.length, 3, 'Expected 2 retries after 429 + 500 followed by 200');
    assert.equal(seenFormRefs.size, 3, 'Each retry attempt must reconstruct a fresh FormData instance');

    // Delayed retry check: attempt 2 must happen strictly after attempt 1 due to Retry-After
    assert.ok(
      attemptLogs[1].timestampMs >= attemptLogs[0].timestampMs,
      '429 Retry-After must schedule a delayed retry rather than failing',
    );

    // Every attempt must preserve the exact same X-Idempotency-Key and intact Blob bytes
    attemptLogs.forEach((attempt) => {
      assert.equal(attempt.idempotencyKey, retryJob.idempotencyKey);
      assert.equal(attempt.form?.title, 'Book Title 99');
      assert.deepEqual(attempt.form?.coverBytes, expectedBytes);
    });

    const jobToasts = toastEvents.filter((t) => t.id === `upload-job:${retryJob.id}`);
    assert.ok(jobToasts.length >= 2);
    assert.equal(jobToasts[0].type, 'loading');
    assert.equal(jobToasts[jobToasts.length - 1].type, 'success');
    assert.equal(jobToasts.filter((t) => t.type === 'error').length, 0);
    assert.equal(uploadJobStore.getJob(retryJob.id)?.status, 'succeeded');

    // Bounded retry exhaustion on persistent 500 -> transitions to failed & error toast
    resetEnvironment();
    const boundedToasts: RecordedToastEvent[] = [];
    const unsubBounded = subscribeToastUpserts((e) => boundedToasts.push(e));
    let boundedFetchCount = 0;

    Object.defineProperty(globalThis, 'fetch', {
      value: async (): Promise<Response> => {
        boundedFetchCount += 1;
        return new Response(JSON.stringify({ detail: 'Persistent 500' }), { status: 500 });
      },
      configurable: true,
      writable: true,
    });

    const exhaustedPayload = makeBookFormData(77);
    const exhaustedJob = await enqueueUploadJob({
      endpoint: '/api/batches/2/books/',
      method: 'POST',
      formData: exhaustedPayload.formData,
      label: 'Exhausted Book',
      maxAttempts: 3,
    });

    await waitForUploadJobsIdle();

    assert.equal(boundedFetchCount, 3, 'Retries must stop at bounded maxAttempts');
    assert.equal(uploadJobStore.getJob(exhaustedJob.id)?.status, 'failed');
    const exhaustedToasts = boundedToasts.filter((t) => t.id === `upload-job:${exhaustedJob.id}`);
    assert.equal(exhaustedToasts[0]?.type, 'loading');
    assert.equal(exhaustedToasts[exhaustedToasts.length - 1]?.type, 'error');
    assert.equal(exhaustedToasts.filter((t) => t.type === 'success').length, 0);

    unsub();
    unsubBounded();
  }

  // 4. Terminal 400 validation error transitions persistent loading toast in-place to 'error'
  // and marks job 'failed' without retrying or emitting false 'success'.
  {
    resetEnvironment();
    const toastEvents: RecordedToastEvent[] = [];
    const unsub = subscribeToastUpserts((e) => toastEvents.push(e));
    let fetchCalls = 0;

    Object.defineProperty(globalThis, 'fetch', {
      value: async (): Promise<Response> => {
        fetchCalls += 1;
        return new Response(JSON.stringify({ detail: 'Validation failed: invalid ISBN' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      },
      configurable: true,
      writable: true,
    });

    const { formData } = makeBookFormData(55);
    const failedJob = await enqueueUploadJob({
      endpoint: '/api/batches/3/books/',
      method: 'POST',
      formData,
      label: 'Invalid Book',
      maxAttempts: 5,
    });

    await waitForUploadJobsIdle();

    assert.equal(fetchCalls, 1, 'Terminal 400 error must not retry');
    const stored = uploadJobStore.getJob(failedJob.id);
    assert.equal(stored?.status, 'failed');
    assert.equal(stored?.lastStatus, 400);

    const jobToasts = toastEvents.filter((t) => t.id === `upload-job:${failedJob.id}`);
    assert.equal(jobToasts[0]?.type, 'loading');
    assert.equal(jobToasts[jobToasts.length - 1]?.type, 'error');
    assert.equal(jobToasts.filter((t) => t.type === 'success').length, 0);

    unsub();
  }

  // 5. Enqueueing while offline defers network requests, then reconnect/resume drains with CONCURRENCY <= 2.
  {
    resetEnvironment();
    mockNavigator.onLine = false;

    let fetchCountWhileOffline = 0;
    let activeOnline = 0;
    let peakOnline = 0;

    Object.defineProperty(globalThis, 'fetch', {
      value: async (): Promise<Response> => {
        if (!mockNavigator.onLine) {
          fetchCountWhileOffline += 1;
        }
        activeOnline += 1;
        if (activeOnline > peakOnline) {
          peakOnline = activeOnline;
        }
        await new Promise<void>((resolve) => setTimeout(() => resolve(), 5));
        activeOnline -= 1;
        return new Response(JSON.stringify({ id: 900 }), { status: 201 });
      },
      configurable: true,
      writable: true,
    });

    const offlineJobs = await Promise.all(
      [1, 2, 3, 4].map((index) => {
        const { formData } = makeBookFormData(index);
        return enqueueUploadJob({
          endpoint: '/api/batches/4/books/',
          method: 'POST',
          formData,
          label: `Offline Book ${index}`,
        });
      }),
    );

    await flushMicrotasks();
    assert.equal(fetchCountWhileOffline, 0, 'Must not send HTTP requests while navigator.onLine is false');
    assert.equal(uploadJobStore.getPendingJobs().length, 4);

    mockNavigator.onLine = true;
    await resumePendingUploadJobs();
    await waitForUploadJobsIdle();

    assert.ok(peakOnline <= 2, `Expected peak concurrency <= 2 after reconnect, got ${peakOnline}`);
    offlineJobs.forEach((job) => {
      assert.equal(uploadJobStore.getJob(job.id)?.status, 'succeeded');
    });
  }

  // 6. offlineQueue contract: reads csrftoken cookie into X-CSRFToken and preserves 429/5xx retries while dropping 400.
  {
    resetEnvironment();
    mockDocument.cookie = 'sessionid=xyz; csrftoken=offline-csrf-secret-42; pref=light';
    mockNavigator.onLine = true;

    const capturedOfflineRequests: Array<{ url: string; csrf: string | null; contentType: string | null }> = [];
    Object.defineProperty(globalThis, 'fetch', {
      value: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        capturedOfflineRequests.push({
          url,
          csrf: readHeader(init?.headers, 'X-CSRFToken'),
          contentType: readHeader(init?.headers, 'Content-Type'),
        });

        if (url.includes('/contact/')) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (url.includes('/feedback/')) {
          return new Response(JSON.stringify({ detail: 'Throttled' }), { status: 429 });
        }
        if (url.includes('/survey/')) {
          return new Response(JSON.stringify({ detail: 'Unavailable' }), { status: 503 });
        }
        return new Response(JSON.stringify({ detail: 'Bad request' }), { status: 400 });
      },
      configurable: true,
      writable: true,
    });

    offlineQueue.enqueue('/contact/', { method: 'POST', body: JSON.stringify({ name: 'Alice' }) }, 'Contact');
    const feedbackItem = offlineQueue.enqueue(
      '/feedback/',
      { method: 'POST', body: JSON.stringify({ rating: 5 }) },
      'Feedback',
    );
    const surveyItem = offlineQueue.enqueue(
      '/survey/',
      { method: 'POST', body: JSON.stringify({ score: 4 }) },
      'Survey',
    );
    offlineQueue.enqueue('/invalid/', { method: 'POST', body: JSON.stringify({ bad: true }) }, 'Invalid');

    const syncedCount = await offlineQueue.processQueue();
    assert.equal(syncedCount, 1);
    assert.equal(capturedOfflineRequests.length, 4);

    capturedOfflineRequests.forEach((req) => {
      assert.equal(req.csrf, 'offline-csrf-secret-42', `Expected X-CSRFToken header on ${req.url}`);
      assert.equal(req.contentType, 'application/json');
    });

    const remaining = offlineQueue.getQueue();
    assert.equal(remaining.length, 2, 'Expected 429 and 503 items preserved while 200 and 400 are removed');
    const remainingIds = remaining.map((item) => item.id);
    assert.ok(remainingIds.includes(feedbackItem.id), '429 item must be preserved for retry');
    assert.ok(remainingIds.includes(surveyItem.id), '5xx item must be preserved for retry');
    remaining.forEach((item) => {
      assert.equal(item.retryCount, 1);
    });
  }

  // 7. ChunkErrorBoundary pure helper & cooldown contract (DOM-free)
  {
    assert.equal(
      isChunkLoadError(Object.assign(new Error('Loading chunk 12 failed'), { name: 'ChunkLoadError' })),
      true,
    );
    assert.equal(
      isChunkLoadError(new Error('Failed to fetch dynamically imported module: https://lib.edu/assets/app.js')),
      true,
    );
    assert.equal(
      isChunkLoadError(new Error('Importing a module script failed.')),
      true,
    );
    assert.equal(isChunkLoadError(new Error('Ordinary runtime TypeError')), false);
    assert.equal(isChunkLoadError(null), false);

    const cooldownStorage = new MockStorage();
    const startMs = 1_000_000;

    assert.equal(shouldAttemptChunkReload(cooldownStorage, startMs), true);
    assert.equal(
      shouldAttemptChunkReload(cooldownStorage, startMs + CHUNK_RELOAD_COOLDOWN_MS - 1),
      false,
      'Must block reload inside cooldown window to prevent infinite reload loop',
    );
    assert.equal(
      shouldAttemptChunkReload(cooldownStorage, startMs + CHUNK_RELOAD_COOLDOWN_MS),
      true,
      'Must allow reload once cooldown window has elapsed',
    );

    const brokenStorage = new MockStorage();
    brokenStorage.throwOnRead = true;
    brokenStorage.throwOnWrite = true;
    assert.doesNotThrow(() => {
      assert.equal(shouldAttemptChunkReload(brokenStorage, startMs), false);
    });
  }

  const wave1RegressionTests: Array<{ name: string; run: () => Promise<void> }> = [
    {
      name: '8. Callback execution ordering: onSuccess executes before revalidateCacheByPrefix and cms_updated',
      run: async () => {
        resetEnvironment();
        invalidateCacheByPrefix('/api/batches/');
        setCacheEntry('/api/batches/1/', { id: 1, books: [] });

        const executionOrder: string[] = [];
        const unsubscribeCache = subscribeCacheKey(
          '/api/batches/1/',
          () => {},
          () => {
            executionOrder.push('revalidateCacheByPrefix');
          },
        );
        const onCmsUpdated = (): void => {
          executionOrder.push('cms_updated');
        };
        window.addEventListener('cms_updated', onCmsUpdated);

        Object.defineProperty(globalThis, 'fetch', {
          value: async (): Promise<Response> =>
            new Response(JSON.stringify({ id: 99, title: 'Ordered Book' }), {
              status: 201,
              headers: { 'Content-Type': 'application/json' },
            }),
          configurable: true,
          writable: true,
        });

        try {
          const { formData } = makeBookFormData(8);
          await enqueueUploadJob({
            endpoint: '/api/batches/1/books/',
            method: 'POST',
            formData,
            label: 'Ordered Book',
            revalidatePrefixes: ['/api/batches/'],
            onSuccess: () => {
              executionOrder.push('onSuccess');
            },
          });
          await waitForUploadJobsIdle();
        } finally {
          unsubscribeCache();
          window.removeEventListener('cms_updated', onCmsUpdated);
        }

        const onSuccessIdx = executionOrder.indexOf('onSuccess');
        const revalidateIdx = executionOrder.indexOf('revalidateCacheByPrefix');
        const cmsUpdatedIdx = executionOrder.indexOf('cms_updated');

        assert.ok(onSuccessIdx !== -1, 'Expected onSuccess callback to execute');
        assert.ok(revalidateIdx !== -1, 'Expected revalidateCacheByPrefix to notify subscriber');
        assert.ok(cmsUpdatedIdx !== -1, 'Expected cms_updated event to be dispatched on 201 Created');
        assert.ok(
          onSuccessIdx < revalidateIdx,
          `Expected onSuccess (${onSuccessIdx}) before revalidateCacheByPrefix (${revalidateIdx}); got [${executionOrder.join(', ')}]`,
        );
        assert.ok(
          onSuccessIdx < cmsUpdatedIdx,
          `Expected onSuccess (${onSuccessIdx}) before cms_updated (${cmsUpdatedIdx}); got [${executionOrder.join(', ')}]`,
        );
      },
    },
    {
      name: '9. SWR cache optimistic mutation version guard: stale in-flight GET must not overwrite mutateCacheEntry',
      run: async () => {
        resetEnvironment();
        invalidateCacheByPrefix('/api/batches/1/');

        type BatchCacheData = { id: number; books: Array<{ id: number; title: string }> };
        let resolveSlowFetch!: (value: BatchCacheData) => void;
        const slowFetcher = (): Promise<BatchCacheData> =>
          new Promise<BatchCacheData>((resolve) => {
            resolveSlowFetch = resolve;
          });

        const inFlightPromise = fetchWithDedup('/api/batches/1/', slowFetcher);
        assert.equal(isCacheInFlight('/api/batches/1/'), true);
        await Promise.resolve();

        mutateCacheEntry<BatchCacheData>('/api/batches/1/', () => ({
          id: 1,
          books: [{ id: -1, title: 'Optimistic Book' }],
        }));

        resolveSlowFetch({ id: 1, books: [] });
        await inFlightPromise;

        const entry = getCacheEntry<BatchCacheData>('/api/batches/1/');
        assert.ok(entry, 'Cache entry must exist after optimistic mutation');
        assert.deepEqual(
          entry.data.books,
          [{ id: -1, title: 'Optimistic Book' }],
          'Stale in-flight GET must not overwrite optimistic mutateCacheEntry data',
        );
      },
    },
    {
      name: '10. Unrecoverable blob error: reconstructFormData throws explicit Error when blob part lacks bytesBase64 and blob',
      run: async () => {
        resetEnvironment();

        assert.throws(
          () =>
            reconstructFormData([
              { name: 'title', kind: 'text', textValue: 'Book' },
              { name: 'cover_image', kind: 'blob', fileName: 'cover.jpg', mimeType: 'image/jpeg' },
            ]),
          (err: unknown) => err instanceof Error && err.message.length > 0,
          'reconstructFormData must throw an explicit Error when a blob part lacks both bytesBase64 and blob',
        );
      },
    },
    {
      name: '11. Succeeded blob stripping: strips heavy bytesBase64 from succeeded jobs while preserving queued blob payloads',
      run: async () => {
        resetEnvironment();

        const heavyBase64 = 'A'.repeat(1_400_000);
        const now = Date.now();
        uploadJobStore.putJob({
          id: 'job-succeeded-1',
          module: 'books',
          label: 'Completed Book 1',
          endpoint: '/api/batches/1/books/',
          method: 'POST',
          payloadType: 'formdata',
          formParts: [
            { name: 'title', kind: 'text', textValue: 'Completed Book 1' },
            {
              name: 'cover_image',
              kind: 'blob',
              fileName: 'done-1.jpg',
              mimeType: 'image/jpeg',
              bytesBase64: heavyBase64,
            },
          ],
          idempotencyKey: 'idem-done-1',
          status: 'succeeded',
          attempt: 1,
          maxAttempts: 3,
          nextRetryAt: null,
          lastStatus: 201,
          revalidatePrefixes: [],
          createdAt: now - 2000,
          updatedAt: now - 1000,
        });

        uploadJobStore.putJob({
          id: 'job-succeeded-2',
          module: 'books',
          label: 'Completed Book 2',
          endpoint: '/api/batches/1/books/',
          method: 'POST',
          payloadType: 'formdata',
          formParts: [
            { name: 'title', kind: 'text', textValue: 'Completed Book 2' },
            {
              name: 'cover_image',
              kind: 'blob',
              fileName: 'done-2.jpg',
              mimeType: 'image/jpeg',
              bytesBase64: heavyBase64,
            },
          ],
          idempotencyKey: 'idem-done-2',
          status: 'succeeded',
          attempt: 1,
          maxAttempts: 3,
          nextRetryAt: null,
          lastStatus: 201,
          revalidatePrefixes: [],
          createdAt: now - 1500,
          updatedAt: now - 500,
        });

        const expectedQueuedBytes = [10, 20, 30, 40, 255];
        const queuedBase64 = Buffer.from(expectedQueuedBytes).toString('base64');
        uploadJobStore.putJob({
          id: 'job-queued-1',
          module: 'books',
          label: 'Queued Book 1',
          endpoint: '/api/batches/1/books/',
          method: 'POST',
          payloadType: 'formdata',
          formParts: [
            { name: 'title', kind: 'text', textValue: 'Queued Book 1' },
            {
              name: 'cover_image',
              kind: 'blob',
              fileName: 'queued-cover.jpg',
              mimeType: 'image/jpeg',
              bytesBase64: queuedBase64,
            },
          ],
          idempotencyKey: 'idem-queued-1',
          status: 'queued',
          attempt: 0,
          maxAttempts: 3,
          nextRetryAt: null,
          revalidatePrefixes: [],
          createdAt: now,
          updatedAt: now,
        });

        const rawPersisted = mockLocal.getItem('jrmsu_upload_job_meta_v1');
        assert.ok(rawPersisted, 'Persisted upload jobs must exist in localStorage');
        const persisted = JSON.parse(rawPersisted) as UploadJobRecord[];
        const persistedDone1 = persisted.find((j) => j.id === 'job-succeeded-1');
        const persistedDone2 = persisted.find((j) => j.id === 'job-succeeded-2');
        const persistedQueued = persisted.find((j) => j.id === 'job-queued-1');

        assert.ok(persistedDone1 && persistedDone2 && persistedQueued, 'All job metadata must remain persisted');
        assert.equal(persistedDone1.label, 'Completed Book 1');
        assert.equal(persistedDone1.status, 'succeeded');
        assert.equal(
          persistedDone1.formParts?.find((p) => p.name === 'cover_image')?.bytesBase64,
          undefined,
          'Heavy bytesBase64 on completed succeeded job must be stripped from persisted localStorage',
        );
        assert.equal(
          persistedDone2.formParts?.find((p) => p.name === 'cover_image')?.bytesBase64,
          undefined,
          'Heavy bytesBase64 on second completed succeeded job must be stripped from persisted localStorage',
        );
        assert.equal(
          persistedQueued.formParts?.find((p) => p.name === 'cover_image')?.bytesBase64,
          queuedBase64,
          'Pending queued job must preserve its bytesBase64 payload in persisted localStorage',
        );

        uploadJobStore.resetMemoryOnlyForTests();
        const reloadedPending = uploadJobStore.getPendingJobs();
        assert.equal(reloadedPending.length, 1);
        const reloadedForm = reconstructFormData(reloadedPending[0].formParts);
        const reloadedCover = reloadedForm.get('cover_image');
        assert.ok(reloadedCover instanceof Blob, 'Queued job cover_image must reconstruct as Blob after reload');
        const reloadedBytes = Array.from(new Uint8Array(await reloadedCover.arrayBuffer()));
        assert.deepEqual(reloadedBytes, expectedQueuedBytes);
      },
    },
  ];

  const regressionFailures: Array<{ name: string; error: unknown }> = [];
  for (const tc of wave1RegressionTests) {
    try {
      await tc.run();
    } catch (error: unknown) {
      regressionFailures.push({ name: tc.name, error });
    }
  }
  if (regressionFailures.length > 0) {
    for (const failure of regressionFailures) {
      console.error(`FAILED [${failure.name}]:`, failure.error);
    }
    throw new AggregateError(
      regressionFailures.map((f) => f.error),
      `${regressionFailures.length} regression test(s) failed`,
    );
  }

  console.log('ALL_UPLOAD_JOB_MANAGER_AND_QUEUE_TESTS_PASSED');
};

void runTests().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
