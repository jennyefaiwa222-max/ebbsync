import { createHash } from 'node:crypto';

export type Access = 'read' | 'write';

export interface Principal {
  name: string;
  /** Scope -> access level. A scope not listed is invisible to this token. */
  scopes: Record<string, Access>;
}

/** Shape of EBB_TOKENS / the tokens file: token -> principal. */
export type TokenConfig = Record<string, Principal>;

const hash = (token: string): string => createHash('sha256').update(token).digest('hex');

/**
 * Bearer-token auth. Tokens are kept only as SHA-256 hashes and looked up by hash,
 * so lookups don't leak timing information about the raw token.
 */
export class TokenAuth {
  private readonly principals = new Map<string, Principal>();

  constructor(config: TokenConfig) {
    for (const [token, principal] of Object.entries(config)) {
      if (token.length < 8) throw new Error(`Token for "${principal.name}" is too short (min 8 characters)`);
      for (const [scope, access] of Object.entries(principal.scopes)) {
        if (access !== 'read' && access !== 'write') {
          throw new Error(`Invalid access "${String(access)}" for scope "${scope}" on "${principal.name}"`);
        }
      }
      this.principals.set(hash(token), principal);
    }
    if (this.principals.size === 0) throw new Error('No tokens configured');
  }

  authenticate(header: string | undefined): Principal | null {
    const match = /^Bearer\s+(\S+)$/i.exec(header ?? '');
    return match ? (this.principals.get(hash(match[1]!)) ?? null) : null;
  }
}

export const canRead = (p: Principal, scope: string): boolean => p.scopes[scope] !== undefined;
export const canWrite = (p: Principal, scope: string): boolean => p.scopes[scope] === 'write';

/** Well-known tokens for local development and the demo. Never enable in production. */
export const DEV_TOKENS: TokenConfig = {
  'dev-device-a-token': { name: 'device-a', scopes: { 'shop-1': 'write' } },
  'dev-device-b-token': { name: 'device-b', scopes: { 'shop-1': 'write' } },
  'dev-viewer-token': { name: 'viewer', scopes: { 'shop-1': 'read' } },
  'dev-shop-2-token': { name: 'shop-2-device', scopes: { 'shop-2': 'write' } },
};
