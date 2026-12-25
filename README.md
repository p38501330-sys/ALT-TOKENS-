# Alt Tokens

Buy ALT with USDT/USDC (admin-verified) or trade it peer to peer with escrow, order chat, disputes and support tickets.

- `src/`, `public/`, `schema.sql`, `wrangler.toml`: Cloudflare Worker + D1 web backend and UI (live at https://alt-tokens.alt-tokens.workers.dev)
- `android/`: native Android app that wraps the live site (file picker for QR/screenshot upload included)
- Releases: every push to `android/` builds `Alt-Tokens.apk` and publishes it under **Releases**
- Telegram bot is admin-only. Secrets in Cloudflare: BOT_TOKEN, ADMIN_CHAT_ID, WEBHOOK_SECRET.
