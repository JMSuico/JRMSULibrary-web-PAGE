import { useRef, useState, useCallback, type MouseEvent, type RefObject } from 'react';

export interface DragScrollHandlers<T extends HTMLElement = HTMLDivElement> {
  onMouseDown: (e: MouseEvent<T>) => void;
  onMouseLeave: () => void;
  onMouseUp: () => void;
  onMouseMove: (e: MouseEvent<T>) => void;
}

export interface UseDragScrollResult<T extends HTMLElement = HTMLDivElement> {
  containerRef: RefObject<T | null>;
  isDragging: boolean;
  handlers: DragScrollHandlers<T>;
}

export const computeDragScrollNextLeft = (
  startX: number,
  scrollLeft: number,
  pageX: number,
  offsetLeft: number,
  speedMultiplier: number = 1.5,
): number => {
  const x = pageX - offsetLeft;
  const walk = (x - startX) * speedMultiplier;
  return scrollLeft - walk;
};

export function useDragScroll<T extends HTMLElement = HTMLDivElement>(
  speedMultiplier: number = 1.5,
): UseDragScrollResult<T> {
  const containerRef = useRef<T>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [startX, setStartX] = useState(0);
  const [scrollLeft, setScrollLeft] = useState(0);

  const onMouseDown = useCallback((e: MouseEvent<T>) => {
    const el = containerRef.current;
    if (!el) return;
    setIsDragging(true);
    setStartX(e.pageX - el.offsetLeft);
    setScrollLeft(el.scrollLeft);
    el.style.cursor = 'grabbing';
  }, []);

  const stopDragging = useCallback(() => {
    setIsDragging(false);
    if (containerRef.current) {
      containerRef.current.style.cursor = 'grab';
    }
  }, []);

  const onMouseMove = useCallback(
    (e: MouseEvent<T>) => {
      const el = containerRef.current;
      if (!isDragging || !el) return;
      e.preventDefault();
      el.scrollLeft = computeDragScrollNextLeft(
        startX,
        scrollLeft,
        e.pageX,
        el.offsetLeft,
        speedMultiplier,
      );
    },
    [isDragging, startX, scrollLeft, speedMultiplier],
  );

  return {
    containerRef,
    isDragging,
    handlers: {
      onMouseDown,
      onMouseLeave: stopDragging,
      onMouseUp: stopDragging,
      onMouseMove,
    },
  };
}
