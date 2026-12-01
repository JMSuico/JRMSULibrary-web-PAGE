import React, {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle, XCircle, AlertTriangle, Info, X } from 'lucide-react';

export type ToastType = 'success' | 'error' | 'warning' | 'info' | 'loading' | 'uploading';

export interface ToastOptions {
  id?: string;
  durationMs?: number;
  progress?: number;
  persistent?: boolean;
}

export interface Toast {
  id: string;
  message: string;
  type: ToastType;
  progress?: number;
}

export interface ToastUpsertEvent {
  id: string;
  message: string;
  type: ToastType;
  progress?: number;
  durationMs?: number;
}

interface ToastContextType {
  showToast: (message: string, type?: ToastType, options?: ToastOptions) => string;
  upsertToast: (id: string, message: string, type?: ToastType, options?: ToastOptions) => string;
  updateToast: (
    id: string,
    patch: { message?: string; type?: ToastType; progress?: number; durationMs?: number },
  ) => void;
  removeToast: (id: string) => void;
}

const ToastContext = createContext<ToastContextType | undefined>(undefined);

const activeToastMap = new Map<string, Toast>();
const dismissTimers = new Map<string, ReturnType<typeof setTimeout>>();
const stateListeners = new Set<(snapshot: Toast[]) => void>();
const upsertSubscribers = new Set<(event: ToastUpsertEvent) => void>();

const isPersistentType = (type: ToastType): boolean =>
  type === 'loading' || type === 'uploading';

const emitToastSnapshot = (): void => {
  const snapshot = Array.from(activeToastMap.values());
  stateListeners.forEach((listener) => listener(snapshot));
};

const clearDismissTimer = (id: string): void => {
  const existingTimer = dismissTimers.get(id);
  if (existingTimer !== undefined) {
    clearTimeout(existingTimer);
    dismissTimers.delete(id);
  }
};

export const removeToastExternal = (id: string): void => {
  clearDismissTimer(id);
  if (activeToastMap.delete(id)) {
    emitToastSnapshot();
  }
};

export const upsertToastExternal = (
  id: string,
  message: string,
  type: ToastType = 'info',
  options: Omit<ToastOptions, 'id'> = {},
): string => {
  clearDismissTimer(id);
  const nextToast: Toast = {
    id,
    message,
    type,
    progress: options.progress,
  };
  activeToastMap.set(id, nextToast);
  emitToastSnapshot();

  const event: ToastUpsertEvent = {
    id,
    message,
    type,
    progress: options.progress,
    durationMs: options.durationMs,
  };
  upsertSubscribers.forEach((listener) => listener(event));

  if (!isPersistentType(type) && !options.persistent) {
    const delay = options.durationMs ?? 4000;
    const timer = setTimeout(() => {
      dismissTimers.delete(id);
      if (activeToastMap.delete(id)) {
        emitToastSnapshot();
      }
    }, delay);
    dismissTimers.set(id, timer);
  }

  return id;
};

export const updateToastExternal = (
  id: string,
  patch: { message?: string; type?: ToastType; progress?: number; durationMs?: number },
): void => {
  const current = activeToastMap.get(id);
  const nextMessage = patch.message ?? current?.message ?? '';
  const nextType = patch.type ?? current?.type ?? 'info';
  const nextProgress = patch.progress ?? current?.progress;
  upsertToastExternal(id, nextMessage, nextType, {
    progress: nextProgress,
    durationMs: patch.durationMs,
  });
};

export const showToastExternal = (
  message: string,
  type: ToastType = 'info',
  options: ToastOptions = {},
): string => {
  const id = options.id ?? `toast-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return upsertToastExternal(id, message, type, options);
};

export const subscribeToastUpserts = (
  listener: (event: ToastUpsertEvent) => void,
): (() => void) => {
  upsertSubscribers.add(listener);
  return () => {
    upsertSubscribers.delete(listener);
  };
};

export const clearToastsForTests = (): void => {
  dismissTimers.forEach((timer) => clearTimeout(timer));
  dismissTimers.clear();
  activeToastMap.clear();
  emitToastSnapshot();
};

const getToastContainerClasses = (type: ToastType): string => {
  switch (type) {
    case 'success':
      return 'bg-green-50 border-green-200 text-green-800';
    case 'error':
      return 'bg-red-50 border-red-200 text-red-800';
    case 'warning':
      return 'bg-yellow-50 border-yellow-200 text-yellow-800';
    case 'loading':
    case 'uploading':
      return 'bg-blue-50 border-blue-200 text-blue-900';
    case 'info':
    default:
      return 'bg-blue-50 border-blue-200 text-blue-800';
  }
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>(() => Array.from(activeToastMap.values()));

  useEffect(() => {
    const syncListener = (snapshot: Toast[]): void => {
      setToasts(snapshot);
    };
    stateListeners.add(syncListener);
    setToasts(Array.from(activeToastMap.values()));
    return () => {
      stateListeners.delete(syncListener);
    };
  }, []);

  const showToast = useCallback(
    (message: string, type: ToastType = 'info', options?: ToastOptions): string =>
      showToastExternal(message, type, options),
    [],
  );

  const upsertToast = useCallback(
    (id: string, message: string, type: ToastType = 'info', options?: ToastOptions): string =>
      upsertToastExternal(id, message, type, options),
    [],
  );

  const updateToast = useCallback(
    (
      id: string,
      patch: { message?: string; type?: ToastType; progress?: number; durationMs?: number },
    ): void => updateToastExternal(id, patch),
    [],
  );

  const removeToast = useCallback((id: string): void => removeToastExternal(id), []);

  return (
    <ToastContext.Provider value={{ showToast, upsertToast, updateToast, removeToast }}>
      {children}
      {typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed bottom-4 right-4 z-[99999] flex flex-col gap-2 max-w-sm pointer-events-none"
            style={{ zIndex: 999999 }}
          >
            {toasts.map((toast) => (
              <div
                key={toast.id}
                className={`pointer-events-auto flex items-center gap-3 px-4 py-3 rounded-xl shadow-lg border animate-in slide-in-from-right-8 fade-in duration-300 ${getToastContainerClasses(toast.type)}`}
                role="alert"
              >
                {toast.type === 'success' && <CheckCircle size={20} className="text-green-600 shrink-0" />}
                {toast.type === 'error' && <XCircle size={20} className="text-red-600 shrink-0" />}
                {toast.type === 'warning' && <AlertTriangle size={20} className="text-yellow-600 shrink-0" />}
                {toast.type === 'info' && <Info size={20} className="text-blue-600 shrink-0" />}
                {isPersistentType(toast.type) && (
                  <div className="shrink-0 w-5 h-5 rounded-full border-2 border-blue-600 border-t-transparent animate-spin" />
                )}

                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium break-words">{toast.message}</p>
                  {typeof toast.progress === 'number' && Number.isFinite(toast.progress) && (
                    <div className="mt-1.5 h-1.5 w-full bg-blue-200/70 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-blue-600 transition-all duration-200"
                        style={{ width: `${Math.max(0, Math.min(100, toast.progress))}%` }}
                      />
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => removeToast(toast.id)}
                  className="text-current opacity-50 hover:opacity-100 transition-opacity shrink-0"
                  aria-label="Dismiss notification"
                >
                  <X size={16} />
                </button>
              </div>
            ))}
          </div>,
          document.body,
        )}
    </ToastContext.Provider>
  );
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error('useToast must be used within a ToastProvider');
  }
  return context;
}
