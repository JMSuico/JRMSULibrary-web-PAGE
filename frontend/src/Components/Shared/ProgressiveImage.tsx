import React, { useEffect, useState } from 'react';
import { getImageUrl, getThumbnailUrl } from '@/src/Libs/apiClient';

interface ProgressiveImageProps {
  src: string | null | undefined;
  alt: string;
  className?: string;
  preferThumbnail?: boolean;
  loading?: 'lazy' | 'eager';
  decoding?: 'async' | 'sync' | 'auto';
  fetchPriority?: 'high' | 'low' | 'auto';
  draggable?: boolean;
  fallbackSrc?: string;
  hideOnError?: boolean;
}

type ResolveStage = 'thumb' | 'full' | 'fallback' | 'hidden';

/**
 * Loads compressed `_thumb.webp` thumbnails first when available on `/media/`,
 * falling back cleanly to the full image URL (and optional placeholder) on error.
 */
export const ProgressiveImage: React.FC<ProgressiveImageProps> = ({
  src,
  alt,
  className = '',
  preferThumbnail = true,
  loading = 'lazy',
  decoding = 'async',
  fetchPriority = 'auto',
  draggable,
  fallbackSrc,
  hideOnError = false,
}) => {
  const fullUrl = getImageUrl(src);
  const thumbUrl = preferThumbnail ? getThumbnailUrl(src) : fullUrl;
  const hasDistinctThumb = Boolean(preferThumbnail && thumbUrl && thumbUrl !== fullUrl);

  const [stage, setStage] = useState<ResolveStage>(() => {
    if (!fullUrl) return fallbackSrc ? 'fallback' : 'hidden';
    return hasDistinctThumb ? 'thumb' : 'full';
  });

  useEffect(() => {
    if (!fullUrl) {
      setStage(fallbackSrc ? 'fallback' : 'hidden');
    } else {
      setStage(hasDistinctThumb ? 'thumb' : 'full');
    }
  }, [fullUrl, hasDistinctThumb, fallbackSrc]);

  if (stage === 'hidden') return null;

  const activeSrc =
    stage === 'thumb'
      ? thumbUrl
      : stage === 'full'
        ? fullUrl
        : (fallbackSrc || '');

  if (!activeSrc) return null;

  return (
    <img
      src={activeSrc}
      alt={alt}
      className={className}
      loading={loading}
      decoding={decoding}
      fetchPriority={fetchPriority}
      draggable={draggable}
      onError={() => {
        if (stage === 'thumb') {
          setStage('full');
        } else if (stage === 'full' && fallbackSrc) {
          setStage('fallback');
        } else if (hideOnError) {
          setStage('hidden');
        }
      }}
    />
  );
};
