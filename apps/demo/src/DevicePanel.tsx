import { useState, type FormEvent } from 'react';
import type { Doc } from '@ebbsync/core';
import { SCOPE, money } from './config';
import type { Device } from './device';
import { useReplicaVersion, useSyncStatus } from './hooks';

const num = (v: unknown): number => (typeof v === 'number' ? v : 0);
/** Prices are kept to the cent. */
const toPrice = (v: unknown): number => Math.round(Number(v) * 100) / 100;
const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'item';

export function DevicePanel({ device }: { device: Device }) {
  const { replica, client, label } = device;
  useReplicaVersion(replica);
  const status = useSyncStatus(client);
  const [online, setOnline] = useState(client.isOnline);

  const products = replica.list('products', { scope: SCOPE });
  const sales = replica.list('sales', { scope: SCOPE });
  const takings = sales.reduce((sum, s) => sum + num(s.amount), 0);
  const pending = replica.pendingCount;

  const toggle = () => {
    client.setOnline(!online);
    setOnline(!online);
  };

  const sell = (p: Doc) => {
    replica.increment(SCOPE, 'products', p.id, 'stock', -1);
    replica.set(SCOPE, 'sales', `${p.id}.${crypto.randomUUID().slice(0, 8)}`, {
      productId: p.id,
      name: String(p.name ?? p.id),
      amount: num(p.price),
      register: label,
      at: Date.now(),
    });
  };

  return (
    <section className={`device ${online ? '' : 'is-offline'}`} aria-label={label}>
      <header className="device-head">
        <div>
          <h2>{label}</h2>
          <StatusPill status={status} online={online} pending={pending} />
        </div>
        <div className="device-actions">
          <button
            type="button"
            className="btn ghost"
            onClick={() => void client.syncOnce().catch(() => undefined)}
            disabled={!online}
          >
            Sync now
          </button>
          <button type="button" className={`btn ${online ? 'warn' : 'go'}`} onClick={toggle}>
            {online ? 'Go offline' : 'Reconnect'}
          </button>
        </div>
      </header>

      <div className="takings">
        <span>Sales today</span>
        <strong>{money.format(takings)}</strong>
        <small>
          {sales.length} sale{sales.length === 1 ? '' : 's'} across both registers
        </small>
      </div>

      <ul className="products">
        {products.length === 0 && <li className="empty">No products yet. Add one below.</li>}
        {products.map((p) => (
          <ProductRow key={p.id} product={p} device={device} onSell={() => sell(p)} />
        ))}
      </ul>

      <AddProduct
        onAdd={(name, price, stock) => {
          const id = `${slug(name)}-${crypto.randomUUID().slice(0, 6)}`;
          replica.set(SCOPE, 'products', id, { name, price, stock });
        }}
      />
      {client.lastError && status === 'error' && (
        <p className="error">Sync failed: {client.lastError.message}</p>
      )}
    </section>
  );
}

function StatusPill({ status, online, pending }: { status: string; online: boolean; pending: number }) {
  let text = 'Synced';
  let tone = 'ok';
  if (!online) {
    text = pending > 0 ? `Offline · ${pending} change${pending === 1 ? '' : 's'} waiting` : 'Offline';
    tone = 'off';
  } else if (status === 'error') {
    text = `Server unreachable · ${pending} waiting`;
    tone = 'bad';
  } else if (status === 'syncing' || pending > 0) {
    text = pending > 0 ? `Syncing ${pending}…` : 'Syncing…';
    tone = 'busy';
  }
  return (
    <span className={`pill ${tone}`} role="status">
      <span className="dot" aria-hidden />
      {text}
    </span>
  );
}

function ProductRow({ product, device, onSell }: { product: Doc; device: Device; onSell: () => void }) {
  const { replica } = device;
  const [counting, setCounting] = useState(false);
  const stock = num(product.stock);

  const commitPrice = (value: string) => {
    const price = toPrice(value);
    if (Number.isFinite(price) && price >= 0 && price !== product.price) {
      replica.set(SCOPE, 'products', product.id, { price });
    }
  };

  const submitCount = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const value = Number(new FormData(e.currentTarget).get('count'));
    if (Number.isInteger(value) && value >= 0) replica.set(SCOPE, 'products', product.id, { stock: value });
    setCounting(false);
  };

  return (
    <li className="product">
      <div className="product-main">
        <span className="product-name">{String(product.name ?? product.id)}</span>
        <label className="price">
          <span className="sr-only">Price of {String(product.name)}</span>
          <input
            key={String(product.price)}
            type="number"
            min={0}
            step={0.01}
            defaultValue={num(product.price)}
            onBlur={(e) => commitPrice(e.currentTarget.value)}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          />
        </label>
      </div>
      <div className={`stock ${stock <= 0 ? 'out' : stock < 5 ? 'low' : ''}`} title="Units in stock">
        {stock}
        <small>in stock</small>
      </div>
      <div className="row-actions">
        <button type="button" className="btn sell" onClick={onSell} disabled={stock <= 0}>
          Sell 1
        </button>
        <button
          type="button"
          className="btn ghost"
          onClick={() => replica.increment(SCOPE, 'products', product.id, 'stock', 10)}
        >
          +10
        </button>
        {counting ? (
          <form className="count" onSubmit={submitCount}>
            <input
              name="count"
              type="number"
              min={0}
              defaultValue={stock}
              autoFocus
              aria-label="Counted stock"
            />
            <button type="submit" className="btn ghost">
              Set
            </button>
          </form>
        ) : (
          <button
            type="button"
            className="btn ghost"
            onClick={() => setCounting(true)}
            title="Inventory count: set the number you counted"
          >
            Count
          </button>
        )}
        <button
          type="button"
          className="btn icon"
          aria-label={`Remove ${String(product.name)}`}
          onClick={() => replica.delete(SCOPE, 'products', product.id)}
        >
          ×
        </button>
      </div>
    </li>
  );
}

function AddProduct({ onAdd }: { onAdd: (name: string, price: number, stock: number) => void }) {
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const name = String(data.get('name') ?? '').trim();
    const price = toPrice(data.get('price'));
    const stock = Math.round(Number(data.get('stock')));
    if (!name || !Number.isFinite(price) || !Number.isFinite(stock)) return;
    onAdd(name, price, stock);
    form.reset();
  };
  return (
    <form className="add" onSubmit={submit}>
      <input name="name" placeholder="New product" required maxLength={80} aria-label="Product name" />
      <input name="price" type="number" min={0} step={0.01} placeholder="Price" required aria-label="Price" />
      <input name="stock" type="number" min={0} placeholder="Stock" required aria-label="Stock" />
      <button type="submit" className="btn go">
        Add
      </button>
    </form>
  );
}
