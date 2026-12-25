/* Alt Tokens wallet: ALT ID, receive QR, send, scan, history. Loaded after the main app script. */
(() => {
  if (window.__altWallet) return; window.__altWallet = true;
  const WALLET_RE = /^[a-z0-9]{1,12}@alt$/;
  const parseId = (v) => String(v || '').trim().toLowerCase().replace(/^alt:/, '');
  const myId = () => (S.me && S.me.user.wallet_id) || '';
  const loadScript = (src) => new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load. Check your connection.')); document.head.appendChild(s);
  });
  const WI = {
    send: '<path d="M7 17L17 7M9 7h8v8"/>',
    recv: '<path d="M17 7L7 17M15 17H7V9"/>',
    scan: '<path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M4 12h16"/>',
    time: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
  };

  /* ----- home: wallet card under the balance ----- */
  const baseHome = home;
  home = function () {
    const html = baseHome();
    const id = myId();
    const strip = `<div class="card" style="padding:14px">
      <div class="row between"><div style="min-width:0"><div class="k">Your ALT ID</div><div class="clip" style="font:600 16px var(--fd);color:var(--gold-hi)">${esc(id || 'Creating\u2026')}</div></div>
      <button class="btn sm" onclick="walletCopy()">Copy</button></div>
      <div class="row" style="margin-top:12px;gap:8px">
        <button class="btn sm" style="flex:1" onclick="sendSheet()">${ic(WI.send)}<br>Send</button>
        <button class="btn sm" style="flex:1" onclick="receiveSheet()">${ic(WI.recv)}<br>Receive</button>
        <button class="btn sm" style="flex:1" onclick="scanSheet()">${ic(WI.scan)}<br>Scan</button>
        <button class="btn sm" style="flex:1" onclick="historySheet()">${ic(WI.time)}<br>History</button>
      </div></div>`;
    return html.replace('</section>', '</section>' + strip);
  };

  window.walletCopy = () => {
    const id = myId(); if (!id) return;
    navigator.clipboard.writeText(id).then(() => toast('ALT ID copied'), () => toast(id));
  };

  /* ----- receive ----- */
  window.receiveSheet = async () => {
    const id = myId(); if (!id) return toast('Your wallet is still being created. Try again in a moment.', 'err');
    sheet(`<h2>Receive ALT</h2><p class="sub" style="margin-top:6px">Anyone can scan this code or type your ALT ID to send you ALT.</p>
      <div id="rcvQr" class="qr" style="width:240px;max-width:80%;cursor:default;min-height:150px"></div>
      <div class="addr" style="text-align:center;font-size:16px">${esc(id)}</div>
      <div class="row" style="margin-top:14px"><button class="btn" onclick="closeSheet()">Close</button><button class="btn gold" onclick="walletCopy()">Copy ID</button>${navigator.share ? '<button class="btn" onclick="walletShare()">Share</button>' : ''}</div>`);
    try {
      if (!window.QRCodeLib) await loadScript('/qr.js');
      const q = new QRCodeLib.QRCode(-1, QRCodeLib.ECL.M); q.addData('alt:' + id); q.make();
      const n = q.getModuleCount(); let d = '';
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
      const box = $('#rcvQr');
      if (box) box.innerHTML = `<svg viewBox="0 0 ${n + 8} ${n + 8}" shape-rendering="crispEdges" style="width:100%;height:auto;display:block" role="img" aria-label="Wallet QR code"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
    } catch (e) { const box = $('#rcvQr'); if (box) box.innerHTML = '<div class="sub" style="padding:50px 8px;color:#333">QR could not load. Share your ALT ID instead.</div>'; }
  };
  window.walletShare = () => navigator.share({ title: 'My ALT ID', text: 'Send me ALT on Alt Tokens: ' + myId() }).catch(() => {});

  /* ----- send ----- */
  let found = null;
  window.sendSheet = (prefill) => {
    found = null;
    sheet(`<h2>Send ALT</h2><p class="sub" style="margin-top:6px">Balance: ${fmt(S.me.user.balance, 4)} ALT. Transfers are instant and cannot be undone.</p>
      <label for="xTo">Receiver's ALT ID</label>
      <div class="row"><input id="xTo" placeholder="name1234@alt" autocapitalize="none" autocomplete="off" value="${esc(prefill || '')}" onchange="walletFind()"><button class="btn sm" onclick="scanSheet()" aria-label="Scan QR">${ic(WI.scan)}</button></div>
      <div id="xWho" class="sub" style="margin-top:6px;min-height:18px"></div>
      <label for="xAmt">Amount (ALT)</label><input id="xAmt" type="number" inputmode="decimal" step="any" placeholder="0.00">
      <label for="xNote">Note (optional)</label><input id="xNote" maxlength="80" placeholder="What is it for?">
      <div class="row" style="margin-top:18px"><button class="btn" onclick="closeSheet()">Close</button><button class="btn gold" onclick="walletConfirm()">Continue</button></div>`);
    if (prefill) walletFind();
  };
  window.walletFind = async () => {
    const el = $('#xTo'), who = $('#xWho'); if (!el || !who) return null;
    const id = parseId(el.value); el.value = id; found = null;
    if (!id) { who.textContent = ''; return null; }
    if (!WALLET_RE.test(id)) { who.innerHTML = '<span style="color:var(--bad)">That is not a valid ALT ID</span>'; return null; }
    who.textContent = 'Checking\u2026';
    try {
      const r = await api('/wallet/lookup?id=' + encodeURIComponent(id));
      if (r.self) { who.innerHTML = '<span style="color:var(--bad)">That is your own wallet</span>'; return null; }
      found = r; who.innerHTML = `Sending to <b style="color:var(--ok)">${esc(r.name)}</b>`; return r;
    } catch (e) { who.innerHTML = `<span style="color:var(--bad)">${esc(e.message)}</span>`; return null; }
  };
  window.walletConfirm = () => act(async () => {
    const r = found || await walletFind(); if (!r) throw new Error('Enter a valid ALT ID first');
    const amount = Number($('#xAmt').value), note = $('#xNote').value.trim();
    if (!(amount > 0)) throw new Error('Enter an amount');
    if (amount > S.me.user.balance) throw new Error('You only have ' + fmt(S.me.user.balance, 4) + ' ALT');
    ask('Send ' + fmt(amount, 4) + ' ALT?', 'To ' + r.name + ' (' + r.id + '). This cannot be undone.', 'Send now', () => act(async () => {
      await post('/wallet/send', { to: r.id, amount, note }); await load(); sheet(`<div class="empty"><b style="color:var(--ok)">Sent</b>${fmt(amount, 4)} ALT went to ${esc(r.name)}.</div><button class="btn block" onclick="closeSheet()">Done</button>`);
    }));
  });

  /* ----- scan ----- */
  window.scanSheet = () => {
    sheet(`<h2>Scan a wallet QR</h2><p class="sub" style="margin-top:6px">Point the camera at a friend's Receive code.</p>
      <div style="position:relative;margin-top:12px;border-radius:18px;overflow:hidden;background:#000;border:1px solid var(--line)"><video id="scanVid" playsinline muted style="width:100%;display:block;max-height:60vh;object-fit:cover"></video></div>
      <div id="scanMsg" class="sub" style="margin-top:10px;text-align:center">Starting camera\u2026</div>
      <div class="row" style="margin-top:14px"><button class="btn" onclick="closeSheet()">Close</button><button class="btn" onclick="sendSheet()">Type an ID</button></div>`);
    runScan();
  };
  async function runScan() {
    const vid = $('#scanVid'), msg = () => $('#scanMsg');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    } catch (e) { if (msg()) msg().textContent = 'Camera is blocked. Allow camera access, or type the ALT ID instead.'; return; }
    const stop = () => stream.getTracks().forEach((t) => t.stop());
    if (!document.body.contains(vid)) return stop();
    vid.srcObject = stream; await vid.play().catch(() => {});
    if (msg()) msg().textContent = 'Looking for a QR code\u2026';
    let detect;
    if ('BarcodeDetector' in window) {
      try { const bd = new BarcodeDetector({ formats: ['qr_code'] }); detect = async () => (await bd.detect(vid))[0]?.rawValue; } catch {}
    }
    if (!detect) {
      try {
        if (!window.jsQR) await loadScript('https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js');
        const c = document.createElement('canvas'), x = c.getContext('2d', { willReadFrequently: true });
        detect = async () => {
          const w = vid.videoWidth, h = vid.videoHeight; if (!w) return '';
          const k = Math.min(1, 480 / w); c.width = Math.round(w * k); c.height = Math.round(h * k);
          x.drawImage(vid, 0, 0, c.width, c.height);
          const d = x.getImageData(0, 0, c.width, c.height); const r = jsQR(d.data, d.width, d.height);
          return r && r.data;
        };
      } catch (e) { stop(); if (msg()) msg().textContent = 'Scanning is not available. Type the ALT ID instead.'; return; }
    }
    const tick = async () => {
      if (!document.body.contains(vid) || !$('#modal').classList.contains('show')) return stop();
      let raw = ''; try { raw = await detect(); } catch {}
      const id = parseId(raw);
      if (WALLET_RE.test(id)) { stop(); return sendSheet(id); }
      if (raw && msg()) msg().textContent = 'That QR is not an Alt Tokens wallet.';
      setTimeout(tick, 250);
    };
    tick();
  }

  /* ----- history ----- */
  window.historySheet = async () => {
    sheet('<h2>Transfers</h2><div class="empty">Loading\u2026</div>');
    try {
      const { transfers } = await api('/wallet/history');
      sheet(`<h2>Transfers</h2>${transfers.length ? `<div class="list" style="margin-top:10px">${transfers.map((t) => `<div><div class="main"><div class="clip"><b>${t.dir === 'in' ? 'From' : 'To'} ${esc(t.other)}</b></div><div class="sub clip">${day(t.created_at)}, ${clock(t.created_at)}${t.note ? ', ' + esc(t.note) : ''}</div></div><b style="color:${t.dir === 'in' ? 'var(--ok)' : 'var(--text)'}">${t.dir === 'in' ? '+' : '-'}${fmt(t.amount, 4)}</b></div>`).join('')}</div>`
        : '<div class="empty"><b>No transfers yet</b>Send or receive ALT with an ALT ID.</div>'}<button class="btn block" style="margin-top:14px" onclick="closeSheet()">Close</button>`);
    } catch (e) { closeSheet(); toast(e.message, 'err'); }
  };
})();
