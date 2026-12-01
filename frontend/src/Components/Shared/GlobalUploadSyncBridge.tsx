import { useEffect } from 'react';
import { resumePendingUploadJobs } from '@/src/Libs/uploadJobManager';

/**
 * Rehydrates pending upload/mutation jobs from IndexedDB/localStorage across page refreshes
 * so persistent 'Uploading...' loading toasts resume immediately and queued payloads complete intact.
 */
export const GlobalUploadSyncBridge = () => {
  useEffect(() => {
    void resumePendingUploadJobs();
  }, []);

  return null;
};
