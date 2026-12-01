import React, { ErrorInfo, ReactNode } from 'react';

export const CHUNK_RELOAD_COOLDOWN_MS = 15000;
const CHUNK_RELOAD_STORAGE_KEY = 'jrmsu_chunk_reload_ts';

export const isChunkLoadError = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false;
  const msg = (error.message || '').toLowerCase();
  return (
    error.name === 'ChunkLoadError' ||
    msg.includes('failed to fetch dynamically imported module') ||
    msg.includes('importing a module script failed')
  );
};

export const shouldAttemptChunkReload = (
  storage: Storage | null | undefined,
  nowMs: number = Date.now(),
): boolean => {
  if (!storage) return false;
  try {
    const rawPrev = storage.getItem(CHUNK_RELOAD_STORAGE_KEY);
    if (rawPrev) {
      const prevTs = Number(rawPrev);
      if (Number.isFinite(prevTs) && nowMs - prevTs < CHUNK_RELOAD_COOLDOWN_MS) {
        return false;
      }
    }
    storage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(nowMs));
    return true;
  } catch {
    return false;
  }
};

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  isChunkError: boolean;
}

export class ChunkErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    (this as unknown as { state: State }).state = { hasError: false, isChunkError: false };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      isChunkError: isChunkLoadError(error),
    };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    if (isChunkLoadError(error)) {
      const storage = typeof window !== 'undefined' ? window.sessionStorage : undefined;
      if (shouldAttemptChunkReload(storage)) {
        console.warn('ChunkLoadError detected. Forcing controlled page reload...');
        window.location.reload();
      } else {
        console.error('Repeated ChunkLoadError inside cooldown window; awaiting manual reload.', error);
      }
    } else {
      console.error('An unexpected error occurred:', error, errorInfo);
    }
  }

  render() {
    const state = (this as unknown as { state: State }).state;
    if (state.hasError) {
      return (
        <div className="flex h-screen w-full items-center justify-center bg-gray-50 flex-col gap-4 px-6 text-center">
          <div
            className="animate-spin rounded-full h-12 w-12 border-b-2 border-navy"
            style={{ borderColor: 'var(--color-navy, #002B7F)' }}
          />
          <p className="text-gray-700 font-medium" style={{ fontFamily: 'var(--font-inter, sans-serif)' }}>
            {state.isChunkError
              ? 'A new version of the portal was deployed. Please reload if this screen persists.'
              : 'Something went wrong while rendering this view.'}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-4 py-2 rounded-lg bg-[#002B7F] text-white text-sm font-medium hover:bg-[#001F5C] transition-colors cursor-pointer"
          >
            Reload Page
          </button>
        </div>
      );
    }

    return (this as unknown as { props: Props }).props.children;
  }
}
