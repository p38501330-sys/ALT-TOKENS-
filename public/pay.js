/* Alt Tokens payment methods: card, net banking (Razorpay) and cash deposit machine. Loaded after the main app script. */
(() => {
  if (window.__altPay) return; window.__altPay = true;
  const baseOpen = openDeposit;
  const inr = (n) => '\u20B9' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const loadScript = (src) => new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load the payment window. Check your connection.')); document.head.appendChild(s);
  });
  let PM = null;
  const est = (id) => { const v = Number($('#pAmt').value) || 0; $('#pAlt').textContent = fmt(v / PM.inr_rate / PM.price, 4); };
  window.payEst = est;

  /* ----- buy: choose a method ----- */
  openDeposit = async function () {
    try { PM = await api('/pay/methods'); } catch (e) { return toast(e.message, 'err'); }
    const ms = PM.methods;
    if (!ms.length) return toast('Buying is not open yet. Please check back soon.', 'err');
    if (ms.length === 1 && ms[0].id === 'crypto') return baseOpen();
    sheet(`<h2>Buy ALT</h2><p class="sub" style="margin-top:6px">Choose how you want to pay. 1 ALT = ${fmt(PM.price, 4)} USDT.</p>
      <div class="list" style="margin-top:12px">${ms.map((x) => `<div><button class="rowbtn main" onclick="payPick('${x.id}')"><div class="clip"><b>${esc(x.label)}</b></div><div class="sub">${esc(x.sub)}</div></button><span class="sub">\u203A</span></div>`).join('')}</div>
      <button class="btn block" style="margin-top:14px" onclick="closeSheet()">Close</button>`);
  };
  window.payPick = (id) => { if (id === 'crypto') return baseOpen(); if (id === 'cdm') return cdmSheet(); if (id === 'upi_manual') return upiSheet(); gwSheet(id); };

  const amountBlock = () => `<label for="pAmt">Amount in rupees (minimum ${inr(PM.min_inr)})</label><input id="pAmt" type="number" inputmode="decimal" placeholder="0" oninput="payEst()">
    <div class="sub" style="margin-top:6px">You receive about <b id="pAlt" style="color:var(--gold)">0</b> ALT at ${inr(PM.inr_rate)} per USDT</div>`;

  /* ----- card and net banking ----- */
  const NAMES = { card_debit: 'debit card', card_credit: 'credit card', netbanking: 'net banking', upi: 'UPI' };
  window.gwSheet = (id) => {
    sheet(`<h2>Pay by ${NAMES[id]}</h2><p class="sub" style="margin-top:6px">A secure payment window opens. ALT is added as soon as your bank confirms.</p>
      ${amountBlock()}
      <div class="row" style="margin-top:18px"><button class="btn" onclick="openDeposit()">Back</button><button class="btn gold" id="pBtn" onclick="payGateway('${id}')">Pay now</button></div>`);
  };
  window.payGateway = (id) => act(async () => {
    const amount = Number($('#pAmt').value);
    if (!(amount >= PM.min_inr)) throw new Error('The minimum is ' + inr(PM.min_inr));
    $('#pBtn').disabled = true;
    let o;
    try { o = await post('/pay/gateway/order', { method: id, inr: amount }); } finally { const b = $('#pBtn'); if (b) b.disabled = false; }
    await loadScript('https://checkout.razorpay.com/v1/checkout.js');
    const rz = new window.Razorpay({
      key: o.key, amount: o.amount, currency: 'INR', order_id: o.order_id, name: 'Alt Tokens', description: 'Buy ALT',
      prefill: { email: S.me.user.email }, theme: { color: '#D4AF37' },
      method: { card: id.startsWith('card'), netbanking: id === 'netbanking', upi: id === 'upi', wallet: false, emi: false, paylater: false },
      handler: () => payConfirm(o.id),
      modal: { ondismiss: () => toast('Payment window closed. If you paid, ALT is added shortly.') },
    });
    rz.on('payment.failed', (r) => toast((r.error && r.error.description) || 'Payment failed. Try again.', 'err'));
    rz.open();
  });
  async function payConfirm(id) {
    sheet('<h2>Confirming payment</h2><div class="empty">Please wait a few seconds\u2026</div>');
    for (let i = 0; i < 8; i++) {
      let r; try { r = await post('/pay/gateway/verify', { id }); } catch (e) { r = { status: 'waiting' }; }
      if (r.status === 'approved') { await load(); return sheet(`<div class="empty"><b style="color:var(--ok)">Payment received</b>${fmt(r.alt, 4)} ALT was added to your wallet.</div><button class="btn block" onclick="closeSheet()">Done</button>`); }
      if (r.status === 'rejected') return sheet('<div class="empty"><b style="color:var(--bad)">Payment not accepted</b>This payment method is switched off. Any money taken is refunded by your bank.</div><button class="btn block" onclick="closeSheet()">Close</button>');
      await new Promise((ok) => setTimeout(ok, 2500));
    }
    sheet('<div class="empty"><b>Still confirming</b>Your bank has not confirmed yet. ALT is added automatically when it does. You can close this.</div><button class="btn block" onclick="closeSheet();load()">Close</button>');
  }

  /* ----- UPI: scan and pay, then upload the screenshot ----- */
  window.upiSheet = () => {
    const u = PM.upi; IMG.proof = '';
    sheet(`<h2>Pay with UPI</h2><p class="sub" style="margin-top:6px">Pay the amount to this UPI ID from any UPI app, then upload the screenshot.</p>
      ${u.qr ? `<img class="qr" src="${u.qr}" alt="UPI QR code" onclick="viewImg(this.src)">` : ''}
      <div class="card" style="margin:12px 0 0"><div class="kv"><span>UPI ID</span><b style="display:flex;gap:8px;align-items:center;min-width:0"><span class="clip">${esc(u.id)}</span><button class="btn sm" onclick="navigator.clipboard.writeText(${JSON.stringify(u.id).replace(/"/g, '&quot;')}).then(()=>toast('UPI ID copied'))">Copy</button></b></div>${u.name ? `<div class="kv"><span>Name</span><b>${esc(u.name)}</b></div>` : ''}</div>
      ${u.note ? `<p class="sub" style="margin-top:8px">${esc(u.note)}</p>` : ''}
      ${amountBlock()}
      <label for="pRef">UPI reference number, UTR (recommended)</label><input id="pRef" maxlength="60" inputmode="numeric" placeholder="12 digit number in your UPI app">
      <label>Payment screenshot</label><button class="pick" onclick="attach('proof','pPrev',1400,.8,850000)">${ic(ICONS.clip)} Choose screenshot</button><div id="pPrev"></div>
      <div class="row" style="margin-top:18px"><button class="btn" onclick="openDeposit()">Back</button><button class="btn gold" id="pBtn" onclick="submitUpi()">Send for review</button></div>`);
  };
  window.submitUpi = () => act(async () => {
    const amount = Number($('#pAmt').value);
    if (!(amount >= PM.min_inr)) throw new Error('The minimum is ' + inr(PM.min_inr));
    if (!IMG.proof) throw new Error('Add a screenshot of your UPI payment');
    $('#pBtn').disabled = true;
    try { await post('/pay/upi', { inr: amount, ref: $('#pRef').value, proof: IMG.proof }); } finally { const b = $('#pBtn'); if (b) b.disabled = false; }
    closeSheet(); await load();
  }, 'Sent. We will check your payment and add ALT soon.');

  /* ----- cash deposit machine ----- */
  window.cdmSheet = () => {
    const c = PM.cdm; IMG.proof = '';
    const kv = (k, v, copy) => v ? `<div class="kv"><span>${k}</span><b style="display:flex;gap:8px;align-items:center;min-width:0"><span class="clip">${esc(v)}</span>${copy ? `<button class="btn sm" onclick="navigator.clipboard.writeText(${JSON.stringify(v).replace(/"/g, '&quot;')}).then(()=>toast('Copied'))">Copy</button>` : ''}</b></div>` : '';
    sheet(`<h2>Cash deposit machine</h2><p class="sub" style="margin-top:6px">Deposit cash into this account at a cash deposit machine or a bank branch. Keep the slip, then upload it below.</p>
      <div class="card" style="margin:12px 0 0">${kv('Account name', c.name, true)}${kv('Account number', c.number, true)}${kv('IFSC', c.ifsc, true)}${kv('Bank', c.bank)}</div>
      ${c.note ? `<p class="sub" style="margin-top:8px">${esc(c.note)}</p>` : ''}
      ${amountBlock()}
      <label for="pRef">Slip or reference number (optional)</label><input id="pRef" maxlength="60">
      <label>Photo of the deposit slip</label><button class="pick" onclick="attach('proof','pPrev',1400,.8,850000)">${ic(ICONS.clip)} Choose photo</button><div id="pPrev"></div>
      <div class="row" style="margin-top:18px"><button class="btn" onclick="openDeposit()">Back</button><button class="btn gold" id="pBtn" onclick="submitCdm()">Send for review</button></div>`);
  };
  window.submitCdm = () => act(async () => {
    const amount = Number($('#pAmt').value);
    if (!(amount >= PM.min_inr)) throw new Error('The minimum is ' + inr(PM.min_inr));
    if (!IMG.proof) throw new Error('Add a photo of your deposit slip');
    $('#pBtn').disabled = true;
    try { await post('/pay/cdm', { inr: amount, ref: $('#pRef').value, proof: IMG.proof }); } finally { const b = $('#pBtn'); if (b) b.disabled = false; }
    closeSheet(); await load();
  }, 'Sent. We will check your deposit and add ALT soon.');

  /* ----- admin: review sheet shows rupees for card and cash deposits ----- */
  const baseDepSheet = depositSheet;
  depositSheet = async function (id) {
    await baseDepSheet(id);
    const d = A.data && A.data.deposits.find((x) => x.id === id);
    const k = document.querySelector('#modal .kv');
    if (d && d.inr && k) k.innerHTML = `<span>Amount paid</span><b>${inr(d.inr)} (${d.method === 'cdm' ? 'cash deposit' : d.method === 'upi' ? 'UPI' : 'online payment'})</b>`;
  };

  /* ----- admin: payment methods card in Settings ----- */
  const baseSettings = aSettings;
  aSettings = function () {
    const s = A.data.settings; IMG.upiqr = s.upi_qr || '';
    const on = (k, d) => (s[k] === undefined || s[k] === '' ? d : s[k] === '1');
    const tg = (k, name, sub, d) => `<div class="row between" style="margin-top:14px;align-items:center;gap:12px"><div style="min-width:0"><b>${name}</b><div class="sub">${sub}</div></div><input type="checkbox" id="${k}" aria-label="${name}" ${on(k, d) ? 'checked' : ''} style="width:24px;height:24px;flex:none;padding:0"></div>`;
    const v = (k) => esc(s[k] || '');
    return baseSettings() + `<div class="card"><h3>Payment methods</h3><p class="sub" style="margin:0">Switch each way of buying ALT on or off. Users only see the ones that are on.</p>
      ${tg('pm_crypto', 'Crypto deposit', 'The USDT or USDC address from Deposit method above', true)}
      ${tg('pm_card_debit', 'Debit card', 'Pay online in rupees through Razorpay', false)}
      ${tg('pm_card_credit', 'Credit card', 'Pay online in rupees through Razorpay', false)}
      ${tg('pm_netbanking', 'Net banking', 'Pay online in rupees through Razorpay', false)}
      ${tg('pm_upi', 'UPI through Razorpay', 'Users pay with any UPI app and ALT is added instantly', false)}
      ${tg('pm_upi_manual', 'UPI QR or ID', 'Users pay to your UPI ID below and upload the screenshot', false)}
      ${tg('pm_cdm', 'Cash deposit machine', 'Users deposit cash to the bank account below and upload the slip', false)}
      <div class="row" style="margin-top:6px"><div style="flex:1"><label for="pInr">Rupees for 1 USDT</label><input id="pInr" type="number" step="any" value="${esc(s.inr_rate || '90')}"></div><div style="flex:1"><label for="pMin">Minimum rupees</label><input id="pMin" type="number" step="any" value="${esc(s.min_inr || '100')}"></div></div></div>
    <div class="card"><h3>Razorpay (card and net banking)</h3>
      <p class="sub" style="margin:0">${s.razorpay_secret_set ? '<b style="color:var(--ok)">Secret key connected.</b>' : '<b style="color:var(--bad)">Secret key missing.</b> In Cloudflare open your Worker, then Settings, Variables and Secrets, and add a secret named RAZORPAY_KEY_SECRET. Never share it in chat.'}</p>
      <label for="pKey">Razorpay key ID</label><input id="pKey" value="${v('razorpay_key_id')}" placeholder="rzp_live_\u2026" autocapitalize="none" autocomplete="off"></div>
    <div class="card"><h3>UPI account</h3>
      <label for="uId">UPI ID</label><input id="uId" maxlength="60" value="${v('upi_id')}" placeholder="name@bank" autocapitalize="none" autocomplete="off">
      <label for="upName">Name shown to users</label><input id="upName" maxlength="80" value="${v('upi_name')}">
      <label>UPI QR code</label><div id="uPrev">${s.upi_qr ? `<div class="thumb"><img src="${s.upi_qr}" alt="UPI QR" style="height:120px;background:#fff;padding:4px"><button onclick="IMG.upiqr='';$('#uPrev').innerHTML=''" aria-label="Remove QR">×</button></div>` : ''}</div>
      <button class="pick" style="margin-top:8px" onclick="attach('upiqr','uPrev',800,.85,400000)">${ic(ICONS.clip)} Upload UPI QR</button>
      <label for="uNote">Note for users (optional)</label><input id="uNote" maxlength="200" value="${v('upi_note')}" placeholder="Pay the exact amount"></div>
    <div class="card"><h3>Cash deposit account</h3>
      <label for="cName">Account holder name</label><input id="cName" maxlength="80" value="${v('cdm_acc_name')}">
      <label for="cNo">Account number</label><input id="cNo" maxlength="30" value="${v('cdm_acc_no')}">
      <div class="row"><div style="flex:1"><label for="cIfsc">IFSC</label><input id="cIfsc" maxlength="20" value="${v('cdm_ifsc')}"></div><div style="flex:1"><label for="cBank">Bank</label><input id="cBank" maxlength="60" value="${v('cdm_bank')}"></div></div>
      <label for="cNote">Note for users (optional)</label><input id="cNote" maxlength="200" value="${v('cdm_note')}" placeholder="Write your Alt Tokens email on the slip"></div>
    <button class="btn gold block" onclick="savePay()">Save payment methods</button>`;
  };
  window.savePay = () => act(async () => {
    await post('/admin/pay-settings', {
      pm_crypto: $('#pm_crypto').checked, pm_card_debit: $('#pm_card_debit').checked, pm_card_credit: $('#pm_card_credit').checked, pm_netbanking: $('#pm_netbanking').checked, pm_upi: $('#pm_upi').checked, pm_upi_manual: $('#pm_upi_manual').checked, pm_cdm: $('#pm_cdm').checked,
      inr_rate: $('#pInr').value, min_inr: $('#pMin').value, razorpay_key_id: $('#pKey').value,
      upi_id: $('#uId').value, upi_name: $('#upName').value, upi_note: $('#uNote').value, upi_qr: IMG.upiqr || '',
      cdm_acc_name: $('#cName').value, cdm_acc_no: $('#cNo').value, cdm_ifsc: $('#cIfsc').value, cdm_bank: $('#cBank').value, cdm_note: $('#cNote').value,
    });
    await load(false); S.tab = 'admin'; adminRefresh();
  }, 'Payment methods saved');
})();
