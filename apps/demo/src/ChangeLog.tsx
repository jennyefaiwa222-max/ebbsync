import { useEffect, useState } from 'react';
import type { Op } from '@ebbsync/core';
import { SCOPE, SYNC_URL, VIEWER_TOKEN } from './config';

interface Entry {
  seq: number;
  op: Op;
}

const describe = (op: Op): string => {
  const target = `${op.collection}/${op.docId}`;
  if (op.kind === 'del') return `delete ${target}`;
  if (op.kind === 'inc') return `${target}.${op.field} ${op.delta >= 0 ? '+' : ''}${op.delta}`;
  return `${target}.${op.field} = ${JSON.stringify(op.value)}`;
};

/** The server's append-only history for the store, read with a read-only token. */
export function ChangeLog() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [head, setHead] = useState(0);
  const [reachable, setReachable] = useState(true);

  useEffect(() => {
    let stopped = false;
    const load = async () => {
      try {
        const res = await fetch(`${SYNC_URL}/v1/log/${SCOPE}?after=${Math.max(0, head - 12)}&limit=12`, {
          headers: { authorization: `Bearer ${VIEWER_TOKEN}` },
        });
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as { entries: Entry[]; head: number };
        if (stopped) return;
        setReachable(true);
        if (body.head !== head) setHead(body.head);
        else setEntries(body.entries.slice().reverse());
      } catch {
        if (!stopped) setReachable(false);
      }
    };
    void load();
    const timer = setInterval(load, 1500);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [head]);

  return (
    <section className="log" aria-label="Server change log">
      <header>
        <h2>Server change log</h2>
        <span className="muted">
          {reachable
            ? `${head} change${head === 1 ? '' : 's'} recorded for ${SCOPE}`
            : `Can't reach ${SYNC_URL}`}
        </span>
      </header>
      {reachable && entries.length === 0 && (
        <p className="muted">Nothing yet. Make a sale on either register.</p>
      )}
      <ol>
        {entries.map(({ seq, op }) => (
          <li key={seq}>
            <span className="seq">#{seq}</span>
            <span className={`kind k-${op.kind}`}>{op.kind}</span>
            <code>{describe(op)}</code>
            <span className="actor">{op.actor}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
