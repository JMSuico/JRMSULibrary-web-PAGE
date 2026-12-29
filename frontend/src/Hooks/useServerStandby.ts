import { useEffect, useState } from 'react';
import {
  getServerStandbySnapshot,
  probeServerStandby,
  subscribeServerStandby,
  type ServerStandbySnapshot,
} from '@/src/Libs/serverStandby';

export interface UseServerStandbyOptions {
  probeOnMount?: boolean;
}

const STANDBY_RECOVERY_POLL_MS = 60000;

export const useServerStandby = (options?: UseServerStandbyOptions): ServerStandbySnapshot => {
  const probeOnMount = options?.probeOnMount === true;
  const [snapshot, setSnapshot] = useState<ServerStandbySnapshot>(() => getServerStandbySnapshot());

  useEffect(() => {
    setSnapshot(getServerStandbySnapshot());
    const unsubscribe = subscribeServerStandby((nextSnapshot) => {
      setSnapshot(nextSnapshot);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!probeOnMount) return;

    void probeServerStandby();

    const intervalId = setInterval(() => {
      if (
        getServerStandbySnapshot().isStandby &&
        typeof document !== 'undefined' &&
        document.visibilityState === 'visible'
      ) {
        void probeServerStandby();
      }
    }, STANDBY_RECOVERY_POLL_MS);

    return () => {
      clearInterval(intervalId);
    };
  }, [probeOnMount]);

  return snapshot;
};
