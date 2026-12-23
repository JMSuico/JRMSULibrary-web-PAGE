export type PdfViewMode = 'single' | 'vertical' | 'horizontal';

export const MIN_ZOOM = 0.6;
export const MAX_ZOOM = 2.2;
export const ZOOM_STEP = 0.2;
export const DEFAULT_PAGE_ASPECT_RATIO = 8.5 / 11;

export const normalizeSafePdfUrl = (
  rawPath: string,
  origin: string = typeof window !== 'undefined' ? window.location.origin : 'http://localhost',
): string | null => {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.startsWith('//')) {
    return null;
  }
  try {
    const resolved = new URL(trimmed, origin);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      return null;
    }
    return resolved.href;
  } catch {
    return null;
  }
};

export const setsEqual = (a: Set<number>, b: Set<number>): boolean => {
  if (a.size !== b.size) return false;
  for (const val of a) {
    if (!b.has(val)) return false;
  }
  return true;
};

export const computeSlotWidth = (
  containerWidth: number,
  mode: PdfViewMode,
  zoom: number,
  innerWidth: number = typeof window !== 'undefined' ? window.innerWidth : 1280,
): number => {
  const hostWidth = containerWidth > 64
    ? Math.max(300, containerWidth - 48)
    : Math.min(innerWidth * 0.85, 860);
  const maxBase = mode === 'horizontal'
    ? Math.min(hostWidth * 0.85, 720)
    : Math.min(hostWidth, 880);
  return Math.max(240, Math.floor(maxBase * zoom));
};
