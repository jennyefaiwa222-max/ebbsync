# Security

Please report vulnerabilities privately through GitHub's **Report a vulnerability** button
(Security tab), not in public issues.

Deployment notes:

- Never run with `EBB_DEV_TOKENS=1` outside your own machine. Those tokens are public.
- Generate tokens with `openssl rand -hex 32` and pass them via `EBB_TOKENS` or `EBB_TOKENS_FILE`.
  The server only keeps their SHA-256 hashes in memory.
- Serve the API over HTTPS and set `EBB_CORS_ORIGIN` to your app's origin.
- Tokens given to a browser app can be read by anyone using that browser. Give each device its own
  token with the narrowest scopes it needs, so a leaked token can be revoked on its own.
