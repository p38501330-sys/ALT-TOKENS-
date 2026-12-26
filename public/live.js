/* Alt Tokens live updates and premium polish. Loaded after the main app script. */
(() => {
  if (window.__altLive) return; window.__altLive = true;

  /* ----- look and feel ----- */
  const css = document.createElement('style');
  css.textContent = `
.card{background:linear-gradient(180deg,rgba(26,43,70,.72),rgba(13,24,41,.68));box-shadow:0 14px 34px -22px rgba(0,0,0,.85),inset 0 1px 0 rgba(255,255,255,.06)}
.hero{box-shadow:0 26px 64px -30px rgba(242,194,97,.4),inset 0 1px 0 rgba(255,255,255,.08)}
.tile{box-shadow:inset 0 1px 0 rgba(255,255,255,.05)}
.btn{transition:transform .12s,background .15s,box-shadow .2s,border-color .2s}
.btn:not(.gold):not(.red):hover{background:rgba(255,255,255,.1);border-color:rgba(150,185,225,.3)}
.btn.gold{position:relative;overflow:hidden;box-shadow:0 10px 24px -12px rgba(242,194,97,.75),inset 0 1px 0 rgba(255,255,255,.5)}
.btn.gold::after{content:"";position:absolute;top:0;bottom:0;width:38%;left:-60%;background:linear-gradient(100deg,transparent,rgba(255,255,255,.45),transparent);transform:skewX(-18deg);animation:sheen 7s ease-in-out infinite}
@keyframes sheen{0%,70%{left:-60%}100%{left:130%}}
input,textarea,select{transition:border-color .15s,box-shadow .2s}
input:focus,textarea:focus,select:focus{border-color:rgba(242,194,97,.6)!important;box-shadow:0 0 0 3px rgba(242,194,97,.14);outline:none}
.sheet{box-shadow:0 -24px 60px -20px rgba(0,0,0,.8)}
.sheet::before{content:"";display:block;width:42px;height:4px;border-radius:4px;background:rgba(255,255,255,.2);margin:-8px auto 16px}
.dock>div{box-shadow:0 18px 40px -16px rgba(0,0,0,.9),inset 0 1px 0 rgba(255,255,255,.06)}
.dock button{transition:color .15s,background .2s}
.toast{background:rgba(19,33,58,.92);backdrop-filter:blur(14px);box-shadow:0 14px 34px -14px rgba(0,0,0,.9)}
.list>div{transition:background .15s}
.bal.flash{animation:balflash 1.1s ease-out}
@keyframes balflash{0%{color:var(--ok);text-shadow:0 0 22px rgba(67,216,163,.7)}100%{color:inherit;text-shadow:none}}
.live{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--mute)}
.live i{width:7px;height:7px;border-radius:50%;background:var(--ok);box-shadow:0 0 0 0 rgba(67,216,163,.6);animation:ping 2.4s infinite}
@keyframes ping{70%{box-shadow:0 0 0 7px rgba(67,216,163,0)}100%{box-shadow:0 0 0 0 rgba(67,216,163,0)}}
@media (prefers-reduced-motion:reduce){.btn.gold::after,.live i,.bal.flash{animation:none}}`;
  document.head.appendChild(css);

  /* ----- balance count-up ----- */
  let shown = null;
  const baseRender = render;
  render = function () {
    baseRender();
    const el = document.querySelector('.bal');
    if (!el || !S.me) return;
    const to = Number(S.me.user.balance), small = el.querySelector('small');
    if (shown !== null && shown !== to) {
      const from = shown, t0 = performance.now();
      el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1100);
      const step = (t) => {
        const k = Math.min(1, (t - t0) / 700), v = from + (to - from) * (1 - Math.pow(1 - k, 3));
        if (!document.body.contains(el)) return;
        el.firstChild.nodeValue = fmt(v, 4); if (k < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }
    shown = to;
  };

  /* ----- fast sync: balance, notifications, orders ----- */
  let dirty = false, busy = false;
  const safeToDraw = () => {
    const f = document.activeElement;
    return !$('#modal').classList.contains('show') && !(f && ['INPUT', 'TEXTAREA', 'SELECT'].includes(f.tagName)) && !(S.sub && S.sub.type === 'chat') && !S.sub;
  };
  async function sync() {
    if (busy || !TOKEN || !S.me || document.hidden) return;
    busy = true;
    try {
      const me = await api('/me'), old = S.me;
      const gained = Number(me.user.balance) - Number(old.user.balance);
      const changed = gained !== 0 || me.unread !== old.unread || me.price !== old.price;
      if (!changed) return;
      if (gained > 0) { toast('+' + fmt(gained, 4) + ' ALT received'); if (navigator.vibrate) navigator.vibrate(40); }
      if (safeToDraw() && ['home', 'p2p', 'orders'].includes(S.tab)) await load(true);
      else { S.me = me; dirty = true; drawDock(); const el = document.querySelector('.bal'); if (el && el.firstChild) { el.firstChild.nodeValue = fmt(me.user.balance, 4); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1100); } shown = Number(me.user.balance); }
    } catch { /* offline, try again */ } finally { busy = false; }
  }
  setInterval(sync, 3500);
  ['visibilitychange', 'focus', 'online'].forEach((e) => window.addEventListener(e, () => { if (!document.hidden) sync(); }));

  // when a sheet closes, bring the screen up to date with anything that arrived meanwhile
  new MutationObserver(() => {
    if (dirty && !$('#modal').classList.contains('show')) { dirty = false; setTimeout(() => { if (S.me && !S.sub) load(true).catch(() => {}); }, 50); }
  }).observe($('#modal'), { attributes: true, attributeFilter: ['class'] });

  /* ----- chat: poll fast and pause when hidden ----- */
  chatPoll = async function () {
    if (!CH) return; const mine = CH;
    if (!document.hidden) {
      try {
        const r = await api(`/orders/${mine.id}/messages?after=${mine.last}`);
        if (CH !== mine) return;
        const box = $('#msgs');
        if (r.messages.length && box) {
          const near = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
          box.insertAdjacentHTML('beforeend', r.messages.map(msgHtml).join(''));
          mine.last = r.messages[r.messages.length - 1].id;
          if (near || mine.first) box.scrollTop = box.scrollHeight;
          if (!mine.first && navigator.vibrate && r.messages.some((x) => x.sender_id !== S.me.user.id)) navigator.vibrate(20);
        }
        mine.first = false;
        const o = S.orders.find((x) => x.id === mine.id);
        if (o && o.status !== r.status) await load(false);
      } catch (e) { /* keep trying */ }
    }
    if (CH === mine) mine.timer = setTimeout(chatPoll, 1200);
  };
  document.addEventListener('visibilitychange', () => { if (!document.hidden && CH) { clearTimeout(CH.timer); chatPoll(); } });
  // the main page keeps its own slow refresh, ours covers it
  if (S.me) { shown = Number(S.me.user.balance); }
})();
