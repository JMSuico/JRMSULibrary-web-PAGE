export type ServerStandbyReason = 'worker_standby' | 'after_hours' | 'unreachable' | null;

export interface ServerStandbySnapshot {
  isStandby: boolean;
  reason: ServerStandbyReason;
  message: string | null;
  checkedAt: number;
}

export const DEFAULT_OFFLINE_MESSAGE =
  'Live library services, database lookups, and Dr. Rizal AI are temporarily unavailable while the campus server is offline (7:00 PM - 7:00 AM & weekends PHT). You may continue browsing the website.';

export const STANDBY_EVENT_NAME = 'jrmsu:server_standby_changed';

const PROBE_TIMEOUT_MS = 5000;
const STANDBY_HTTP_STATUSES = new Set<number>([502, 503, 504, 520, 521, 522, 523, 524, 530]);

type ServerStandbyListener = (snapshot: ServerStandbySnapshot) => void;

let snapshot: ServerStandbySnapshot = {
  isStandby: false,
  reason: null,
  message: null,
  checkedAt: 0,
};

const listeners = new Set<ServerStandbyListener>();
let inFlightProbe: Promise<ServerStandbySnapshot> | null = null;

const notifyListeners = (nextSnapshot: ServerStandbySnapshot): void => {
  listeners.forEach((listener) => {
    try {
      listener(nextSnapshot);
    } catch {
      // Isolate listener errors so other subscribers still receive updates.
    }
  });
};

const dispatchStandbyEvent = (nextSnapshot: ServerStandbySnapshot): void => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<ServerStandbySnapshot>(STANDBY_EVENT_NAME, {
        detail: nextSnapshot,
      })
    );
  }
};

const extractStandbyMessage = async (response: Response): Promise<string | undefined> => {
  try {
    const data: unknown = await response.json();
    if (data && typeof data === 'object' && 'message' in data) {
      const candidate = (data as { message?: unknown }).message;
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return candidate.trim();
      }
    }
  } catch {
    // Non-JSON or empty error payload; fall back to default standby message.
  }
  return undefined;
};

export const getServerStandbySnapshot = (): ServerStandbySnapshot => snapshot;

export const markServerStandby = (
  reason: Exclude<ServerStandbyReason, null>,
  message?: string
): void => {
  const resolvedMessage =
    typeof message === 'string' && message.trim().length > 0
      ? message.trim()
      : DEFAULT_OFFLINE_MESSAGE;

  const changed =
    !snapshot.isStandby ||
    snapshot.reason !== reason ||
    snapshot.message !== resolvedMessage;

  snapshot = {
    isStandby: true,
    reason,
    message: resolvedMessage,
    checkedAt: Date.now(),
  };

  if (changed) {
    notifyListeners(snapshot);
    dispatchStandbyEvent(snapshot);
  }
};

export const markServerOnline = (): void => {
  const wasStandby = snapshot.isStandby;

  snapshot = {
    isStandby: false,
    reason: null,
    message: null,
    checkedAt: Date.now(),
  };

  if (wasStandby) {
    notifyListeners(snapshot);
    dispatchStandbyEvent(snapshot);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('cms_updated'));
    }
  }
};

export const subscribeServerStandby = (listener: ServerStandbyListener): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const probeServerStandby = async (): Promise<ServerStandbySnapshot> => {
  if (inFlightProbe) {
    return inFlightProbe;
  }

  inFlightProbe = (async (): Promise<ServerStandbySnapshot> => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
      controller.abort();
    }, PROBE_TIMEOUT_MS);

    try {
      const response = await fetch('/api/health/', {
        cache: 'no-store',
        credentials: 'same-origin',
        signal: controller.signal,
      });

      const hasStandbyHeader = response.headers?.get?.('X-Library-Standby') === '1';

      if (hasStandbyHeader || STANDBY_HTTP_STATUSES.has(response.status)) {
        const parsedMessage = await extractStandbyMessage(response);
        markServerStandby('worker_standby', parsedMessage);
      } else if (response.ok) {
        const contentType = (response.headers?.get?.('content-type') || '').toLowerCase();
        if (!contentType.includes('application/json')) {
          markServerStandby('worker_standby');
        } else {
          markServerOnline();
        }
      }
    } catch {
      markServerStandby('unreachable');
    } finally {
      clearTimeout(timeoutId);
      inFlightProbe = null;
    }

    return getServerStandbySnapshot();
  })();

  return inFlightProbe;
};
