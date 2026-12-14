import { useEffect, useState } from 'react';
import { ChangeLog } from './ChangeLog';
import { DevicePanel } from './DevicePanel';
import { openDevices, resetDevices, seedIfEmpty, type Device } from './device';

export function App() {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let opened: Device[] = [];
    openDevices()
      .then(async (list) => {
        opened = list;
        if (cancelled) return list.forEach((d) => void d.replica.close());
        await seedIfEmpty(list[0]!);
        if (cancelled) return list.forEach((d) => void d.replica.close());
        list.forEach((d) => d.client.start());
        setDevices(list);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
    return () => {
      cancelled = true;
      opened.forEach((d) => d.client.stop());
    };
  }, []);

  const reset = async () => {
    if (devices) await resetDevices(devices);
    location.reload();
  };

  return (
    <main>
      <header className="hero">
        <div className="brand">
          <svg viewBox="0 0 32 32" aria-hidden>
            <rect width="32" height="32" rx="8" fill="currentColor" />
            <path
              d="M7 19c3-4 6-4 9 0s6 4 9 0"
              stroke="#f4c95d"
              strokeWidth="3"
              fill="none"
              strokeLinecap="round"
            />
          </svg>
          <span>ebbsync</span>
        </div>
        <h1>Two registers, one store, spotty Wi‑Fi.</h1>
        <ol className="steps">
          <li>Take one register offline.</li>
          <li>Sell, restock, change prices on both.</li>
          <li>Reconnect. Every sale is still there, and both registers agree.</li>
        </ol>
      </header>

      {error && <p className="error">Could not open local storage: {error}</p>}
      {!devices && !error && <p className="muted center">Opening local databases…</p>}

      {devices && (
        <>
          <div className="devices">
            {devices.map((d) => (
              <DevicePanel key={d.key} device={d} />
            ))}
          </div>
          <ChangeLog />
          <footer className="foot">
            <p>
              Each register stores its data in its own IndexedDB database and keeps working with no server at
              all. Stock uses a counter that adds up sales from every device; prices and names use
              last-writer-wins per field. An inventory count (“Count”) resets stock, and sales rung up after
              it still count.
            </p>
            <button type="button" className="btn ghost" onClick={() => void reset()}>
              Clear this browser’s registers
            </button>
          </footer>
        </>
      )}
    </main>
  );
}
