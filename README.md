# Justice For Steve !

Cyberpunk Blackwall live chat board built for **Cloudflare Pages + Cloudflare D1** with zero runtime npm dependencies and zero bundler.

## Features

- **77Net/Chat Blackwall UI**: Double-rail crossing-corner frames, system monospace typography, high-contrast `LIGHT / DARK` toggle, and a `Media Inspector` lightbox for Steve's portrait.
- **Breach Protocol Local Purge (`public/js/breach.js`)**: Hidden `[ ELEVATE ACCESS ]` Cyberpunk 2077 Breach Protocol minigame (`5x5` matrix, 3-byte daemon sequence, 5-slot buffer, `30.0s` timer) that grants a 100% client-side local delete token (`localStorage` only, zero server mutation) with `[ RESTORE (N) ]`.
- **77Net Sponsor & Relay Cross-Links**: Configured in `public/index.html` (`https://sunsetmotel.pages.dev` and `https://justiceforozob.pages.dev`) for easy swapping if Cloudflare Pages subdomains change.
- **Isomorphic Moderation (`public/js/moderation.js`)**: Shared pure-ESM validation running in both browser and Cloudflare Pages Functions — 140 Unicode code-point limit, anti-bypass link blocker, and profanity/slur filter.
- **Atomic D1 Rate Limiting (`functions/_lib/db.js`)**: Single-statement atomic `INSERT ... SELECT ... RETURNING` enforcing 3s cooldown, 8 messages / 60s rolling window, and 30s duplicate guard using salted SHA-256 IP hashes (IPv6 normalized to `/64`).
- **Adaptive Free-Tier Polling (`public/js/chat-client.js`)**: Polls `/api/messages?after=<id>` every `3s`, backing off `3s -> 6s -> 12s -> 20s` on quiet periods (`204 No Content`), resetting on send/focus, and pausing completely when `document.hidden`.

## Local Development (Zero Dependencies)

Requires Node.js >= 22.5 (built-in `node:sqlite`).

```bash
# Run local dev server (default http://127.0.0.1:8788, in-memory SQLite)
npm run dev

# Optional: persist local SQLite database to a file
DB_PATH=./.local-steve.sqlite npm run dev

# Run unit & API integration tests (against real node:sqlite + migrations/0001_init.sql)
npm test

# Run syntax checks across all JS/MJS modules
npm run check
```

## Cloudflare Pages + D1 Deployment

1. **Create the D1 database:**
   ```bash
   npx wrangler d1 create justice-for-steve-db
   ```
2. **Update `wrangler.toml`:**
   Paste the returned `database_id` into `[[d1_databases]]` in `wrangler.toml`.
3. **Apply the schema migration to D1:**
   ```bash
   npx wrangler d1 migrations apply DB --remote
   ```
4. **Configure the required production secret (`RATE_LIMIT_SALT`):**
   ```bash
   npx wrangler pages secret put RATE_LIMIT_SALT --project-name justiceforsteve
   ```
   *(Production fails closed with HTTP `500` if `RATE_LIMIT_SALT` is unset.)*
5. **Deploy to Cloudflare Pages:**
   ```bash
   npx wrangler pages deploy
   ```

### Local Wrangler Preview

```bash
npx wrangler d1 migrations apply DB --local
npx wrangler pages dev public --d1 DB=<your-database-id> --binding DEV_MODE=1 --binding RATE_LIMIT_SALT=local-dev-salt
```

## Scaling / High-Traffic Upgrade Path

Adaptive HTTP polling against D1 (`204` on empty incremental polls, paused on hidden tabs) comfortably fits Cloudflare's free tier for small-to-medium traffic. If the board grows to thousands of concurrent viewers, upgrade to a **Cloudflare Workers Paid Plan** with a **Durable Object + Hibernatable WebSockets** room for push fan-out while keeping `public/js/moderation.js` and the D1 persistence schema unchanged.
