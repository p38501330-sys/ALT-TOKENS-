# Alt Tokens

Buy ALT with USDT/USDC (admin-verified) or trade it peer to peer with escrow, order chat, disputes and support tickets.

- `src/`, `public/`, `schema.sql`, `wrangler.toml`: Cloudflare Worker + D1 web backend and UI (live at https://alt-tokens.alt-tokens.workers.dev)
- `android/`: native Android app that wraps the live site (file picker for QR/screenshot upload included)
- Releases: every push to `android/` builds `Alt-Tokens.apk` and publishes it under **Releases**
- Telegram bot is admin-only. Secrets in Cloudflare: BOT_TOKEN, ADMIN_CHAT_ID, WEBHOOK_SECRET.

## Wallet IDs
Every user has an ALT ID such as `name1234@alt`, shown on Home with a Receive QR (`alt:<id>`).
Users can Send by typing an ID or scanning a QR. `public/wallet.js` and `public/qr.js` hold the UI;
the Worker injects `wallet.js` into the app page and serves `/api/wallet/*`.
Live DB migration: `ALTER TABLE users ADD COLUMN wallet_id TEXT; CREATE UNIQUE INDEX idx_users_wallet ON users(wallet_id);` plus the `transfers` table from `schema.sql`.
