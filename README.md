# Alt Tokens

Buy ALT with USDT/USDC (manual admin verification) or trade it peer to peer with escrow, order chat, disputes and support tickets.

- Stack: Cloudflare Worker + D1 + static assets. Telegram bot is admin-only.
- Live: https://alt-tokens.alt-tokens.workers.dev
- Admin: open the Admin tab (users, deposits, support/disputes, price, fee, coin, address, QR).
- Secrets (Cloudflare): BOT_TOKEN, ADMIN_CHAT_ID, WEBHOOK_SECRET. Optional var ADMIN_EMAILS.
- Setup: create a D1 database, run `schema.sql`, set the database_id in `wrangler.toml`, then `npx wrangler deploy`.
- Bot commands: /help (admin chat only), /makeadmin email.
