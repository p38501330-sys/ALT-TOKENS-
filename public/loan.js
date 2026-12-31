/* Alt Tokens loans: borrow ALT against your wallet balance. No KYC. Loaded after the main app script. */
(() => {
  if (window.__altLoan) return; window.__altLoan = true;
  let LI = null, fetchedAt = 0, plan = null;
  const when = (t) => (t ? new Date(t * 1000).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
  const calc = (P, rate, n, days, type) => {
    const r = (rate / 100) * (days / 365);
    const emi = type === 'flat' ? (P * (1 + (rate / 100) * ((n * days) / 365))) / n : r === 0 ? P / n : (P * r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1);
    return { emi, total: emi * n };
  };
  const live = () => (LI ? LI.loans.find((l) => l.status === 'active' || l.status === 'pending') : null);
  const STATUS = { pending: 'Waiting for approval', active: 'Active', closed: 'Repaid', rejected: 'Not approved', defaulted: 'Unpaid' };

  async function refresh(force) {
    if (!S.me || (!force && Date.now() - fetchedAt < 15000)) return;
    fetchedAt = Date.now();
    try {
      const j = await api('/loan/info'); const changed = JSON.stringify(j) !== JSON.stringify(LI); LI = j;
      if (changed && S.tab === 'home' && !S.sub && !$('#modal').classList.contains('show')) render();
    } catch { /* keep the old card */ }
  }

  /* ----- home card ----- */
  const baseHome = home;
  home = function () {
    const html = baseHome();
    refresh(false);
    if (!LI || (!LI.enabled && !LI.loans.length)) return html;
    const l = live();
    const body = l
      ? `<div class="row between"><div><div class="k">Loan #${l.id}, ${STATUS[l.status]}</div><b style="font:600 18px var(--fd)">${fmt(l.principal, 4)} ALT</b></div><button class="btn sm gold" onclick="loanSheet()">${l.status === 'active' ? 'Pay or view' : 'View'}</button></div>
         ${l.status === 'active' ? `<div class="sub" style="margin-top:8px">Next EMI ${fmt(l.emi, 4)} ALT on ${when(l.next_due)}. Paid ${l.paid_count} of ${l.periods}.</div>` : ''}`
      : `<div class="row between"><div style="min-width:0"><b>Need ALT now?</b><div class="sub">Borrow up to ${fmt(LI.eligible, 4)} ALT against your wallet. No KYC.</div></div><button class="btn sm gold" onclick="loanSheet()">Get a loan</button></div>`;
    return html + `<div class="card" style="padding:14px">${body}</div>`;
  };

  /* ----- loan sheet ----- */
  window.loanSheet = async () => {
    await refresh(true); if (!LI) return toast('Could not load loans. Try again.', 'err');
    const l = live();
    if (l) return loanDetail(l);
    if (!LI.enabled) return toast('Loans are not open right now.', 'err');
    if (!LI.plans.length) return toast('Loans are not set up yet.', 'err');
    plan = LI.plans[0];
    const cap = Math.min(LI.eligible, LI.max);
    const past = LI.loans.filter((x) => !['active', 'pending'].includes(x.status));
    sheet(`<h2>Get a loan</h2><p class="sub" style="margin-top:6px">No KYC. You can borrow up to ${LI.ratio}% of your wallet balance. ${LI.collateral_pct > 0 ? `${fmt(LI.collateral_pct, 0)}% of the loan stays held in your wallet until you repay.` : ''}</p>
      <div class="tiles" style="margin-top:12px"><div class="tile"><span class="k">You can borrow</span><b>${fmt(cap, 4)} ALT</b></div><div class="tile"><span class="k">EMI every</span><b>${LI.period_days} days</b></div></div>
      <label for="lAmt">Amount (ALT, ${fmt(LI.min, 2)} to ${fmt(cap, 4)})</label><input id="lAmt" type="number" inputmode="decimal" step="any" placeholder="0" oninput="loanQuote()">
      <label>Repayment plan</label>
      <div class="tabs" id="lPlans" style="flex-wrap:wrap">${LI.plans.map((p, i) => `<button class="${i === 0 ? 'on' : ''}" onclick="loanPlan(${i})">${p.periods} EMIs</button>`).join('')}</div>
      <div class="card" style="margin:12px 0 0" id="lQuote"></div>
      <p class="sub" style="margin-top:10px">${LI.approval === 'manual' ? 'An admin approves each loan. ' : ''}EMIs are taken from your wallet on the due date. A late fee of ${LI.late_fee}% of the EMI applies if your wallet is short, and after ${LI.grace} more days the held ALT is used to close the loan.</p>
      <div class="row" style="margin-top:14px"><button class="btn" onclick="closeSheet()">Close</button><button class="btn gold" id="lBtn" onclick="loanApply()">${LI.approval === 'manual' ? 'Request loan' : 'Get loan'}</button></div>
      ${past.length ? `<h3 style="margin-top:18px">Past loans</h3><div class="list" style="margin-top:6px">${past.map((x) => `<div><div><b>${fmt(x.principal, 4)} ALT</b><div class="sub">${when(x.created_at)}</div></div><span class="sub">${STATUS[x.status]}</span></div>`).join('')}</div>` : ''}`);
    loanQuote();
  };
  window.loanPlan = (i) => { plan = LI.plans[i]; [...document.querySelectorAll('#lPlans button')].forEach((b, k) => b.classList.toggle('on', k === i)); loanQuote(); };
  window.loanQuote = () => {
    const el = $('#lQuote'); if (!el) return;
    const P = Number($('#lAmt').value) || 0;
    if (!(P > 0)) { el.innerHTML = '<div class="sub">Enter an amount to see your EMI.</div>'; return; }
    const c = calc(P, plan.rate, plan.periods, LI.period_days, LI.type);
    const hold = P * LI.collateral_pct / 100;
    el.innerHTML = `<div class="kv"><span>EMI</span><b>${fmt(c.emi, 4)} ALT</b></div><div class="kv"><span>Interest</span><span>${plan.rate}% a year</span></div><div class="kv"><span>You repay in total</span><span>${fmt(c.total, 4)} ALT</span></div>${hold > 0 ? `<div class="kv"><span>Held in your wallet</span><span>${fmt(hold, 4)} ALT</span></div>` : ''}`;
  };
  window.loanApply = () => act(async () => {
    const amount = Number($('#lAmt').value);
    if (!(amount >= LI.min)) throw new Error('The minimum loan is ' + fmt(LI.min, 2) + ' ALT');
    $('#lBtn').disabled = true;
    let r; try { r = await post('/loan/apply', { amount, periods: plan.periods }); } finally { const b = $('#lBtn'); if (b) b.disabled = false; }
    await load(); fetchedAt = 0; await refresh(true);
    sheet(r.status === 'pending'
      ? '<div class="empty"><b>Request sent</b>An admin will review it. You will get a notification.</div><button class="btn block" onclick="closeSheet()">Done</button>'
      : `<div class="empty"><b style="color:var(--ok)">Loan approved</b>${fmt(amount, 4)} ALT was added to your wallet. Your EMI is ${fmt(r.emi, 4)} ALT.</div><button class="btn block" onclick="closeSheet()">Done</button>`);
  });
  function loanDetail(l) {
    sheet(`<h2>Loan #${l.id}</h2><p class="sub" style="margin-top:6px">${STATUS[l.status]}</p>
      <div class="card" style="margin:12px 0 0"><div class="kv"><span>Borrowed</span><b>${fmt(l.principal, 4)} ALT</b></div><div class="kv"><span>Interest</span><span>${l.rate}% a year, ${l.type === 'flat' ? 'flat' : 'reducing'}</span></div><div class="kv"><span>EMI</span><b>${fmt(l.emi, 4)} ALT</b></div><div class="kv"><span>Paid</span><span>${l.paid_count} of ${l.periods}</span></div>
        ${l.status === 'active' ? `<div class="kv"><span>Next EMI</span><span>${when(l.next_due)}</span></div><div class="kv"><span>Principal left</span><span>${fmt(l.outstanding, 4)} ALT</span></div>${l.late_fees > 0 ? `<div class="kv"><span>Late fees</span><b style="color:var(--bad)">${fmt(l.late_fees, 4)} ALT</b></div>` : ''}${l.collateral > 0 ? `<div class="kv"><span>Held for this loan</span><span>${fmt(l.collateral, 4)} ALT</span></div>` : ''}` : ''}</div>
      ${l.status === 'active' ? `<p class="sub" style="margin-top:10px">Your wallet has ${fmt(S.me.user.balance, 4)} ALT. EMIs are taken from it on the due date.</p>
        <div class="row" style="margin-top:12px"><button class="btn gold" onclick="loanPay(${l.id},'emi')">Pay EMI ${fmt(l.due_now, 4)}</button><button class="btn" onclick="loanPay(${l.id},'full')">Close loan ${fmt(l.foreclose, 4)}</button></div>` : ''}
      <button class="btn block" style="margin-top:12px" onclick="closeSheet()">Close</button>`);
  }
  window.loanPay = (id, mode) => act(async () => {
    await post('/loan/pay', { id, mode });
    await load(); fetchedAt = 0; await refresh(true);
    const l = LI.loans.find((x) => x.id === id);
    if (l && l.status === 'active') loanDetail(l); else sheet('<div class="empty"><b style="color:var(--ok)">Loan repaid</b>The ALT held for this loan is back in your wallet.</div><button class="btn block" onclick="closeSheet()">Done</button>');
  }, 'Payment done');

  /* ----- admin: loan settings and requests ----- */
  const baseSettings = aSettings;
  aSettings = function () {
    const s = A.data.settings, v = (k, d) => esc(s[k] === undefined || s[k] === '' ? d : s[k]), on = s.loan_on === '1';
    return baseSettings() + `<div class="card"><h3>Loans</h3><p class="sub" style="margin:0">Users borrow ALT against their wallet balance with no KYC. You set the limit, interest, plans and EMI timing.</p>
      <div class="row between" style="margin-top:14px;align-items:center;gap:12px"><div style="min-width:0"><b>Loans are open</b><div class="sub">Users see the Get a loan card when this is on</div></div><input type="checkbox" id="loan_on" aria-label="Loans are open" ${on ? 'checked' : ''} style="width:24px;height:24px;flex:none;padding:0"></div>
      <div class="row"><div style="flex:1"><label for="lRatio">Limit (% of wallet balance)</label><input id="lRatio" type="number" step="any" value="${v('loan_ratio', 50)}"></div><div style="flex:1"><label for="lCol">Held as security (% of loan)</label><input id="lCol" type="number" step="any" value="${v('loan_collateral', 100)}"></div></div>
      <div class="row"><div style="flex:1"><label for="lMin">Smallest loan (ALT)</label><input id="lMin" type="number" step="any" value="${v('loan_min', 1)}"></div><div style="flex:1"><label for="lMax">Largest loan (ALT)</label><input id="lMax" type="number" step="any" value="${v('loan_max', 1000)}"></div></div>
      <label>Repayment plans</label>
      <div id="lPlanRows">${planRows(v('loan_plans', '3:10,6:12,12:14'))}</div>
      <button class="btn sm" style="margin-top:8px" onclick="lPlanAdd()">Add plan</button>
      <div class="sub" style="margin-top:6px">Each plan is a number of EMIs and the yearly interest for it. Longer plans can have higher interest.</div>
      <div class="row"><div style="flex:1"><label for="lDays">Days between EMIs</label><input id="lDays" type="number" value="${v('loan_period_days', 30)}"></div><div style="flex:1"><label for="lType">Interest type</label><select id="lType"><option value="reducing" ${s.loan_type !== 'flat' ? 'selected' : ''}>Reducing balance</option><option value="flat" ${s.loan_type === 'flat' ? 'selected' : ''}>Flat</option></select></div></div>
      <div class="row"><div style="flex:1"><label for="lLate">Late fee (% of EMI)</label><input id="lLate" type="number" step="any" value="${v('loan_late_fee', 2)}"></div><div style="flex:1"><label for="lGrace">Grace days before default</label><input id="lGrace" type="number" value="${v('loan_grace', 7)}"></div></div>
      <label for="lAppr">Approval</label><select id="lAppr"><option value="auto" ${s.loan_approval !== 'manual' ? 'selected' : ''}>Instant, no approval needed</option><option value="manual" ${s.loan_approval === 'manual' ? 'selected' : ''}>I approve each loan</option></select>
      <div class="row" style="margin-top:14px"><button class="btn" onclick="adminLoans()">View loans</button><button class="btn gold" onclick="saveLoan()">Save loan settings</button></div></div>`;
  };
  const planRow = (n, r) => `<div class="row lpr" style="align-items:flex-end;margin-top:8px"><div style="flex:1"><label>EMIs</label><input class="lpn" type="number" min="1" max="120" value="${esc(n)}" placeholder="3"></div><div style="flex:1"><label>Interest % a year</label><input class="lpi" type="number" step="any" min="0" value="${esc(r)}" placeholder="10"></div><button class="btn sm red" onclick="this.closest('.lpr').remove()" aria-label="Remove plan">Remove</button></div>`;
  const planRows = (str) => String(str).split(',').map((x) => x.trim().split(':')).filter((x) => x[0]).map(([n, r]) => planRow(n, r || 0)).join('');
  window.lPlanAdd = () => $('#lPlanRows').insertAdjacentHTML('beforeend', planRow('', ''));
  const plansValue = () => [...document.querySelectorAll('#lPlanRows .lpr')].map((r) => [r.querySelector('.lpn').value.trim(), r.querySelector('.lpi').value.trim()]).filter(([n, i]) => n !== '' && i !== '').map(([n, i]) => n + ':' + i).join(',');
  window.saveLoan = () => act(async () => {
    await post('/admin/loan-settings', { loan_on: $('#loan_on').checked, loan_ratio: $('#lRatio').value, loan_collateral: $('#lCol').value, loan_min: $('#lMin').value, loan_max: $('#lMax').value, loan_plans: plansValue(),
      loan_period_days: $('#lDays').value, loan_type: $('#lType').value, loan_late_fee: $('#lLate').value, loan_grace: $('#lGrace').value, loan_approval: $('#lAppr').value });
    await load(false); S.tab = 'admin'; adminRefresh();
  }, 'Loan settings saved');
  let LF = 'pending';
  window.adminLoans = async (f) => {
    if (f) LF = f;
    try {
      const { loans } = await api('/admin/loans?status=' + LF);
      sheet(`<h2>Loans</h2><div class="tabs" style="margin-top:10px">${[['pending', 'To approve'], ['active', 'Active'], ['all', 'All']].map(([k, n]) => `<button class="${LF === k ? 'on' : ''}" onclick="adminLoans('${k}')">${n}</button>`).join('')}</div>
        <div class="list" style="margin-top:10px">${loans.map((l) => `<div><div class="main"><div class="clip"><b>${fmt(l.principal, 4)} ALT</b> for ${l.periods} EMIs at ${l.rate}%</div><div class="sub clip">${esc(l.email)}</div><div class="sub">EMI ${fmt(l.emi, 4)} ALT, ${STATUS[l.status]}${l.status === 'active' ? `, paid ${l.paid_count}/${l.periods}, due ${when(l.next_due)}` : ''}</div></div>
          ${l.status === 'pending' ? `<div style="display:flex;gap:6px"><button class="btn sm red" onclick="reviewLoan(${l.id},false)">Reject</button><button class="btn sm gold" onclick="reviewLoan(${l.id},true)">Approve</button></div>` : ''}</div>`).join('') || '<div class="empty"><b>Nothing here</b>Loan requests appear when users apply.</div>'}</div>
        <button class="btn block" style="margin-top:14px" onclick="closeSheet()">Close</button>`);
    } catch (e) { toast(e.message, 'err'); }
  };
  window.reviewLoan = (id, ok) => act(async () => { await post(`/admin/loans/${id}/${ok ? 'approve' : 'reject'}`); await adminLoans(); }, ok ? 'Loan approved' : 'Loan rejected');
})();
