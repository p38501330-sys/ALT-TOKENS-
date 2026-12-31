// Alt Tokens - Cloudflare Worker: app API, admin panel API and Telegram admin bot
const enc = new TextEncoder();
const r6 = (n) => Math.round(n * 1e6) / 1e6;
const now = () => Math.floor(Date.now() / 1000);
const ORDER_TTL = 30 * 60; // unpaid P2P orders auto-cancel after 30 min
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const fail = (m, s = 400) => json({ error: m }, s);
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const randHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

/* ---------- images (stored as small data URLs) ---------- */
const IMG_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
// '' = no image, null = invalid or too large
const cleanImage = (v, max = 450000) => {
  if (!v) return '';
  v = String(v);
  return v.length <= max && IMG_RE.test(v) ? v : null;
};
function dataUrlToBlob(u) {
  const mime = u.slice(5, u.indexOf(';'));
  const bin = atob(u.slice(u.indexOf(',') + 1));
  const a = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
  return new Blob([a], { type: mime });
}

/* ---------- auth ---------- */
async function sha256(s) { return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))); }
async function hashPassword(password, saltHex) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const salt = Uint8Array.from(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
  return hex(new Uint8Array(bits));
}
function safeEq(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function newSession(env, userId) {
  const token = randHex(32);
  await env.DB.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').bind(await sha256(token), userId, now() + 30 * 86400).run();
  return token;
}
const bearer = (req) => { const h = req.headers.get('authorization') || ''; return h.startsWith('Bearer ') ? h.slice(7) : ''; };
async function sessionUser(env, req) {
  const token = bearer(req);
  if (!token) return null;
  const u = await env.DB.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?').bind(await sha256(token), now()).first();
  if (u && now() - u.last_seen > 60) await env.DB.prepare('UPDATE users SET last_seen=? WHERE id=?').bind(now(), u.id).run();
  return u;
}
const adminEmails = (env) => String(env.ADMIN_EMAILS || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
const isAdminUser = (env, u) => !!u && (u.is_admin === 1 || adminEmails(env).includes(u.email));

/* ---------- telegram (admin alerts + admin bot only) ---------- */
async function tg(env, method, body) {
  if (!env.BOT_TOKEN) return {};
  try {
    const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return await r.json();
  } catch { return {}; }
}
const say = (env, chat_id, text, extra = {}) => tg(env, 'sendMessage', { chat_id, text, parse_mode: 'HTML', ...extra });
const alertAdmin = (env, text, extra) => (env.ADMIN_CHAT_ID ? say(env, env.ADMIN_CHAT_ID, text, extra) : Promise.resolve({}));
async function sendProof(env, caption, markup, dataUrl) {
  if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID) return false;
  try {
    const f = new FormData();
    f.append('chat_id', env.ADMIN_CHAT_ID);
    f.append('photo', dataUrlToBlob(dataUrl), 'proof.jpg');
    f.append('parse_mode', 'HTML');
    f.append('caption', caption);
    f.append('reply_markup', JSON.stringify(markup));
    const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendPhoto`, { method: 'POST', body: f }).then((x) => x.json());
    return !!r.ok;
  } catch { return false; }
}
const who = (u) => `${esc(u?.name || 'user')} (${esc(u?.email || '')}) #${u?.id}`;

/* ---------- data helpers ---------- */
async function getSettings(env, withQr = false) {
  const { results } = await env.DB.prepare(withQr ? 'SELECT key,value FROM settings' : "SELECT key,value FROM settings WHERE key NOT IN ('deposit_qr','upi_qr')").all();
  const s = {};
  for (const r of results) s[r.key] = r.value;
  return s;
}
const setSetting = (env, key, value) => env.DB.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(key, String(value)).run();
const notify = (env, userId, text) => env.DB.prepare('INSERT INTO notifications(user_id,text,created_at) VALUES(?,?,?)').bind(userId, text, now()).run();
const sysMsg = (env, orderId, text, image = '') => env.DB.prepare('INSERT INTO messages(order_id,sender_id,text,image,created_at) VALUES(?,?,?,?,?)').bind(orderId, 0, text, image, now()).run();
const getOrderFor = (env, id, uid) => env.DB.prepare('SELECT * FROM orders WHERE id=? AND (buyer_id=? OR seller_id=?)').bind(id, uid, uid).first();

async function returnEscrow(env, o) {
  const back = await env.DB.prepare("UPDATE ads SET remaining=remaining+? WHERE id=? AND status='open'").bind(o.amount, o.ad_id).run();
  if (!back.meta.changes) await env.DB.prepare('UPDATE users SET balance=balance+? WHERE id=?').bind(o.amount, o.seller_id).run();
}
async function cancelOrder(env, id) {
  const o = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(id).first();
  if (!o) return false;
  const upd = await env.DB.prepare("UPDATE orders SET status='cancelled', updated_at=? WHERE id=? AND status='pending'").bind(now(), id).run();
  if (!upd.meta.changes) return false;
  await returnEscrow(env, o);
  return o;
}
async function releaseToBuyer(env, o) {
  const feePct = Number((await getSettings(env)).p2p_fee) || 0;
  const got = r6(o.amount - r6((o.amount * feePct) / 100));
  await env.DB.prepare('UPDATE users SET balance=balance+? WHERE id=?').bind(got, o.buyer_id).run();
  await notify(env, o.buyer_id, `Order #${o.id} is complete. ${got} ALT was added to your wallet.`);
  await notify(env, o.seller_id, `Order #${o.id} is complete. The ALT was released to the buyer.`);
}
async function reviewDeposit(env, id, approve) {
  const d = await env.DB.prepare('SELECT * FROM deposits WHERE id=?').bind(id).first();
  if (!d) return 'missing';
  const u = await env.DB.prepare("UPDATE deposits SET status=? WHERE id=? AND status='pending'").bind(approve ? 'approved' : 'rejected', id).run();
  if (!u.meta.changes) return 'done';
  if (approve) {
    await env.DB.prepare('UPDATE users SET balance=balance+? WHERE id=?').bind(d.alt, d.user_id).run();
    await notify(env, d.user_id, `Deposit #${id} approved. ${d.alt} ALT was added to your wallet.`);
  } else {
    await notify(env, d.user_id, `Deposit #${id} was rejected. Open a support ticket with your transaction hash if you think this is a mistake.`);
  }
  return 'ok';
}
async function resolveDispute(env, orderId, action) {
  const o = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(orderId).first();
  if (!o) return false;
  const status = action === 'release' ? 'released' : 'refunded';
  const u = await env.DB.prepare("UPDATE orders SET status=?, updated_at=? WHERE id=? AND status='disputed'").bind(status, now(), orderId).run();
  if (!u.meta.changes) return false;
  let text;
  if (action === 'release') {
    await releaseToBuyer(env, o);
    text = 'Admin decision: the ALT was released to the buyer.';
  } else {
    await env.DB.prepare('UPDATE users SET balance=balance+? WHERE id=?').bind(o.amount, o.seller_id).run();
    await notify(env, o.seller_id, `Dispute on order #${orderId} resolved: ${o.amount} ALT returned to your wallet.`);
    await notify(env, o.buyer_id, `Dispute on order #${orderId} was resolved in the seller's favour.`);
    text = 'Admin decision: the ALT was returned to the seller.';
  }
  await sysMsg(env, orderId, text);
  const { results } = await env.DB.prepare("SELECT id FROM tickets WHERE order_id=? AND status='open'").bind(orderId).all();
  for (const t of results) {
    await env.DB.prepare("INSERT INTO ticket_messages(ticket_id,sender,sender_id,text,created_at) VALUES(?,?,?,?,?)").bind(t.id, 'admin', 0, text, now()).run();
    await env.DB.prepare("UPDATE tickets SET status='closed', updated_at=? WHERE id=?").bind(now(), t.id).run();
  }
  return true;
}

/* ---------- wallet IDs and transfers ---------- */
const WALLET_RE = /^[a-z0-9]{1,12}@alt$/;
const normWallet = (v) => String(v || '').trim().toLowerCase().replace(/^alt:/, '');
async function ensureWallet(env, u) {
  if (u.wallet_id) return u.wallet_id;
  const slug = String(u.name || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'user';
  for (let i = 0; i < 12; i++) {
    const id = `${slug}${1000 + Math.floor(Math.random() * 9000)}@alt`;
    try {
      await env.DB.prepare('UPDATE users SET wallet_id=? WHERE id=? AND wallet_id IS NULL').bind(id, u.id).run();
      const row = await env.DB.prepare('SELECT wallet_id FROM users WHERE id=?').bind(u.id).first();
      if (row && row.wallet_id) return row.wallet_id;
    } catch { /* id already taken, try another */ }
  }
  return '';
}

/* ---------- payment methods (admin can switch each on or off) ---------- */
const pmOn = (S, k, def = false) => (S[k] === undefined || S[k] === '' ? def : S[k] === '1');
const gwReady = (S, env) => !!(S.razorpay_key_id && env.RAZORPAY_KEY_SECRET);
async function rzp(env, S, method, path, payload) {
  const res = await fetch('https://api.razorpay.com/v1' + path, {
    method,
    headers: { authorization: 'Basic ' + btoa(`${S.razorpay_key_id}:${env.RAZORPAY_KEY_SECRET}`), 'content-type': 'application/json' },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((d.error && d.error.description) || 'The payment gateway did not respond');
  return d;
}
// Checks with Razorpay whether a gateway deposit was paid, and credits ALT once. Returns approved | rejected | waiting.
async function settleGateway(env, dep) {
  if (dep.status === 'approved') return 'approved';
  if (dep.status !== 'awaiting') return 'rejected';
  const S = await getSettings(env);
  if (!gwReady(S, env) || !dep.gw_order) return 'waiting';
  const list = await rzp(env, S, 'GET', `/orders/${dep.gw_order}/payments`);
  const paid = (list.items || []).find((p) => p.status === 'captured' && p.amount >= Math.round(dep.inr * 100));
  if (!paid) return 'waiting';
  const kind = paid.method === 'card' ? (paid.card && paid.card.type === 'credit' ? 'card_credit' : 'card_debit') : paid.method === 'netbanking' ? 'netbanking' : paid.method === 'upi' ? 'upi' : '';
  if (!kind || !pmOn(S, 'pm_' + kind)) {
    // the admin switched this method off: give the money back
    try { await rzp(env, S, 'POST', `/payments/${paid.id}/refund`, { amount: paid.amount }); } catch { /* admin can refund from the Razorpay dashboard */ }
    const r = await env.DB.prepare("UPDATE deposits SET status='rejected', gw_payment=? WHERE id=? AND status='awaiting'").bind(paid.id, dep.id).run();
    if (r.meta.changes) await notify(env, dep.user_id, `Deposit #${dep.id} could not be accepted because that payment method is switched off. Your money is being refunded.`);
    return 'rejected';
  }
  const u = await env.DB.prepare("UPDATE deposits SET status='approved', gw_payment=? WHERE id=? AND status='awaiting'").bind(paid.id, dep.id).run();
  if (!u.meta.changes) return 'approved';
  await env.DB.prepare('UPDATE users SET balance=balance+? WHERE id=?').bind(dep.alt, dep.user_id).run();
  await notify(env, dep.user_id, `Payment received. ${dep.alt} ALT was added to your wallet.`);
  try { await say(env, env.ADMIN_CHAT_ID, `<b>Gateway payment</b> deposit #${dep.id}: ₹${dep.inr} paid by ${esc(kind)}. ${dep.alt} ALT credited automatically.`); } catch { /* ignore */ }
  return 'approved';
}

/* ---------- loans against the wallet balance ---------- */
const sNum = (S, k, d) => (S[k] === undefined || S[k] === '' ? d : Number(S[k]));
const loanPlans = (S) => String(S.loan_plans || '3:10,6:12,12:14').split(',').map((x) => x.trim().split(':')).map(([n, r]) => ({ periods: Math.floor(Number(n)), rate: Number(r) })).filter((p) => p.periods >= 1 && p.periods <= 120 && Number.isFinite(p.rate) && p.rate >= 0 && p.rate <= 200);
function loanCalc(P, rate, n, days, type) {
  const r = (rate / 100) * (days / 365);
  let emi;
  if (type === 'flat') emi = (P * (1 + (rate / 100) * ((n * days) / 365))) / n;
  else emi = r === 0 ? P / n : (P * r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1);
  emi = r6(emi);
  return { emi, total: r6(emi * n), interest: r6(emi * n - P) };
}
// principal still owed after the EMIs paid so far
function loanOutstanding(l) {
  const k = l.paid_count, n = l.periods;
  if (k >= n) return 0;
  const r = (l.rate / 100) * (l.period_days / 365);
  if (l.type === 'flat' || r === 0) return r6((l.principal * (n - k)) / n);
  const g = Math.pow(1 + r, k);
  return Math.max(0, r6(l.principal * g - (l.emi * (g - 1)) / r));
}
const loanView = (l) => ({ ...l, outstanding: loanOutstanding(l), due_now: r6(l.emi + l.late_fees), foreclose: r6(loanOutstanding(l) + l.late_fees) });
async function startLoan(env, id) {
  const l = await env.DB.prepare('SELECT * FROM loans WHERE id=?').bind(id).first();
  if (!l) return 'missing';
  const claim = await env.DB.prepare("UPDATE loans SET status='active', approved_at=?, next_due=? WHERE id=? AND status='pending'").bind(now(), now() + l.period_days * 86400, id).run();
  if (!claim.meta.changes) return 'done';
  const mv = await env.DB.prepare('UPDATE users SET balance=balance-?+? WHERE id=? AND balance>=?').bind(l.collateral, l.principal, l.user_id, l.collateral).run();
  if (!mv.meta.changes) {
    await env.DB.prepare("UPDATE loans SET status='rejected', closed_at=? WHERE id=?").bind(now(), id).run();
    await notify(env, l.user_id, `Loan #${id} could not start because your wallet no longer has enough ALT for the loan security.`);
    return 'balance';
  }
  const due = new Date((now() + l.period_days * 86400) * 1000).toISOString().slice(0, 10);
  await notify(env, l.user_id, `Loan #${id} is active. ${l.principal} ALT was added to your wallet${l.collateral > 0 ? ` and ${l.collateral} ALT is held as security until you repay` : ''}. Your first EMI of ${l.emi} ALT is due on ${due}.`);
  return 'ok';
}
async function loanPay(env, l, mode) {
  if (l.status !== 'active') return 'closed';
  const amount = r6((mode === 'full' ? loanOutstanding(l) : l.emi) + l.late_fees);
  const count = mode === 'full' ? l.periods : l.paid_count + 1;
  const done = count >= l.periods;
  const d = await env.DB.prepare('UPDATE users SET balance=balance-? WHERE id=? AND balance>=?').bind(amount, l.user_id, amount).run();
  if (!d.meta.changes) return 'insufficient';
  const u = await env.DB.prepare("UPDATE loans SET paid_count=?, paid=paid+?, late_fees=0, late_for=0, next_due=?, status=?, closed_at=? WHERE id=? AND status='active' AND paid_count=?")
    .bind(count, amount, l.next_due + l.period_days * 86400, done ? 'closed' : 'active', done ? now() : null, l.id, l.paid_count).run();
  if (!u.meta.changes) { await env.DB.prepare('UPDATE users SET balance=balance+? WHERE id=?').bind(amount, l.user_id).run(); return 'busy'; }
  await env.DB.prepare('INSERT INTO loan_payments(loan_id,amount,kind,created_at) VALUES(?,?,?,?)').bind(l.id, amount, mode === 'full' ? 'full' : 'emi', now()).run();
  if (done) {
    if (l.collateral > 0) await env.DB.prepare('UPDATE users SET balance=balance+? WHERE id=?').bind(l.collateral, l.user_id).run();
    await notify(env, l.user_id, `Loan #${l.id} is fully repaid.${l.collateral > 0 ? ` Your ${l.collateral} ALT security was returned to your wallet.` : ''}`);
  }
  return 'ok';
}
async function loanDefault(env, l) {
  const claim = await env.DB.prepare("UPDATE loans SET status='defaulted', closed_at=? WHERE id=? AND status='active'").bind(now(), l.id).run();
  if (!claim.meta.changes) return;
  const owed = r6(loanOutstanding(l) + l.late_fees);
  const seized = r6(Math.min(l.collateral, owed));
  const back = r6(l.collateral - seized);
  if (back > 0) await env.DB.prepare('UPDATE users SET balance=balance+? WHERE id=?').bind(back, l.user_id).run();
  await env.DB.prepare('UPDATE loans SET seized=? WHERE id=?').bind(seized, l.id).run();
  await notify(env, l.user_id, `Loan #${l.id} was closed as unpaid. ${seized} ALT of your security was used to cover it${back > 0 ? ` and ${back} ALT was returned` : ''}.`);
  try { await say(env, env.ADMIN_CHAT_ID, `<b>Loan #${l.id} defaulted.</b> Owed ${owed} ALT, security used ${seized} ALT${seized < owed ? `, shortfall ${r6(owed - seized)} ALT` : ''}.`); } catch { /* ignore */ }
}
async function loanCron(env) {
  const S = await getSettings(env);
  const lateFee = sNum(S, 'loan_late_fee', 2), grace = sNum(S, 'loan_grace', 7);
  const { results } = await env.DB.prepare("SELECT * FROM loans WHERE status='active' AND next_due<=? ORDER BY id LIMIT 50").bind(now()).all();
  for (const l of results) {
    const r = await loanPay(env, l, 'emi');
    if (r === 'ok') { await notify(env, l.user_id, `EMI ${l.paid_count + 1} of ${l.periods} for loan #${l.id} (${r6(l.emi + l.late_fees)} ALT) was paid from your wallet.`); continue; }
    if (r !== 'insufficient') continue;
    if (l.late_for !== l.next_due) {
      const fee = r6((l.emi * lateFee) / 100);
      await env.DB.prepare('UPDATE loans SET late_fees=late_fees+?, late_for=? WHERE id=?').bind(fee, l.next_due, l.id).run();
      await notify(env, l.user_id, `Your EMI of ${l.emi} ALT for loan #${l.id} is overdue. Add ALT to your wallet. A late fee of ${fee} ALT was added.`);
    }
    if (now() > l.next_due + grace * 86400) await loanDefault(env, l);
  }
}

/* ---------- worker entry ---------- */
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    try {
      if (env.WEBHOOK_SECRET && url.pathname === `/webhook/${env.WEBHOOK_SECRET}` && req.method === 'POST') {
        ctx.waitUntil(handleUpdate(await req.json(), env).catch((e) => console.error(e)));
        return new Response('ok');
      }
      if (url.pathname.startsWith('/api/')) return await handleApi(req, env, url);
    } catch (e) {
      console.error(e);
      return fail('Server error', 500);
    }
    const res = await env.ASSETS.fetch(req);
    // load the wallet feature script into the app page
    if (typeof HTMLRewriter !== 'undefined' && (res.headers.get('content-type') || '').includes('text/html')) {
      return new HTMLRewriter().on('body', { element(el) { el.append('<script src="/wallet.js"></script><script src="/pay.js"></script><script src="/live.js"></script><script src="/loan.js"></script>', { html: true }); } }).transform(res);
    }
    return res;
  },
  async scheduled(_e, env) {
    await env.DB.prepare('DELETE FROM sessions WHERE expires_at<?').bind(now()).run();
    try { await loanCron(env); } catch { /* retried in 5 minutes */ }
    const { results } = await env.DB.prepare("SELECT id FROM orders WHERE status='pending' AND created_at<?").bind(now() - ORDER_TTL).all();
    for (const r of results) {
      const o = await cancelOrder(env, r.id);
      if (!o) continue;
      await sysMsg(env, o.id, 'Order cancelled automatically because it was not paid within 30 minutes.');
      await notify(env, o.buyer_id, `Order #${o.id} was cancelled because it was not paid in time.`);
      await notify(env, o.seller_id, `Order #${o.id} was cancelled because the buyer did not pay in time.`);
    }
  },
};

/* ---------- API ---------- */
async function handleApi(req, env, url) {
  const path = url.pathname.replace(/^\/api/, '');
  const m = req.method;
  const body = () => req.json().catch(() => ({}));
  let mt;

  /* --- public auth routes --- */
  if (path === '/auth/register' && m === 'POST') {
    const b = await body();
    const email = String(b.email || '').trim().toLowerCase();
    const password = String(b.password || '');
    const name = String(b.name || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 120) return fail('Enter a valid email address');
    if (password.length < 8 || password.length > 100) return fail('Password must be at least 8 characters');
    if (name.length < 2 || name.length > 20) return fail('Display name must be 2-20 characters');
    const salt = randHex(16);
    let ins;
    try {
      ins = await env.DB.prepare('INSERT INTO users(email,name,pass_hash,salt,created_at) VALUES(?,?,?,?,?)').bind(email, name, await hashPassword(password, salt), salt, now()).run();
    } catch { return fail('This email is already registered'); }
    return json({ token: await newSession(env, ins.meta.last_row_id) });
  }
  if (path === '/auth/login' && m === 'POST') {
    const b = await body();
    const email = String(b.email || '').trim().toLowerCase();
    const password = String(b.password || '');
    const u = await env.DB.prepare('SELECT * FROM users WHERE email=?').bind(email).first();
    if (!u) { await hashPassword(password, '00'.repeat(16)); return fail('Wrong email or password', 401); }
    if (u.locked_until > now()) return fail('Too many attempts. Try again in a few minutes.', 429);
    if (!safeEq(await hashPassword(password, u.salt), u.pass_hash)) {
      const fails = u.fails + 1;
      await env.DB.prepare('UPDATE users SET fails=?, locked_until=? WHERE id=?').bind(fails >= 5 ? 0 : fails, fails >= 5 ? now() + 900 : 0, u.id).run();
      return fail('Wrong email or password', 401);
    }
    if (u.banned) return fail('Account suspended', 403);
    await env.DB.prepare('UPDATE users SET fails=0, locked_until=0 WHERE id=?').bind(u.id).run();
    return json({ token: await newSession(env, u.id) });
  }
  if (path === '/auth/logout' && m === 'POST') {
    const t = bearer(req);
    if (t) await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await sha256(t)).run();
    return json({ ok: true });
  }

  /* --- everything below needs a logged-in user --- */
  const me = await sessionUser(env, req);
  if (!me) return fail('Please log in', 401);
  if (me.banned) return fail('Account suspended', 403);
  const admin = isAdminUser(env, me);
  if (path.startsWith('/admin/')) {
    if (!admin) return fail('Forbidden', 403);
    return adminApi(req, env, url, path.slice(6), m, me);
  }

  if (path === '/me' && m === 'GET') {
    const S = await getSettings(env);
    const un = await env.DB.prepare(`SELECT COUNT(*) c FROM messages m JOIN orders o ON o.id=m.order_id
      WHERE (o.buyer_id=? OR o.seller_id=?) AND m.sender_id!=? AND m.id > COALESCE((SELECT last_id FROM chat_reads r WHERE r.order_id=o.id AND r.user_id=?),0)`).bind(me.id, me.id, me.id, me.id).first();
    return json({
      user: { id: me.id, name: me.name, email: me.email, balance: me.balance, is_admin: admin, wallet_id: await ensureWallet(env, me) },
      price: Number(S.price), fee: Number(S.p2p_fee), min_deposit: Number(S.min_deposit),
      coin: S.deposit_coin || 'USDT', network: S.deposit_network || 'BEP20 (BSC)', deposit_open: !!S.deposit_address, unread: un.c,
    });
  }
  if (path === '/notifications' && m === 'GET') {
    const { results } = await env.DB.prepare('SELECT id,text,created_at FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 15').bind(me.id).all();
    return json({ notes: results });
  }

  /* --- wallet: send and receive ALT by wallet ID --- */
  if (path === '/wallet/lookup' && m === 'GET') {
    const id = normWallet(url.searchParams.get('id'));
    if (!WALLET_RE.test(id)) return fail('That is not a valid ALT ID');
    const t = await env.DB.prepare('SELECT id,name,banned FROM users WHERE wallet_id=?').bind(id).first();
    if (!t || t.banned) return fail('No wallet found with this ID', 404);
    return json({ id, name: t.name, self: t.id === me.id });
  }
  if (path === '/wallet/send' && m === 'POST') {
    const b = await body();
    const to = normWallet(b.to);
    const amount = r6(Number(b.amount));
    const note = String(b.note || '').trim().slice(0, 80);
    if (!WALLET_RE.test(to)) return fail('Enter a valid ALT ID');
    if (!(amount >= 0.0001) || amount > 1e9) return fail('Minimum transfer is 0.0001 ALT');
    const t = await env.DB.prepare('SELECT id,name,banned FROM users WHERE wallet_id=?').bind(to).first();
    if (!t || t.banned) return fail('No wallet found with this ID', 404);
    if (t.id === me.id) return fail("You can't send ALT to yourself");
    const recent = await env.DB.prepare('SELECT COUNT(*) c FROM transfers WHERE from_id=? AND created_at>?').bind(me.id, now() - 3600).first();
    if (recent.c >= 30) return fail('Too many transfers this hour. Try again later.', 429);
    const debit = await env.DB.prepare('UPDATE users SET balance=balance-? WHERE id=? AND balance>=?').bind(amount, me.id, amount).run();
    if (!debit.meta.changes) return fail('Insufficient ALT balance');
    try {
      await env.DB.batch([
        env.DB.prepare('UPDATE users SET balance=balance+? WHERE id=?').bind(amount, t.id),
        env.DB.prepare('INSERT INTO transfers(from_id,to_id,amount,note,created_at) VALUES(?,?,?,?,?)').bind(me.id, t.id, amount, note, now()),
      ]);
    } catch (e) {
      await env.DB.prepare('UPDATE users SET balance=balance+? WHERE id=?').bind(amount, me.id).run();
      return fail('Transfer failed. Nothing was deducted.', 500);
    }
    await notify(env, t.id, `You received ${amount} ALT from ${me.name}.${note ? ' Note: ' + note : ''}`);
    await notify(env, me.id, `You sent ${amount} ALT to ${t.name}.`);
    return json({ ok: true, to: t.name });
  }
  if (path === '/wallet/history' && m === 'GET') {
    const { results } = await env.DB.prepare(`SELECT x.id,x.amount,x.note,x.created_at,x.from_id,x.to_id,uf.name from_name,ut.name to_name
      FROM transfers x JOIN users uf ON uf.id=x.from_id JOIN users ut ON ut.id=x.to_id
      WHERE x.from_id=? OR x.to_id=? ORDER BY x.id DESC LIMIT 30`).bind(me.id, me.id).all();
    return json({ transfers: results.map((x) => ({ id: x.id, amount: x.amount, note: x.note, created_at: x.created_at, dir: x.from_id === me.id ? 'out' : 'in', other: x.from_id === me.id ? x.to_name : x.from_name })) });
  }

  /* --- payment methods --- */
  if (path === '/pay/methods' && m === 'GET') {
    const S = await getSettings(env, true);
    const ready = gwReady(S, env);
    const methods = [];
    if (pmOn(S, 'pm_crypto', true) && S.deposit_address) methods.push({ id: 'crypto', label: 'Crypto', sub: `${S.deposit_coin || 'USDT'} on ${S.deposit_network || 'BEP20 (BSC)'}` });
    if (ready && pmOn(S, 'pm_card_debit')) methods.push({ id: 'card_debit', label: 'Debit card', sub: 'Pay in INR, ALT is added instantly' });
    if (ready && pmOn(S, 'pm_card_credit')) methods.push({ id: 'card_credit', label: 'Credit card', sub: 'Pay in INR, ALT is added instantly' });
    if (ready && pmOn(S, 'pm_netbanking')) methods.push({ id: 'netbanking', label: 'Net banking', sub: 'Pay in INR from your bank, ALT is added instantly' });
    if (ready && pmOn(S, 'pm_upi')) methods.push({ id: 'upi', label: 'UPI', sub: 'Pay with any UPI app, ALT is added instantly' });
    const upiOn = pmOn(S, 'pm_upi_manual') && !!S.upi_id;
    if (upiOn) methods.push({ id: 'upi_manual', label: 'UPI QR or ID', sub: 'Pay to our UPI ID and upload the screenshot' });
    const cdmOn = pmOn(S, 'pm_cdm') && !!S.cdm_acc_no;
    if (cdmOn) methods.push({ id: 'cdm', label: 'Cash deposit machine', sub: 'Deposit cash into our bank account and upload the slip' });
    return json({
      methods, price: Number(S.price), inr_rate: Number(S.inr_rate) || 90, min_inr: Number(S.min_inr) || 100, key: S.razorpay_key_id || '',
      upi: upiOn ? { id: S.upi_id, name: S.upi_name || '', qr: S.upi_qr || '', note: S.upi_note || '' } : null,
      cdm: cdmOn ? { bank: S.cdm_bank || '', name: S.cdm_acc_name || '', number: S.cdm_acc_no || '', ifsc: S.cdm_ifsc || '', note: S.cdm_note || '' } : null,
    });
  }
  if (path === '/pay/gateway/order' && m === 'POST') {
    const b = await body();
    const S = await getSettings(env);
    const kind = String(b.method || '');
    if (!['card_debit', 'card_credit', 'netbanking', 'upi'].includes(kind) || !gwReady(S, env) || !pmOn(S, 'pm_' + kind)) return fail('This payment method is not available right now');
    const inr = Math.round(Number(b.inr) * 100) / 100;
    const minInr = Number(S.min_inr) || 100, rate = Number(S.inr_rate) || 0, price = Number(S.price);
    if (!(rate > 0) || !(price > 0)) return fail('Prices are not set yet. Please try later.');
    if (!(inr >= minInr) || inr > 500000) return fail(`Enter an amount between ₹${minInr} and ₹500000`);
    const recent = await env.DB.prepare("SELECT COUNT(*) c FROM deposits WHERE user_id=? AND method='gateway' AND created_at>?").bind(me.id, now() - 3600).first();
    if (recent.c >= 10) return fail('Too many payment attempts. Try again in a while.', 429);
    const usdt = r6(inr / rate), alt = r6(usdt / price);
    const ins = await env.DB.prepare("INSERT INTO deposits(user_id,usdt,price,alt,status,method,inr,created_at) VALUES(?,?,?,?,'awaiting','gateway',?,?)").bind(me.id, usdt, price, alt, inr, now()).run();
    const id = ins.meta.last_row_id;
    let order;
    try { order = await rzp(env, S, 'POST', '/orders', { amount: Math.round(inr * 100), currency: 'INR', receipt: 'dep' + id, notes: { deposit: String(id), user: String(me.id) } }); }
    catch (e) { await env.DB.prepare('DELETE FROM deposits WHERE id=?').bind(id).run(); return fail(e.message, 502); }
    await env.DB.prepare('UPDATE deposits SET gw_order=? WHERE id=?').bind(order.id, id).run();
    return json({ ok: true, id, order_id: order.id, amount: order.amount, key: S.razorpay_key_id, alt });
  }
  if (path === '/pay/gateway/verify' && m === 'POST') {
    const b = await body();
    const dep = await env.DB.prepare("SELECT * FROM deposits WHERE id=? AND user_id=? AND method='gateway'").bind(Number(b.id), me.id).first();
    if (!dep) return fail('Payment not found', 404);
    let status;
    try { status = await settleGateway(env, dep); } catch (e) { return fail(e.message, 502); }
    return json({ status, alt: dep.alt });
  }
  if (path === '/pay/upi' && m === 'POST') {
    const b = await body();
    const S = await getSettings(env);
    if (!pmOn(S, 'pm_upi_manual') || !S.upi_id) return fail('UPI is not available right now');
    const inr = Math.round(Number(b.inr) * 100) / 100;
    const minInr = Number(S.min_inr) || 100, rate = Number(S.inr_rate) || 0, price = Number(S.price);
    if (!(rate > 0) || !(price > 0)) return fail('Prices are not set yet. Please try later.');
    if (!(inr >= minInr) || inr > 10000000) return fail(`The minimum deposit is ₹${minInr}`);
    const ref = String(b.ref || '').trim().slice(0, 60);
    const proof = cleanImage(b.proof, 900000);
    if (!proof) return fail('Upload a screenshot of your UPI payment');
    const pend = await env.DB.prepare("SELECT COUNT(*) c FROM deposits WHERE user_id=? AND status='pending'").bind(me.id).first();
    if (pend.c >= 3) return fail('You already have pending deposits. Please wait for verification.');
    if (ref) {
      const dup = await env.DB.prepare("SELECT id FROM deposits WHERE txhash=? AND status!='rejected'").bind(ref).first();
      if (dup) return fail('This UPI reference was already submitted');
    }
    const usdt = r6(inr / rate), alt = r6(usdt / price);
    const ins = await env.DB.prepare("INSERT INTO deposits(user_id,usdt,price,alt,txhash,proof,method,inr,created_at) VALUES(?,?,?,?,?,?,'upi',?,?)").bind(me.id, usdt, price, alt, ref || null, proof, inr, now()).run();
    const id = ins.meta.last_row_id;
    const cap = `<b>UPI payment #${id}</b>\nUser: ${who(me)}\nAmount: <b>₹${inr}</b> (about ${usdt} USDT)\nCredit: <b>${alt} ALT</b>\nUPI ref (UTR): <code>${esc(ref) || 'none'}</code>\nCheck your bank or UPI app before approving.`;
    await sendProof(env, cap, { inline_keyboard: [[{ text: '✅ Approve', callback_data: `dep:ok:${id}` }, { text: '❌ Reject', callback_data: `dep:no:${id}` }]] }, proof);
    return json({ ok: true, id, alt });
  }
  if (path === '/pay/cdm' && m === 'POST') {
    const b = await body();
    const S = await getSettings(env);
    if (!pmOn(S, 'pm_cdm') || !S.cdm_acc_no) return fail('Cash deposit is not available right now');
    const inr = Math.round(Number(b.inr) * 100) / 100;
    const minInr = Number(S.min_inr) || 100, rate = Number(S.inr_rate) || 0, price = Number(S.price);
    if (!(rate > 0) || !(price > 0)) return fail('Prices are not set yet. Please try later.');
    if (!(inr >= minInr) || inr > 10000000) return fail(`The minimum deposit is ₹${minInr}`);
    const ref = String(b.ref || '').trim().slice(0, 60);
    const proof = cleanImage(b.proof, 900000);
    if (!proof) return fail('Upload a clear photo of the deposit slip');
    const pend = await env.DB.prepare("SELECT COUNT(*) c FROM deposits WHERE user_id=? AND status='pending'").bind(me.id).first();
    if (pend.c >= 3) return fail('You already have pending deposits. Please wait for verification.');
    if (ref) {
      const dup = await env.DB.prepare("SELECT id FROM deposits WHERE txhash=? AND status!='rejected'").bind(ref).first();
      if (dup) return fail('This slip number was already submitted');
    }
    const usdt = r6(inr / rate), alt = r6(usdt / price);
    const ins = await env.DB.prepare("INSERT INTO deposits(user_id,usdt,price,alt,txhash,proof,method,inr,created_at) VALUES(?,?,?,?,?,?,'cdm',?,?)").bind(me.id, usdt, price, alt, ref || null, proof, inr, now()).run();
    const id = ins.meta.last_row_id;
    const cap = `<b>Cash deposit #${id}</b>\nUser: ${who(me)}\nAmount: <b>₹${inr}</b> (about ${usdt} USDT)\nCredit: <b>${alt} ALT</b>\nSlip no.: <code>${esc(ref) || 'none'}</code>\nCheck your bank account before approving.`;
    await sendProof(env, cap, { inline_keyboard: [[{ text: '✅ Approve', callback_data: `dep:ok:${id}` }, { text: '❌ Reject', callback_data: `dep:no:${id}` }]] }, proof);
    return json({ ok: true, id, alt });
  }

  /* --- loans --- */
  if (path === '/loan/info' && m === 'GET') {
    const S = await getSettings(env);
    const ratio = sNum(S, 'loan_ratio', 50), max = sNum(S, 'loan_max', 1000);
    const { results } = await env.DB.prepare('SELECT * FROM loans WHERE user_id=? ORDER BY id DESC LIMIT 10').bind(me.id).all();
    return json({
      enabled: pmOn(S, 'loan_on'), plans: loanPlans(S), type: S.loan_type === 'flat' ? 'flat' : 'reducing', period_days: sNum(S, 'loan_period_days', 30),
      ratio, collateral_pct: sNum(S, 'loan_collateral', 100), min: sNum(S, 'loan_min', 1), max, late_fee: sNum(S, 'loan_late_fee', 2), grace: sNum(S, 'loan_grace', 7),
      approval: S.loan_approval === 'manual' ? 'manual' : 'auto', eligible: Math.max(0, Math.min(max, r6((me.balance * ratio) / 100))), loans: results.map(loanView),
    });
  }
  if (path === '/loan/apply' && m === 'POST') {
    const b = await body();
    const S = await getSettings(env);
    if (!pmOn(S, 'loan_on')) return fail('Loans are not available right now');
    const plan = loanPlans(S).find((p) => p.periods === Number(b.periods));
    if (!plan) return fail('Choose a repayment plan');
    const amount = r6(Number(b.amount));
    const ratio = sNum(S, 'loan_ratio', 50), min = sNum(S, 'loan_min', 1), max = sNum(S, 'loan_max', 1000);
    const eligible = Math.min(max, r6((me.balance * ratio) / 100));
    if (!(amount >= min)) return fail(`The minimum loan is ${min} ALT`);
    if (amount > eligible) return fail(`You can borrow up to ${eligible} ALT with your wallet balance`);
    const open = await env.DB.prepare("SELECT COUNT(*) c FROM loans WHERE user_id=? AND status IN ('pending','active')").bind(me.id).first();
    if (open.c > 0) return fail('You already have a loan. Repay it before taking a new one.');
    const type = S.loan_type === 'flat' ? 'flat' : 'reducing', days = sNum(S, 'loan_period_days', 30);
    const c = loanCalc(amount, plan.rate, plan.periods, days, type);
    const collateral = r6((amount * sNum(S, 'loan_collateral', 100)) / 100);
    if (me.balance < collateral) return fail('Not enough ALT in your wallet to cover the loan security');
    const ins = await env.DB.prepare("INSERT INTO loans(user_id,principal,collateral,rate,periods,period_days,type,emi,total,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,'pending',?)")
      .bind(me.id, amount, collateral, plan.rate, plan.periods, days, type, c.emi, c.total, now()).run();
    const id = ins.meta.last_row_id;
    if (S.loan_approval === 'manual') {
      try { await say(env, env.ADMIN_CHAT_ID, `<b>Loan request #${id}</b>\nUser: ${who(me)}\nAmount: <b>${amount} ALT</b> for ${plan.periods} EMIs at ${plan.rate}% a year\nEMI: ${c.emi} ALT, total ${c.total} ALT\nSecurity held: ${collateral} ALT`, { reply_markup: { inline_keyboard: [[{ text: '✅ Approve', callback_data: `loan:ok:${id}` }, { text: '❌ Reject', callback_data: `loan:no:${id}` }]] } }); } catch { /* ignore */ }
      return json({ ok: true, status: 'pending', id, emi: c.emi });
    }
    const r = await startLoan(env, id);
    if (r !== 'ok') return fail('The loan could not start. Check your wallet balance and try again.');
    return json({ ok: true, status: 'active', id, emi: c.emi });
  }
  if (path === '/loan/pay' && m === 'POST') {
    const b = await body();
    const l = await env.DB.prepare('SELECT * FROM loans WHERE id=? AND user_id=?').bind(Number(b.id), me.id).first();
    if (!l || l.status !== 'active') return fail('Loan not found', 404);
    const r = await loanPay(env, l, b.mode === 'full' ? 'full' : 'emi');
    if (r === 'insufficient') return fail('You do not have enough ALT in your wallet for this payment');
    if (r !== 'ok') return fail('This loan changed. Please refresh and try again.');
    return json({ ok: true });
  }

  /* --- deposits --- */
  if (path === '/deposit/info' && m === 'GET') {
    const S = await getSettings(env, true);
    return json({ address: S.deposit_address || '', coin: S.deposit_coin || 'USDT', network: S.deposit_network || 'BEP20 (BSC)', qr: S.deposit_qr || '', min: Number(S.min_deposit), price: Number(S.price) });
  }
  if (path === '/deposits' && m === 'GET') {
    // pay-by-card deposits that were paid but never confirmed in the app get settled here
    const open = (await env.DB.prepare("SELECT * FROM deposits WHERE user_id=? AND status='awaiting' AND gw_order IS NOT NULL AND created_at>? ORDER BY id DESC LIMIT 3").bind(me.id, now() - 86400).all()).results;
    for (const d of open) { try { await settleGateway(env, d); } catch { /* try again next time */ } }
    const { results } = await env.DB.prepare("SELECT id,usdt,alt,price,status,created_at,method,inr FROM deposits WHERE user_id=? AND status!='awaiting' ORDER BY id DESC LIMIT 30").bind(me.id).all();
    return json({ deposits: results });
  }
  if (path === '/deposit' && m === 'POST') {
    const b = await body();
    const S = await getSettings(env);
    const coin = S.deposit_coin || 'USDT';
    if (!S.deposit_address) return fail('Deposits are not open yet');
    if (!pmOn(S, 'pm_crypto', true)) return fail('Crypto deposits are switched off right now');
    const amount = r6(Number(b.amount));
    const txhash = String(b.txhash || '').trim().slice(0, 120);
    const proof = cleanImage(b.proof, 900000);
    if (!(amount >= Number(S.min_deposit))) return fail(`Minimum deposit is ${S.min_deposit} ${coin}`);
    if (!proof) return fail('Upload a clear screenshot of your payment');
    const pend = await env.DB.prepare("SELECT COUNT(*) c FROM deposits WHERE user_id=? AND status='pending'").bind(me.id).first();
    if (pend.c >= 3) return fail('You already have pending deposits. Please wait for verification.');
    if (txhash) {
      const dup = await env.DB.prepare("SELECT id FROM deposits WHERE txhash=? AND status!='rejected'").bind(txhash).first();
      if (dup) return fail('This transaction hash was already submitted');
    }
    const price = Number(S.price);
    const alt = r6(amount / price);
    const ins = await env.DB.prepare('INSERT INTO deposits(user_id,usdt,price,alt,txhash,proof,created_at) VALUES(?,?,?,?,?,?,?)').bind(me.id, amount, price, alt, txhash || null, proof, now()).run();
    const id = ins.meta.last_row_id;
    const cap = `<b>Deposit #${id}</b>\nUser: ${who(me)}\nAmount: <b>${amount} ${esc(coin)}</b> (${esc(S.deposit_network || '')})\nPrice: ${price}\nCredit: <b>${alt} ALT</b>\nTx hash: <code>${esc(txhash) || 'none'}</code>`;
    await sendProof(env, cap, { inline_keyboard: [[{ text: '✅ Approve', callback_data: `dep:ok:${id}` }, { text: '❌ Reject', callback_data: `dep:no:${id}` }]] }, proof);
    return json({ ok: true, id, alt });
  }

  /* --- P2P ads --- */
  if (path === '/ads' && m === 'GET') {
    const { results } = await env.DB.prepare(`SELECT a.id,a.user_id,a.remaining,a.price,a.currency,a.methods,a.min_amount,a.max_amount,a.terms,u.name,
        (SELECT COUNT(*) FROM orders o WHERE o.seller_id=a.user_id AND o.status='released') done
      FROM ads a JOIN users u ON u.id=a.user_id WHERE a.status='open' AND a.remaining>0 AND u.banned=0 ORDER BY a.price ASC, a.id DESC LIMIT 100`).all();
    return json({ ads: results.map((a) => ({ ...a, mine: a.user_id === me.id })) });
  }
  if (path === '/ads/mine' && m === 'GET') {
    const { results } = await env.DB.prepare("SELECT id,total,remaining,price,currency,methods,pay_details,(pay_qr!='') has_qr,min_amount,max_amount,terms,status FROM ads WHERE user_id=? ORDER BY id DESC LIMIT 30").bind(me.id).all();
    return json({ ads: results });
  }
  if (path === '/ads' && m === 'POST') {
    const b = await body();
    const total = r6(Number(b.amount)), price = Number(b.price);
    const min = r6(Number(b.min) || 1), max = r6(Number(b.max) || total);
    const currency = String(b.currency || '').toUpperCase().slice(0, 6);
    const methods = String(b.methods || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 8).join(', ');
    const terms = String(b.terms || '').slice(0, 400);
    const pay_details = String(b.pay_details || '').trim().slice(0, 400);
    const pay_qr = cleanImage(b.pay_qr);
    if (pay_qr === null) return fail('QR image is invalid or too large');
    if (!(total > 0) || !(price > 0)) return fail('Enter a valid amount and price');
    if (!currency) return fail('Choose a currency');
    if (!methods) return fail('Add at least one payment method');
    if (!pay_details && !pay_qr) return fail('Add your payment details or upload a payment QR');
    if (min > max || max > total) return fail('Min and max limits must fit within the ad amount');
    const lock = await env.DB.prepare('UPDATE users SET balance=balance-? WHERE id=? AND balance>=?').bind(total, me.id, total).run();
    if (!lock.meta.changes) return fail('Insufficient ALT balance');
    await env.DB.prepare('INSERT INTO ads(user_id,total,remaining,price,currency,methods,pay_details,pay_qr,min_amount,max_amount,terms,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(me.id, total, total, price, currency, methods, pay_details, pay_qr, min, max, terms, now()).run();
    return json({ ok: true });
  }
  if ((mt = path.match(/^\/ads\/(\d+)\/cancel$/)) && m === 'POST') {
    const ad = await env.DB.prepare("SELECT * FROM ads WHERE id=? AND user_id=? AND status='open'").bind(mt[1], me.id).first();
    if (!ad) return fail('Ad not found');
    const u = await env.DB.prepare("UPDATE ads SET status='cancelled', remaining=0 WHERE id=? AND status='open'").bind(ad.id).run();
    if (u.meta.changes) await env.DB.prepare('UPDATE users SET balance=balance+? WHERE id=?').bind(ad.remaining, me.id).run();
    return json({ ok: true });
  }

  /* --- P2P orders --- */
  if (path === '/orders' && m === 'POST') {
    const b = await body();
    const amount = r6(Number(b.amount));
    const ad = await env.DB.prepare("SELECT * FROM ads WHERE id=? AND status='open'").bind(Number(b.ad_id)).first();
    if (!ad) return fail('This ad is no longer available');
    if (ad.user_id === me.id) return fail("You can't buy from your own ad");
    if (!(amount >= ad.min_amount && amount <= ad.max_amount)) return fail(`Amount must be between ${ad.min_amount} and ${ad.max_amount} ALT`);
    const open = await env.DB.prepare("SELECT COUNT(*) c FROM orders WHERE buyer_id=? AND status='pending'").bind(me.id).first();
    if (open.c >= 3) return fail('Finish or cancel your open orders first');
    const take = await env.DB.prepare("UPDATE ads SET remaining=remaining-? WHERE id=? AND status='open' AND remaining>=?").bind(amount, ad.id, amount).run();
    if (!take.meta.changes) return fail('Not enough ALT left on this ad');
    const fiat = Math.round(amount * ad.price * 100) / 100;
    const ins = await env.DB.prepare('INSERT INTO orders(ad_id,buyer_id,seller_id,amount,fiat_total,currency,methods,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').bind(ad.id, me.id, ad.user_id, amount, fiat, ad.currency, ad.methods, now(), now()).run();
    const id = ins.meta.last_row_id;
    await sysMsg(env, id,
      `Order #${id} is open. Pay ${fiat} ${ad.currency} to the seller using: ${ad.methods}.` +
      (ad.pay_details ? `\nPayment details: ${ad.pay_details}` : '') +
      '\nSend your payment screenshot here, then tap "I have paid". The seller releases the ALT after confirming the money arrived.', ad.pay_qr || '');
    await notify(env, ad.user_id, `New order #${id}: ${amount} ALT for ${fiat} ${ad.currency}. Open Orders to chat with the buyer.`);
    return json({ ok: true, id });
  }
  if (path === '/orders' && m === 'GET') {
    const { results } = await env.DB.prepare(`SELECT o.*, ub.name b_name, us.name s_name, a.pay_details, (a.pay_qr!='') has_qr,
        (SELECT COUNT(*) FROM messages m WHERE m.order_id=o.id AND m.sender_id!=? AND m.id > COALESCE((SELECT last_id FROM chat_reads r WHERE r.order_id=o.id AND r.user_id=?),0)) unread
      FROM orders o JOIN users ub ON ub.id=o.buyer_id JOIN users us ON us.id=o.seller_id JOIN ads a ON a.id=o.ad_id
      WHERE o.buyer_id=? OR o.seller_id=? ORDER BY o.id DESC LIMIT 40`).bind(me.id, me.id, me.id, me.id).all();
    return json({ orders: results.map((o) => ({ ...o, role: o.buyer_id === me.id ? 'buyer' : 'seller', expires_at: o.created_at + ORDER_TTL, pay_details: o.buyer_id === me.id ? o.pay_details : '' })) });
  }
  if ((mt = path.match(/^\/orders\/(\d+)\/messages$/))) {
    const o = await getOrderFor(env, mt[1], me.id);
    if (!o) return fail('Order not found', 404);
    if (m === 'GET') {
      const after = Number(url.searchParams.get('after')) || 0;
      const { results } = await env.DB.prepare('SELECT m.id,m.sender_id,m.text,m.image,m.created_at,u.name FROM messages m LEFT JOIN users u ON u.id=m.sender_id WHERE m.order_id=? AND m.id>? ORDER BY m.id ASC LIMIT 100').bind(o.id, after).all();
      if (results.length) await env.DB.prepare('INSERT INTO chat_reads(order_id,user_id,last_id) VALUES(?,?,?) ON CONFLICT(order_id,user_id) DO UPDATE SET last_id=MAX(last_id, excluded.last_id)').bind(o.id, me.id, results[results.length - 1].id).run();
      return json({ messages: results, status: o.status });
    }
    if (m === 'POST') {
      const b = await body();
      const text = String(b.text || '').trim().slice(0, 1000);
      const image = cleanImage(b.image);
      if (image === null) return fail('Image is invalid or too large');
      if (!text && !image) return fail('Write a message or attach an image');
      if (!['pending', 'paid', 'disputed'].includes(o.status)) return fail('This order is closed, so the chat is read-only');
      const recent = await env.DB.prepare('SELECT COUNT(*) c FROM messages WHERE sender_id=? AND created_at>?').bind(me.id, now() - 60).first();
      if (recent.c >= 20) return fail('You are sending messages too fast. Wait a moment.', 429);
      const ins = await env.DB.prepare('INSERT INTO messages(order_id,sender_id,text,image,created_at) VALUES(?,?,?,?,?)').bind(o.id, me.id, text, image, now()).run();
      return json({ ok: true, id: ins.meta.last_row_id });
    }
  }
  if ((mt = path.match(/^\/orders\/(\d+)\/(paid|release|cancel|dispute)$/)) && m === 'POST') {
    const id = Number(mt[1]), act = mt[2];
    const o = await getOrderFor(env, id, me.id);
    if (!o) return fail('Order not found', 404);
    const isBuyer = o.buyer_id === me.id;
    const other = isBuyer ? o.seller_id : o.buyer_id;
    if (act === 'paid') {
      if (!isBuyer) return fail('Only the buyer can do this');
      const u = await env.DB.prepare("UPDATE orders SET status='paid', updated_at=? WHERE id=? AND status='pending'").bind(now(), id).run();
      if (!u.meta.changes) return fail('This order cannot be marked as paid');
      await sysMsg(env, id, `${me.name} marked the order as paid (${o.fiat_total} ${o.currency}). Seller: check your account, then release the ALT.`);
      await notify(env, o.seller_id, `Buyer marked order #${id} as paid (${o.fiat_total} ${o.currency}). Check your account, then release the ALT.`);
    } else if (act === 'release') {
      if (isBuyer) return fail('Only the seller can release the ALT');
      const u = await env.DB.prepare("UPDATE orders SET status='released', updated_at=? WHERE id=? AND status='paid'").bind(now(), id).run();
      if (!u.meta.changes) return fail('This order cannot be released');
      await sysMsg(env, id, 'The seller released the ALT. Order complete.');
      await releaseToBuyer(env, o);
    } else if (act === 'cancel') {
      if (!isBuyer) return fail('Only the buyer can cancel');
      if (!(await cancelOrder(env, id))) return fail('This order cannot be cancelled (already paid?)');
      await sysMsg(env, id, 'The buyer cancelled the order.');
      await notify(env, o.seller_id, `Order #${id} was cancelled by the buyer.`);
    } else if (act === 'dispute') {
      const reason = String((await body()).reason || '').trim().slice(0, 500);
      if (reason.length < 5) return fail('Describe the problem in at least 5 characters');
      const u = await env.DB.prepare("UPDATE orders SET status='disputed', updated_at=? WHERE id=? AND status='paid'").bind(now(), id).run();
      if (!u.meta.changes) return fail('Only paid orders can be disputed');
      const t = await env.DB.prepare("INSERT INTO tickets(user_id,order_id,kind,subject,status,created_at,updated_at) VALUES(?,?,'dispute',?,'open',?,?)").bind(me.id, id, `Dispute on order #${id}`, now(), now()).run();
      await env.DB.prepare('INSERT INTO ticket_messages(ticket_id,sender,sender_id,text,created_at) VALUES(?,?,?,?,?)').bind(t.meta.last_row_id, 'user', me.id, reason, now()).run();
      await sysMsg(env, id, `${me.name} opened a dispute: ${reason}\nAn admin will review this chat and decide. Keep all proof in this chat.`);
      await notify(env, other, `A dispute was opened on order #${id}. An admin is reviewing it. Add your side in the order chat or the ticket.`);
      await alertAdmin(env, `<b>Dispute on order #${id}</b>\n${o.amount} ALT for ${o.fiat_total} ${esc(o.currency)}\nOpened by: ${who(me)}\nReason: ${esc(reason)}\n\nOpen the Admin tab in the app to read the chat.`,
        { reply_markup: { inline_keyboard: [[{ text: '✅ Release to buyer', callback_data: `res:rel:${id}` }, { text: '↩️ Refund seller', callback_data: `res:ref:${id}` }]] } });
    }
    return json({ ok: true });
  }

  /* --- support tickets --- */
  const canSee = (id) => env.DB.prepare(`SELECT t.* FROM tickets t LEFT JOIN orders o ON o.id=t.order_id
    WHERE t.id=? AND (t.user_id=? OR (t.kind='dispute' AND (o.buyer_id=? OR o.seller_id=?)))`).bind(id, me.id, me.id, me.id).first();
  if (path === '/tickets' && m === 'GET') {
    const { results } = await env.DB.prepare(`SELECT t.id,t.kind,t.subject,t.status,t.order_id,t.updated_at FROM tickets t LEFT JOIN orders o ON o.id=t.order_id
      WHERE t.user_id=? OR (t.kind='dispute' AND (o.buyer_id=? OR o.seller_id=?)) ORDER BY t.updated_at DESC LIMIT 50`).bind(me.id, me.id, me.id).all();
    return json({ tickets: results });
  }
  if (path === '/tickets' && m === 'POST') {
    const b = await body();
    const subject = String(b.subject || '').trim().slice(0, 80);
    const text = String(b.text || '').trim().slice(0, 1500);
    const image = cleanImage(b.image);
    if (image === null) return fail('Image is invalid or too large');
    if (subject.length < 3 || !text) return fail('Add a subject and describe the problem');
    let orderId = null;
    if (b.order_id) {
      const o = await getOrderFor(env, Number(b.order_id), me.id);
      if (!o) return fail('Order not found');
      orderId = o.id;
    }
    const t = await env.DB.prepare("INSERT INTO tickets(user_id,order_id,kind,subject,status,created_at,updated_at) VALUES(?,?,'support',?,'open',?,?)").bind(me.id, orderId, subject, now(), now()).run();
    await env.DB.prepare('INSERT INTO ticket_messages(ticket_id,sender,sender_id,text,image,created_at) VALUES(?,?,?,?,?,?)').bind(t.meta.last_row_id, 'user', me.id, text, image, now()).run();
    await alertAdmin(env, `<b>New support ticket #${t.meta.last_row_id}</b>${orderId ? ` (order #${orderId})` : ''}\nFrom: ${who(me)}\n${esc(subject)}\n\n${esc(text.slice(0, 300))}`);
    return json({ ok: true, id: t.meta.last_row_id });
  }
  if ((mt = path.match(/^\/tickets\/(\d+)$/)) && m === 'GET') {
    const t = await canSee(Number(mt[1]));
    if (!t) return fail('Ticket not found', 404);
    const { results } = await env.DB.prepare('SELECT tm.id,tm.sender,tm.sender_id,tm.text,tm.image,tm.created_at,u.name FROM ticket_messages tm LEFT JOIN users u ON u.id=tm.sender_id WHERE tm.ticket_id=? ORDER BY tm.id ASC').bind(t.id).all();
    return json({ ticket: t, messages: results });
  }
  if ((mt = path.match(/^\/tickets\/(\d+)\/messages$/)) && m === 'POST') {
    const t = await canSee(Number(mt[1]));
    if (!t) return fail('Ticket not found', 404);
    if (t.status !== 'open') return fail('This ticket is closed. Open a new one if you still need help.');
    const b = await body();
    const text = String(b.text || '').trim().slice(0, 1500);
    const image = cleanImage(b.image);
    if (image === null) return fail('Image is invalid or too large');
    if (!text && !image) return fail('Write a message or attach an image');
    await env.DB.prepare('INSERT INTO ticket_messages(ticket_id,sender,sender_id,text,image,created_at) VALUES(?,?,?,?,?,?)').bind(t.id, 'user', me.id, text, image, now()).run();
    await env.DB.prepare('UPDATE tickets SET updated_at=? WHERE id=?').bind(now(), t.id).run();
    await alertAdmin(env, `<b>Reply on ticket #${t.id}</b> from ${who(me)}\n${esc(text.slice(0, 300))}`);
    return json({ ok: true });
  }

  return fail('Not found', 404);
}

/* ---------- admin API ---------- */
async function adminApi(req, env, url, path, m, me) {
  const body = () => req.json().catch(() => ({}));
  const one = (sql, ...b) => env.DB.prepare(sql).bind(...b).first();
  let mt;

  if (path === '/stats' && m === 'GET') {
    const t = now();
    const [users, n24, banned, online, bal, pdep, ads, ord, tick, dsum] = await Promise.all([
      one('SELECT COUNT(*) c FROM users'),
      one('SELECT COUNT(*) c FROM users WHERE created_at>?', t - 86400),
      one('SELECT COUNT(*) c FROM users WHERE banned=1'),
      one('SELECT COUNT(*) c FROM users WHERE last_seen>?', t - 300),
      one('SELECT COALESCE(SUM(balance),0) s FROM users'),
      one("SELECT COUNT(*) c FROM deposits WHERE status='pending'"),
      one("SELECT COUNT(*) c FROM ads WHERE status='open' AND remaining>0"),
      one("SELECT COUNT(*) c FROM orders WHERE status IN ('pending','paid','disputed')"),
      one("SELECT COUNT(*) c FROM tickets WHERE status='open'"),
      one("SELECT COALESCE(SUM(usdt),0) s FROM deposits WHERE status='approved'"),
    ]);
    return json({ users: users.c, new24h: n24.c, banned: banned.c, online: online.c, alt_in_wallets: r6(bal.s), pending_deposits: pdep.c, open_ads: ads.c, active_orders: ord.c, open_tickets: tick.c, deposited: r6(dsum.s) });
  }

  if (path === '/users' && m === 'GET') {
    const q = '%' + (url.searchParams.get('q') || '').trim() + '%';
    const { results } = await env.DB.prepare('SELECT id,email,name,balance,banned,is_admin,created_at,last_seen FROM users WHERE email LIKE ? OR name LIKE ? ORDER BY id DESC LIMIT 100').bind(q, q).all();
    return json({ users: results.map((u) => ({ ...u, is_admin: u.is_admin === 1 || adminEmails(env).includes(u.email) })) });
  }
  if ((mt = path.match(/^\/users\/(\d+)\/(ban|balance|password)$/)) && m === 'POST') {
    const t = await one('SELECT * FROM users WHERE id=?', Number(mt[1]));
    if (!t) return fail('User not found', 404);
    const b = await body();
    if (mt[2] === 'ban') {
      if (isAdminUser(env, t)) return fail("Admins can't be banned");
      const ban = b.banned ? 1 : 0;
      await env.DB.prepare('UPDATE users SET banned=? WHERE id=?').bind(ban, t.id).run();
      if (ban) await env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(t.id).run();
      return json({ ok: true });
    }
    if (mt[2] === 'balance') {
      const n = r6(Number(b.amount));
      if (!Number.isFinite(n) || n === 0) return fail('Enter an amount (use a minus sign to remove ALT)');
      const r = await env.DB.prepare('UPDATE users SET balance=balance+? WHERE id=? AND balance+?>=0').bind(n, t.id, n).run();
      if (!r.meta.changes) return fail('That would make the balance negative');
      await notify(env, t.id, `An admin ${n > 0 ? 'added' : 'removed'} ${Math.abs(n)} ALT ${n > 0 ? 'to' : 'from'} your wallet.${b.note ? ' Note: ' + String(b.note).slice(0, 120) : ''}`);
      return json({ ok: true });
    }
    const pw = String(b.password || '');
    if (pw.length < 8 || pw.length > 100) return fail('Password must be at least 8 characters');
    const salt = randHex(16);
    await env.DB.prepare('UPDATE users SET pass_hash=?, salt=?, fails=0, locked_until=0 WHERE id=?').bind(await hashPassword(pw, salt), salt, t.id).run();
    await env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(t.id).run();
    return json({ ok: true });
  }

  if (path === '/deposits' && m === 'GET') {
    const st = url.searchParams.get('status') || 'pending';
    const { results } = await env.DB.prepare(`SELECT d.id,d.user_id,d.usdt,d.price,d.alt,d.txhash,d.status,d.created_at,d.method,d.inr,(d.proof IS NOT NULL AND d.proof!='') has_proof,u.email,u.name
      FROM deposits d JOIN users u ON u.id=d.user_id WHERE d.status!='awaiting' AND (?='all' OR d.status=?) ORDER BY d.id DESC LIMIT 100`).bind(st, st).all();
    return json({ deposits: results });
  }
  if ((mt = path.match(/^\/deposits\/(\d+)\/proof$/)) && m === 'GET') {
    const d = await one('SELECT proof FROM deposits WHERE id=?', Number(mt[1]));
    return d ? json({ proof: d.proof || '' }) : fail('Deposit not found', 404);
  }
  if ((mt = path.match(/^\/deposits\/(\d+)\/(approve|reject)$/)) && m === 'POST') {
    const r = await reviewDeposit(env, Number(mt[1]), mt[2] === 'approve');
    return r === 'ok' ? json({ ok: true }) : fail(r === 'missing' ? 'Deposit not found' : 'This deposit was already reviewed');
  }

  if (path === '/tickets' && m === 'GET') {
    const st = url.searchParams.get('status') || 'open';
    const { results } = await env.DB.prepare(`SELECT t.id,t.kind,t.subject,t.status,t.order_id,t.created_at,t.updated_at,u.email,u.name
      FROM tickets t JOIN users u ON u.id=t.user_id WHERE (?='all' OR t.status=?) ORDER BY (t.status='open') DESC, t.updated_at DESC LIMIT 100`).bind(st, st).all();
    return json({ tickets: results });
  }
  if ((mt = path.match(/^\/tickets\/(\d+)$/)) && m === 'GET') {
    const t = await one('SELECT t.*, u.email, u.name FROM tickets t JOIN users u ON u.id=t.user_id WHERE t.id=?', Number(mt[1]));
    if (!t) return fail('Ticket not found', 404);
    const { results } = await env.DB.prepare('SELECT tm.id,tm.sender,tm.sender_id,tm.text,tm.image,tm.created_at,u.name FROM ticket_messages tm LEFT JOIN users u ON u.id=tm.sender_id WHERE tm.ticket_id=? ORDER BY tm.id ASC').bind(t.id).all();
    let order = null, chat = [];
    if (t.order_id) {
      order = await one('SELECT o.*, ub.name b_name, ub.email b_email, us.name s_name, us.email s_email FROM orders o JOIN users ub ON ub.id=o.buyer_id JOIN users us ON us.id=o.seller_id WHERE o.id=?', t.order_id);
      chat = (await env.DB.prepare('SELECT m.id,m.sender_id,m.text,m.image,m.created_at,u.name FROM messages m LEFT JOIN users u ON u.id=m.sender_id WHERE m.order_id=? ORDER BY m.id ASC LIMIT 200').bind(t.order_id).all()).results;
    }
    return json({ ticket: t, messages: results, order, chat });
  }
  if ((mt = path.match(/^\/tickets\/(\d+)\/(reply|close|resolve)$/)) && m === 'POST') {
    const t = await one('SELECT * FROM tickets WHERE id=?', Number(mt[1]));
    if (!t) return fail('Ticket not found', 404);
    const b = await body();
    if (mt[2] === 'reply') {
      const text = String(b.text || '').trim().slice(0, 1500);
      const image = cleanImage(b.image);
      if (image === null) return fail('Image is invalid or too large');
      if (!text && !image) return fail('Write a reply');
      await env.DB.prepare('INSERT INTO ticket_messages(ticket_id,sender,sender_id,text,image,created_at) VALUES(?,?,?,?,?,?)').bind(t.id, 'admin', 0, text, image, now()).run();
      await env.DB.prepare('UPDATE tickets SET updated_at=? WHERE id=?').bind(now(), t.id).run();
      await notify(env, t.user_id, `Support replied on ticket #${t.id}: ${text.slice(0, 120)}`);
      if (t.kind === 'dispute' && t.order_id) {
        const o = await one('SELECT buyer_id,seller_id FROM orders WHERE id=?', t.order_id);
        const other = o && (o.buyer_id === t.user_id ? o.seller_id : o.buyer_id);
        if (other) await notify(env, other, `Support replied on the dispute for order #${t.order_id}: ${text.slice(0, 120)}`);
      }
      return json({ ok: true });
    }
    if (mt[2] === 'close') {
      await env.DB.prepare("UPDATE tickets SET status='closed', updated_at=? WHERE id=?").bind(now(), t.id).run();
      await notify(env, t.user_id, `Ticket #${t.id} was closed by support.`);
      return json({ ok: true });
    }
    if (!t.order_id) return fail('This ticket has no order to resolve');
    const action = b.action === 'release' ? 'release' : b.action === 'refund' ? 'refund' : '';
    if (!action) return fail('Choose release or refund');
    return (await resolveDispute(env, t.order_id, action)) ? json({ ok: true }) : fail('This order is not in dispute');
  }

  if (path === '/pay-settings' && m === 'POST') {
    const b = await body();
    const txt = (v, n) => String(v ?? '').trim().slice(0, n);
    for (const k of ['pm_crypto', 'pm_card_debit', 'pm_card_credit', 'pm_netbanking', 'pm_upi', 'pm_upi_manual', 'pm_cdm']) if (k in b) await setSetting(env, k, b[k] ? '1' : '0');
    const num = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
    if ('inr_rate' in b) { const n = num(b.inr_rate, 1, 100000); if (n === null) return fail('Enter how many rupees equal 1 USDT'); await setSetting(env, 'inr_rate', n); }
    if ('min_inr' in b) { const n = num(b.min_inr, 1, 1000000); if (n === null) return fail('Enter a valid minimum amount in rupees'); await setSetting(env, 'min_inr', n); }
    if ('razorpay_key_id' in b) {
      const v = txt(b.razorpay_key_id, 60);
      if (v && !/^rzp_(test|live)_[A-Za-z0-9]+$/.test(v)) return fail('That is not a Razorpay key ID. It looks like rzp_live_xxxx');
      await setSetting(env, 'razorpay_key_id', v);
    }
    if ('upi_id' in b) {
      const v = txt(b.upi_id, 60).toLowerCase();
      if (v && !/^[a-z0-9._-]{2,}@[a-z][a-z0-9]{1,}$/.test(v)) return fail('That is not a UPI ID. It looks like name@bank');
      await setSetting(env, 'upi_id', v);
    }
    if ('upi_qr' in b) { const q = cleanImage(b.upi_qr); if (q === null) return fail('QR image is invalid or too large'); await setSetting(env, 'upi_qr', q); }
    for (const [k, n] of [['upi_name', 80], ['upi_note', 200], ['cdm_bank', 60], ['cdm_acc_name', 80], ['cdm_acc_no', 30], ['cdm_ifsc', 20], ['cdm_note', 200]]) if (k in b) await setSetting(env, k, txt(b[k], n));
    return json({ ok: true });
  }
  if (path === '/loans' && m === 'GET') {
    const st = url.searchParams.get('status') || 'pending';
    const { results } = await env.DB.prepare(`SELECT l.*,u.email,u.name FROM loans l JOIN users u ON u.id=l.user_id WHERE (?='all' OR l.status=?) ORDER BY l.id DESC LIMIT 100`).bind(st, st).all();
    return json({ loans: results.map(loanView) });
  }
  if ((mt = path.match(/^\/loans\/(\d+)\/(approve|reject)$/)) && m === 'POST') {
    const id = Number(mt[1]);
    if (mt[2] === 'approve') {
      const r = await startLoan(env, id);
      return r === 'ok' ? json({ ok: true }) : fail(r === 'missing' ? 'Loan not found' : r === 'balance' ? 'The borrower no longer has enough ALT for the security' : 'This loan was already reviewed');
    }
    const l = await one('SELECT * FROM loans WHERE id=?', id);
    if (!l) return fail('Loan not found', 404);
    const u = await env.DB.prepare("UPDATE loans SET status='rejected', closed_at=? WHERE id=? AND status='pending'").bind(now(), id).run();
    if (!u.meta.changes) return fail('This loan was already reviewed');
    await notify(env, l.user_id, `Loan request #${id} was not approved.`);
    return json({ ok: true });
  }
  if (path === '/loan-settings' && m === 'POST') {
    const b = await body();
    const num = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
    const checks = [['loan_ratio', 1, 100, 'Loan limit must be between 1 and 100 percent of the wallet balance'], ['loan_collateral', 0, 200, 'Security must be between 0 and 200 percent of the loan'],
      ['loan_min', 0.0001, 1e9, 'Enter a valid minimum loan'], ['loan_max', 0.0001, 1e9, 'Enter a valid maximum loan'], ['loan_period_days', 1, 365, 'Days between EMIs must be 1 to 365'],
      ['loan_late_fee', 0, 100, 'Late fee must be between 0 and 100 percent'], ['loan_grace', 0, 90, 'Grace days must be 0 to 90']];
    for (const [k, lo, hi, msg] of checks) if (k in b) { const n = num(b[k], lo, hi); if (n === null) return fail(msg); await setSetting(env, k, n); }
    if ('loan_on' in b) await setSetting(env, 'loan_on', b.loan_on ? '1' : '0');
    if ('loan_type' in b) await setSetting(env, 'loan_type', b.loan_type === 'flat' ? 'flat' : 'reducing');
    if ('loan_approval' in b) await setSetting(env, 'loan_approval', b.loan_approval === 'manual' ? 'manual' : 'auto');
    if ('loan_plans' in b) {
      const v = String(b.loan_plans).replace(/\s+/g, '');
      if (!/^\d{1,3}:\d{1,3}(\.\d+)?(,\d{1,3}:\d{1,3}(\.\d+)?)*$/.test(v) || !loanPlans({ loan_plans: v }).length) return fail('Write plans like 3:10,6:12,12:14 (EMIs, then yearly interest percent)');
      await setSetting(env, 'loan_plans', v);
    }
    return json({ ok: true });
  }
  if (path === '/settings' && m === 'GET') {
    return json({ settings: { ...(await getSettings(env, true)), razorpay_secret_set: env.RAZORPAY_KEY_SECRET ? '1' : '' } });
  }
  if (path === '/settings' && m === 'POST') {
    const b = await body();
    const num = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
    if ('price' in b) { const n = num(b.price, 0.000001, 1e9); if (n === null) return fail('Enter a valid price'); await setSetting(env, 'price', n); }
    if ('p2p_fee' in b) { const n = num(b.p2p_fee, 0, 20); if (n === null) return fail('Fee must be between 0 and 20'); await setSetting(env, 'p2p_fee', n); }
    if ('min_deposit' in b) { const n = num(b.min_deposit, 0.000001, 1e9); if (n === null) return fail('Enter a valid minimum deposit'); await setSetting(env, 'min_deposit', n); }
    if ('deposit_address' in b) { const v = String(b.deposit_address).trim(); if (v.length > 120) return fail('Address is too long'); await setSetting(env, 'deposit_address', v); }
    if ('deposit_coin' in b) { const v = String(b.deposit_coin).trim().toUpperCase().slice(0, 10); if (!v) return fail('Enter the coin name, for example USDT or USDC'); await setSetting(env, 'deposit_coin', v); }
    if ('deposit_network' in b) { const v = String(b.deposit_network).trim().slice(0, 30); if (!v) return fail('Enter the network name'); await setSetting(env, 'deposit_network', v); }
    if ('deposit_qr' in b) { const q = cleanImage(b.deposit_qr); if (q === null) return fail('QR image is invalid or too large'); await setSetting(env, 'deposit_qr', q); }
    return json({ ok: true });
  }

  return fail('Not found', 404);
}

/* ---------- Telegram admin bot ---------- */
const isAdminChat = (env, id) => String(id) === String(env.ADMIN_CHAT_ID);

async function handleUpdate(up, env) {
  if (up.callback_query) return handleCallback(up.callback_query, env);
  const msg = up.message;
  if (!msg?.text) return;
  const chat = msg.chat.id;
  const [cmdRaw, ...args] = msg.text.trim().split(/\s+/);
  const cmd = cmdRaw.split('@')[0].toLowerCase();
  const base = env.APP_URL || '';
  const openBtn = base ? { reply_markup: { inline_keyboard: [[{ text: 'Open Alt Tokens', url: base }]] } } : {};

  if (cmd === '/start') {
    return say(env, chat, isAdminChat(env, msg.from.id)
      ? '<b>Alt Tokens admin</b>\nDeposits, disputes and tickets arrive here. Send /help for commands.'
      : '<b>Alt Tokens</b>\nOpen the app to buy and trade ALT.', openBtn);
  }
  if (!isAdminChat(env, msg.from.id)) return;

  const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
  if (cmd === '/help') {
    return say(env, chat, '<b>Admin commands</b>\n/price\n/setprice 1.25\n/setaddress &lt;address&gt;\n/setfee 1\n/setmin 10\n/stats\n/users - newest users\n/user &lt;email&gt;\n/credit &lt;user_id&gt; &lt;alt&gt;\n/resetpass &lt;email&gt; &lt;new password&gt;\n/makeadmin &lt;email&gt;\n/ban &lt;user_id&gt; or /unban &lt;user_id&gt;\n/broadcast &lt;text&gt;\n\nThe Admin tab in the app has everything else: QR upload, coin name, users, tickets.');
  }
  const S = await getSettings(env);
  if (cmd === '/price') return say(env, chat, `Current price: <b>${esc(S.price)}</b> ${esc(S.deposit_coin || 'USDT')} per ALT`);
  if (cmd === '/setprice') {
    const n = num(args[0]); if (!n) return say(env, chat, 'Usage: /setprice 1.25');
    await setSetting(env, 'price', n); return say(env, chat, `Price set to ${n}`);
  }
  if (cmd === '/setaddress') {
    if (!args[0] || args[0].length > 120) return say(env, chat, 'Usage: /setaddress &lt;deposit address&gt;');
    await setSetting(env, 'deposit_address', args[0]); return say(env, chat, 'Deposit address updated');
  }
  if (cmd === '/setfee') {
    const n = Number(args[0]); if (!(n >= 0 && n <= 20)) return say(env, chat, 'Usage: /setfee 1 (0-20)');
    await setSetting(env, 'p2p_fee', n); return say(env, chat, `P2P fee set to ${n}%`);
  }
  if (cmd === '/setmin') {
    const n = num(args[0]); if (!n) return say(env, chat, 'Usage: /setmin 10');
    await setSetting(env, 'min_deposit', n); return say(env, chat, `Minimum deposit set to ${n}`);
  }
  if (cmd === '/stats') {
    const c = async (sql, ...b) => (await env.DB.prepare(sql).bind(...b).first()).c;
    return say(env, chat, `<b>Stats</b>\nUsers: ${await c('SELECT COUNT(*) c FROM users')}\nNew in 24h: ${await c('SELECT COUNT(*) c FROM users WHERE created_at>?', now() - 86400)}\nPending deposits: ${await c("SELECT COUNT(*) c FROM deposits WHERE status='pending'")}\nOpen ads: ${await c("SELECT COUNT(*) c FROM ads WHERE status='open' AND remaining>0")}\nActive orders: ${await c("SELECT COUNT(*) c FROM orders WHERE status IN ('pending','paid','disputed')")}\nOpen tickets: ${await c("SELECT COUNT(*) c FROM tickets WHERE status='open'")}`);
  }
  if (cmd === '/users') {
    const { results } = await env.DB.prepare('SELECT id,email,name,balance,banned FROM users ORDER BY id DESC LIMIT 15').all();
    const total = (await env.DB.prepare('SELECT COUNT(*) c FROM users').first()).c;
    return say(env, chat, `<b>${total} users</b> (newest first)\n` + results.map((u) => `#${u.id} ${esc(u.name)} ${esc(u.email)} ${r6(u.balance)} ALT${u.banned ? ' BANNED' : ''}`).join('\n'));
  }
  if (cmd === '/user') {
    const u = await env.DB.prepare('SELECT * FROM users WHERE email=?').bind((args[0] || '').toLowerCase()).first();
    if (!u) return say(env, chat, 'No user with that email');
    return say(env, chat, `#${u.id} ${esc(u.name)}\n${esc(u.email)}\nBalance: ${r6(u.balance)} ALT\nBanned: ${u.banned ? 'yes' : 'no'}\nJoined: ${new Date(u.created_at * 1000).toISOString().slice(0, 10)}`);
  }
  if (cmd === '/credit') {
    const n = Number(args[1]);
    if (!args[0] || !Number.isFinite(n) || n === 0) return say(env, chat, 'Usage: /credit &lt;user_id&gt; &lt;alt&gt;');
    const r = await env.DB.prepare('UPDATE users SET balance=balance+? WHERE id=? AND balance+?>=0').bind(n, args[0], n).run();
    return say(env, chat, r.meta.changes ? `Adjusted ${esc(args[0])} by ${n} ALT` : 'User not found or balance would go negative');
  }
  if (cmd === '/resetpass') {
    const email = (args[0] || '').toLowerCase(), pw = args[1] || '';
    if (!email || pw.length < 8) return say(env, chat, 'Usage: /resetpass email NewPassword (min 8 characters)');
    const u = await env.DB.prepare('SELECT id FROM users WHERE email=?').bind(email).first();
    if (!u) return say(env, chat, 'No user with that email');
    const salt = randHex(16);
    await env.DB.prepare('UPDATE users SET pass_hash=?, salt=?, fails=0, locked_until=0 WHERE id=?').bind(await hashPassword(pw, salt), salt, u.id).run();
    await env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(u.id).run();
    return say(env, chat, `Password reset for ${esc(email)}. Delete your command message and share the new password privately.`);
  }
  if (cmd === '/makeadmin') {
    const r = await env.DB.prepare('UPDATE users SET is_admin=1 WHERE email=?').bind((args[0] || '').toLowerCase()).run();
    return say(env, chat, r.meta.changes ? 'That account is now an admin in the app.' : 'No user with that email. They must register first.');
  }
  if (cmd === '/ban' || cmd === '/unban') {
    const t = await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(args[0]).first();
    if (!t) return say(env, chat, 'User not found');
    if (cmd === '/ban' && isAdminUser(env, t)) return say(env, chat, "Admins can't be banned");
    await env.DB.prepare('UPDATE users SET banned=? WHERE id=?').bind(cmd === '/ban' ? 1 : 0, t.id).run();
    if (cmd === '/ban') await env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(t.id).run();
    return say(env, chat, `${cmd.slice(1)} done for ${esc(t.email)}`);
  }
  if (cmd === '/broadcast') {
    const text = msg.text.replace(/^\/broadcast\S*\s*/, '');
    if (!text) return say(env, chat, 'Usage: /broadcast &lt;text&gt;');
    const { results } = await env.DB.prepare('SELECT id FROM users WHERE banned=0').all();
    for (const x of results) await notify(env, x.id, text.slice(0, 300));
    return say(env, chat, `Sent to ${results.length} users (shown under Updates in the app)`);
  }
}

async function handleCallback(cb, env) {
  const answer = (text) => tg(env, 'answerCallbackQuery', { callback_query_id: cb.id, text });
  if (!isAdminChat(env, cb.from.id)) return answer('Not allowed');
  const [kind, act, idStr] = (cb.data || '').split(':');
  const id = Number(idStr);
  const mark = (label) => tg(env, 'editMessageReplyMarkup', { chat_id: cb.message.chat.id, message_id: cb.message.message_id, reply_markup: { inline_keyboard: [[{ text: label, callback_data: 'noop' }]] } });
  if (kind === 'dep') {
    const r = await reviewDeposit(env, id, act === 'ok');
    if (r === 'missing') return answer('Deposit not found');
    if (r === 'done') return answer('Already reviewed');
    await mark(act === 'ok' ? '✅ Approved' : '❌ Rejected');
    return answer('Done');
  }
  if (kind === 'loan') {
    if (act === 'ok') {
      const r = await startLoan(env, id);
      if (r === 'missing') return answer('Loan not found');
      if (r === 'done') return answer('Already reviewed');
      if (r === 'balance') { await mark('⚠️ Borrower balance too low'); return answer('Balance too low'); }
      await mark('✅ Approved'); return answer('Done');
    }
    const l = await env.DB.prepare('SELECT * FROM loans WHERE id=?').bind(id).first();
    if (!l) return answer('Loan not found');
    const u = await env.DB.prepare("UPDATE loans SET status='rejected', closed_at=? WHERE id=? AND status='pending'").bind(now(), id).run();
    if (!u.meta.changes) return answer('Already reviewed');
    await notify(env, l.user_id, `Loan request #${id} was not approved.`);
    await mark('❌ Rejected'); return answer('Done');
  }
  if (kind === 'res') {
    const ok = await resolveDispute(env, id, act === 'rel' ? 'release' : 'refund');
    if (!ok) return answer('Already resolved');
    await mark(act === 'rel' ? '✅ Released to buyer' : '↩️ Refunded seller');
    return answer('Done');
  }
  return answer('');
}
