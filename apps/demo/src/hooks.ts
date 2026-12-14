import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Replica, SyncClient, SyncStatus } from '@ebbsync/core';

/** Re-render whenever the replica's visible data changes. Returns a version number. */
export function useReplicaVersion(replica: Replica): number {
  const [store] = useState(() => {
    let version = 0;
    return {
      subscribe: (onChange: () => void) =>
        replica.subscribe(() => {
          version += 1;
          onChange();
        }),
      get: () => version,
    };
  });
  return useSyncExternalStore(store.subscribe, store.get);
}

export function useSyncStatus(client: SyncClient): SyncStatus {
  const [status, setStatus] = useState(client.status);
  useEffect(() => client.onStatus(setStatus), [client]);
  return status;
}
