import { IndexedDBStorage, Replica, SyncClient } from '@ebbsync/core';
import { DEVICES, SCOPE, SEED_PRODUCTS, SYNC_URL } from './config';

export interface Device {
  key: string;
  label: string;
  replica: Replica;
  client: SyncClient;
}

const dbName = (key: string) => `ebbsync-demo-${key}`;

/** Each register gets its own IndexedDB database, so the two behave like separate phones. */
export async function openDevices(): Promise<Device[]> {
  return Promise.all(
    DEVICES.map(async ({ key, label, actor, token }) => {
      const replica = await Replica.open({ storage: await IndexedDBStorage.open(dbName(key)), actor });
      const client = new SyncClient({ replica, url: SYNC_URL, token, scopes: [SCOPE], intervalMs: 3000 });
      return { key, label, replica, client };
    }),
  );
}

/** Give a brand-new store something to sell. Fixed ids mean seeding twice is harmless. */
export async function seedIfEmpty(device: Device): Promise<void> {
  await device.client.syncOnce().catch(() => undefined);
  const { replica } = device;
  if (replica.cursor(SCOPE) > 0 || replica.list('products').length > 0) return;
  for (const { id, ...fields } of SEED_PRODUCTS) replica.set(SCOPE, 'products', id, fields);
}

export async function resetDevices(devices: Device[]): Promise<void> {
  for (const d of devices) {
    d.client.stop();
    await d.replica.close();
  }
  await Promise.all(DEVICES.map(({ key }) => IndexedDBStorage.destroy(dbName(key))));
}
