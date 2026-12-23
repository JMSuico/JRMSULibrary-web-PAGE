import React, { useState, useEffect } from 'react';
import { contactApi } from '@/src/Endpoints/contactApi';

export interface AttachmentUploaderProps {
  file: File;
  onComplete: (id: string) => void;
  onError: (err: string) => void;
  onRemove: () => void;
}

export const AttachmentUploader: React.FC<AttachmentUploaderProps> = ({ file, onComplete, onError, onRemove }) => {
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState<'uploading' | 'completed' | 'error' | 'paused'>('uploading');

  useEffect(() => {
    let isCancelled = false;

    const startUpload = async () => {
      setStatus('uploading');
      try {
        const res = await contactApi.uploadAttachment(file, (p) => {
          if (!isCancelled) setProgress(p);
        });
        if (!isCancelled) {
          setProgress(100);
          setStatus('completed');
          onComplete(res.file_id);
        }
      } catch (err: unknown) {
        if (!isCancelled) {
          setStatus('error');
          onError(err instanceof Error ? err.message : 'Upload failed');
        }
      }
    };

    if (navigator.onLine) {
      startUpload();
    } else {
      setStatus('paused');
    }

    const handleOffline = () => setStatus('paused');
    const handleOnline = () => {
      setStatus((prev) => {
        if (prev === 'paused' || prev === 'error') {
          startUpload();
          return 'uploading';
        }
        return prev;
      });
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      isCancelled = true;
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [file]);

  return (
    <div className="flex flex-col gap-1 mt-2 text-xs bg-gray-50 p-2 rounded border border-gray-100 relative pr-6">
      <div className="flex justify-between text-gray-700">
        <span className="truncate max-w-[250px] font-medium">{file.name}</span>
        <span className="font-semibold">{status === 'uploading' ? `${progress}%` : status === 'completed' ? 'Done' : status === 'paused' ? 'Paused (Offline)' : 'Failed'}</span>
      </div>
      <div className="w-full bg-gray-200 rounded-full h-1.5 mt-1">
        <div className={`h-1.5 rounded-full transition-all duration-300 ${status === 'completed' ? 'bg-green-500' : status === 'error' ? 'bg-red-500' : status === 'paused' ? 'bg-orange-500' : 'bg-blue-500'}`} style={{ width: `${progress}%` }}></div>
      </div>
      <button onClick={onRemove} className="absolute right-2 top-2 text-gray-400 hover:text-red-500" aria-label="Remove attachment">&times;</button>
    </div>
  );
};
