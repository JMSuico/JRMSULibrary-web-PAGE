import { useState, useEffect } from 'react';
import { BookOpen } from 'lucide-react';
import { getImageUrl, getThumbnailUrl } from '@/src/Libs/apiClient';

export interface BookCoverPreviewProps {
  coverImage: string | null | undefined;
  title: string;
}

/**
 * Renders a book cover thumbnail with fallback to the full image and a BookOpen placeholder.
 * Resets error/fallback state whenever `coverImage` changes so updated covers never stay hidden.
 */
export function BookCoverPreview({ coverImage, title }: BookCoverPreviewProps) {
  const [useFullFallback, setUseFullFallback] = useState(false);
  const [hasPermanentError, setHasPermanentError] = useState(false);

  useEffect(() => {
    setUseFullFallback(false);
    setHasPermanentError(false);
  }, [coverImage]);

  const thumbnailUrl = getThumbnailUrl(coverImage);
  const fullUrl = getImageUrl(coverImage);
  const activeSrc = useFullFallback ? fullUrl : (thumbnailUrl || fullUrl);

  return (
    <div
      style={{
        height: 140,
        background: 'var(--color-gray-100)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        borderTopLeftRadius: 12,
        borderTopRightRadius: 12,
        position: 'relative',
      }}
    >
      <BookOpen size={40} color="var(--color-gray-400)" />
      {activeSrc && !hasPermanentError && (
        <img
          key={activeSrc}
          src={activeSrc}
          alt={title}
          loading="lazy"
          decoding="async"
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            borderTopLeftRadius: 12,
            borderTopRightRadius: 12,
          }}
          onLoad={(e) => {
            e.currentTarget.style.display = '';
            delete e.currentTarget.dataset.fallbackApplied;
          }}
          onError={(e) => {
            const img = e.currentTarget;
            if (!useFullFallback && fullUrl && fullUrl !== activeSrc) {
              img.dataset.fallbackApplied = '1';
              setUseFullFallback(true);
              return;
            }
            img.style.display = 'none';
            setHasPermanentError(true);
          }}
        />
      )}
    </div>
  );
}
