// [Layer: Hooks] — useUndoDelete.ts
// Provides a 3-second undo window before executing a permanent delete action.
import { useState, useRef, useCallback, useEffect } from 'react';

export function useUndoDelete() {
  const [undoState, setUndoState] = useState<{
    isOpen: boolean;
    itemName: string;
    countdown: number;
  } | null>(null);

  const timeoutRef = useRef<NodeJS.Timeout | null>(null);
  const intervalRef = useRef<NodeJS.Timeout | null>(null);
  const deleteActionRef = useRef<(() => void) | null>(null);
  const onUndoRef = useRef<(() => void) | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
      if (deleteActionRef.current) {
        const pendingDelete = deleteActionRef.current;
        deleteActionRef.current = null;
        onUndoRef.current = null;
        pendingDelete();
      }
    };
  }, []);

  const triggerDelete = useCallback((itemName: string, onExecuteDelete: () => void, onUndoLocal: () => void) => {
    // Flush any previous pending deletion immediately so rapid consecutive deletes never leak prior items
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
      if (deleteActionRef.current) {
        const previousDelete = deleteActionRef.current;
        deleteActionRef.current = null;
        previousDelete();
      }
    }
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }

    deleteActionRef.current = onExecuteDelete;
    onUndoRef.current = onUndoLocal;

    if (isMountedRef.current) {
      setUndoState({ isOpen: true, itemName, countdown: 3 });
    }

    intervalRef.current = setInterval(() => {
      if (!isMountedRef.current) {
        if (intervalRef.current) {
          clearInterval(intervalRef.current);
          intervalRef.current = null;
        }
        return;
      }
      setUndoState(prev => {
        if (!prev || prev.countdown <= 1) {
          if (intervalRef.current) {
            clearInterval(intervalRef.current);
            intervalRef.current = null;
          }
          return null;
        }
        return { ...prev, countdown: prev.countdown - 1 };
      });
    }, 1000);

    timeoutRef.current = setTimeout(() => {
      timeoutRef.current = null;
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
      if (deleteActionRef.current) {
        const pendingDelete = deleteActionRef.current;
        deleteActionRef.current = null;
        onUndoRef.current = null;
        pendingDelete();
      }
      if (isMountedRef.current) {
        setUndoState(null);
      }
    }, 3000);
  }, []);

  const executeNow = useCallback(() => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }

    if (deleteActionRef.current) {
      const pendingDelete = deleteActionRef.current;
      deleteActionRef.current = null;
      onUndoRef.current = null;
      pendingDelete();
    } else {
      onUndoRef.current = null;
    }

    if (isMountedRef.current) {
      setUndoState(null);
    }
  }, []);

  const cancelDelete = useCallback(() => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }

    const pendingUndo = onUndoRef.current;
    deleteActionRef.current = null;
    onUndoRef.current = null;

    if (pendingUndo) {
      pendingUndo(); // Restore in local UI state
    }

    if (isMountedRef.current) {
      setUndoState(null);
    }
  }, []);

  return { undoState, triggerDelete, cancelDelete, executeNow };
}
