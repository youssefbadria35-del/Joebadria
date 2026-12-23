/* ─── HELM Control Panel — منطق الواجهة ──────────────────────────────── */
'use strict';

const API = '/api/panel';
const TOKEN_KEY = 'helm_panel_token';   // توكن تلجرام القديم (توافق رجعي فقط)

// الجلسة الجديدة بقت كوكي HttpOnly على السيرفر — الجافاسكربت مش شايفها (ده المقصود).
// اللي بنحتفظ بيه محليًا هو توكن CSRF فقط (قيمة مضاد-تزوير، مش بيان اعتماد).
// كمان لسه بنقرأ توكن تلجرام القديم من localStorage لو موجود، لدعم الدخول القديم.
function loadLegacyToken() {
  try { const v = localStorage.getItem(TOKEN_KEY); if (v) return v; } catch { }
  try {
    const m = document.cookie.match(new RegExp('(?:^|; )' + TOKEN_KEY + '=([^;]+)'));
    return m ? decodeURIComponent(m[1]) : null;
  } catch { return null; }
}
function dropLegacyToken() {
  try { localStorage.removeItem(TOKEN_KEY); } catch { }
  try { document.cookie = `${TOKEN_KEY}=; path=/; max-age=0; SameSite=Lax; Secure`; } catch { }
}

const $ = (id) => document.getElementById(id);

const state = {
  token: null,
  csrf: null,
  data: null,
  methods: null,
  checkoutPlan: null,
  currentRef: null,
  pollTimer: null,
  busy: false
};

// ─── أدوات ──────────────────────────────────────────────────────────────
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function status(el, msg, type) {
  if (!el) return;
  el.hidden = !msg;
  el.className = 'status' + (type ? ' ' + type : '');
  el.textContent = msg || '';
}

function fmtDate(v) {
  if (!v) return '—';
  const d = typeof v === 'number' ? new Date(v) : new Date(String(v));
  if (isNaN(d.getTime())) return String(v);
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
  return `${y}/${m}/${day}`;
}

function fmtUptime(min) {
  const m = Math.max(0, Math.floor(Number(min) || 0));
  if (m < 60) return `${m} د`;
  const h = Math.floor(m / 60), d = Math.floor(h / 24);
  if (d > 0) return `${d} ي ${h % 24} س`;
  return `${h} س ${m % 60} د`;
}

function fmtAgo(ts) {
  if (!ts) return '';
  const t = typeof ts === 'number' ? ts : new Date(String(ts)).getTime();
  if (!t || isNaN(t)) return '';
  const s = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (s < 60) return 'الآن';
  const m = Math.floor(s / 60); if (m < 60) return `قبل ${m} د`;
  const h = Math.floor(m / 60); if (h < 24) return `قبل ${h} س`;
  const d = Math.floor(h / 24); return `قبل ${d} ي`;
}

async function api(path, opts = {}) {
  const method = String(opts.method || 'GET').toUpperCase();
  const headers = Object.assign({}, opts.headers || {});
  if (state.token) headers['Authorization'] = 'Bearer ' + state.token;
  if (method !== 'GET' && method !== 'HEAD' && state.csrf) headers['X-CSRF'] = state.csrf;
  if (opts.body) headers['Content-Type'] = 'application/json';
  let res;
  try {
    // credentials:'same-origin' → كوكي الجلسة HttpOnly تُرسل تلقائيًا.
    res = await fetch(API + path, Object.assign({ cache: 'no-store', credentials: 'same-origin' }, opts, { headers }));
  } catch {
    throw Object.assign(new Error('تعذر الوصول للسيرفر. اتأكد من الإنترنت وجرّب تاني.'), { code: 0, data: {} });
  }
  let data = {};
  try { data = await res.json(); } catch { }
  if (data && data.csrf) state.csrf = data.csrf;   // /me بيرجّع CSRF بعد تحديث الصفحة
  if (res.status === 401) {
    handleUnauthorized();
    throw Object.assign(new Error('unauthorized'), { code: 401, data });
  }
  if (!res.ok || data.ok === false) {
    const fallback = res.status === 404
      ? 'الخدمة مش متاحة على السيرفر (404).'
      : res.status >= 500
        ? 'السيرفر وقع مؤقتًا. جرّب تاني بعد لحظة.'
        : `فشل الطلب (HTTP ${res.status}).`;
    throw Object.assign(new Error(data.message || data.error || fallback), { code: res.status, data });
  }
  return data;
}

// ─── الدخول: حساب (إيميل/باسورد) + تيليجرام كبديل ───────────────────────
function setSession(data) {
  if (data && data.csrf) state.csrf = data.csrf;
}

// عند 401: نمسح حالة الجلسة ونعرض بوابة الدخول.
function resetGateUI() {
  try {
    document.querySelectorAll('.auth-tabs, .auth-view, .auth-alt').forEach(el => { el.hidden = false; });
    const cb = $('codes-box'); if (cb) cb.hidden = true;
    showView('login');
  } catch { }
}

function handleUnauthorized() {
  state.token = null;
  state.csrf = null;
  state.data = null;
  try { stopPoll(); } catch { }
  dropLegacyToken();
  $('boot').hidden = true;
  $('panel').hidden = true;
  $('gate').hidden = false;
  resetGateUI();
}

window.onTelegramAuth = async function (user) {
  const gateStatus = $('gate-status');
  status(gateStatus, 'جاري التحقق من حساب تيليجرام...');
  try {
    const res = await fetch(API + '/auth', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(user)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      return status(gateStatus, data.message || 'فشل تسجيل الدخول. جرّب تاني.', 'error');
    }
    setSession(data);
    if (data.token) { state.token = data.token; try { localStorage.setItem(TOKEN_KEY, data.token); } catch { } }
    await openPanel();
  } catch {
    status(gateStatus, 'فشل الاتصال بالسيرفر.', 'error');
  }
};

// تبديل التبويب النشط (دخول / تسجيل / استرجاع).
function showView(name) {
  document.querySelectorAll('.auth-tab').forEach(t => t.classList.toggle('on', t.dataset.view === name));
  ['login', 'register', 'recover'].forEach(v => {
    const el = $('view-' + v);
    if (el) el.hidden = (v !== name);
  });
  status($('gate-status'), '');
}

async function doLogin(ev) {
  ev.preventDefault();
  const st = $('gate-status');
  const email = String($('li-email').value || '').trim();
  const password = String($('li-pass').value || '');
  if (!email || !password) return status(st, 'اكتب الإيميل والباسورد.', 'error');
  const btn = ev.target.querySelector('button[type=submit]');
  if (btn) btn.disabled = true;
  status(st, 'جاري الدخول...');
  try {
    const data = await api('/login', { method: 'POST', body: JSON.stringify({ email, password }) });
    setSession(data);
    $('li-pass').value = '';
    await openPanel();
  } catch (e) {
    const map = { invalid_credentials: 'الإيميل أو الباسورد غير صحيح.', locked: e.message };
    status(st, map[e.data?.error] || e.message || 'فشل الدخول.', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function doRegister(ev) {
  ev.preventDefault();
  const st = $('gate-status');
  const email = String($('rg-email').value || '').trim();
  const password = String($('rg-pass').value || '');
  const password2 = String($('rg-pass2').value || '');
  if (password.length < 8) return status(st, 'الباسورد لازم 8 حروف على الأقل.', 'error');
  if (password !== password2) return status(st, 'الباسورد وتأكيده مش متطابقين.', 'error');
  const btn = ev.target.querySelector('button[type=submit]');
  if (btn) btn.disabled = true;
  status(st, 'جاري إنشاء الحساب...');
  try {
    const data = await api('/register', { method: 'POST', body: JSON.stringify({ email, password }) });
    setSession(data);
    $('rg-pass').value = ''; $('rg-pass2').value = '';
    showRecoveryCodes(Array.isArray(data.recoveryCodes) ? data.recoveryCodes : []);
  } catch (e) {
    status(st, e.message || 'فشل إنشاء الحساب.', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function doRecover(ev) {
  ev.preventDefault();
  const st = $('gate-status');
  const email = String($('rc-email').value || '').trim();
  const code = String($('rc-code').value || '').trim();
  const password = String($('rc-pass').value || '');
  const btn = ev.target.querySelector('button[type=submit]');
  if (btn) btn.disabled = true;
  status(st, 'جاري الاسترجاع...');
  try {
    const data = await api('/recover', { method: 'POST', body: JSON.stringify({ email, code, password }) });
    $('rc-code').value = ''; $('rc-pass').value = '';
    showView('login');
    status(st, data.message || 'تم تغيير الباسورد. سجّل دخول بالجديد.', 'ok');
  } catch (e) {
    status(st, e.message || 'فشل الاسترجاع.', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

// عرض أكواد الاسترجاع مرة واحدة بعد التسجيل، وإخفاء التبويبات/النماذج.
function showRecoveryCodes(codes) {
  const box = $('codes-box');
  if (!box) return;
  $('codes-list').innerHTML = codes.map(c => `<code>${esc(c)}</code>`).join('');
  box.hidden = false;
  document.querySelectorAll('.auth-tabs, .auth-view, .auth-alt').forEach(el => { el.hidden = true; });
  status($('gate-status'), 'حسابك اتعمل. احفظ الأكواد دي دلوقتي — مش هتظهر تاني.', 'ok');
  try { box.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch { }
}

async function logout() {
  try {
    await fetch(API + '/logout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: state.csrf ? { 'X-CSRF': state.csrf } : {}
    });
  } catch { }
  state.token = null;
  state.csrf = null;
  state.data = null;
  stopPoll();
  dropLegacyToken();
  $('boot').hidden = true;
  $('panel').hidden = true;
  $('codes-box').hidden = true;
  document.querySelectorAll('.auth-tabs, .auth-view, .auth-alt').forEach(el => { el.hidden = false; });
  $('gate').hidden = false;
  showView('login');
}

// ─── فتح اللوحة ─────────────────────────────────────────────────────────
async function openPanel() {
  const data = await api('/me');
  state.data = data;
  $('gate').hidden = true;
  $('boot').hidden = true;
  $('panel').hidden = false;
  render(data);
  resumePendingCheckout().catch(() => {});
  loadHistory().catch(() => {});
}

// إظهار بوابة الدخول مع رسالة اختيارية (بدون مسح التوكن).
function showGate(msg) {
  $('boot').hidden = true;
  $('panel').hidden = true;
  $('gate').hidden = false;
  resetGateUI();
  if (msg) status($('gate-status'), msg, 'error');
}

// ─── العرض ──────────────────────────────────────────────────────────────
const TOGGLES = [
  { key: 'botEnabled', name: 'تشغيل البوت', desc: 'المفتاح الرئيسي لكل الوظائف', bool: true },
  { key: 'botMode', name: 'الوضع الخاص', desc: 'تقييد الردود على حسابك', bool: true, isMode: true },
  { key: 'autoView', name: 'مشاهدة الحالات', desc: 'مشاهدة حالات التواصل تلقائيًا', bool: true },
  { key: 'autoLike', name: 'تفاعل تلقائي', desc: 'تفاعل تلقائي مع الحالات', bool: true },
  { key: 'autoDownload', name: 'تحميل تلقائي', desc: 'حفظ الوسائط المرسلة', bool: true },
  { key: 'autoJoin', name: 'انضمام تلقائي', desc: 'انضمام تلقائي للمجموعات', bool: true },
  { key: 'anticall', name: 'رفض المكالمات', desc: 'رفض المكالمات الواردة', bool: true },
  { key: 'autotyping', name: 'كتابة تلقائية', desc: 'إظهار حالة الكتابة', bool: true }
];

function render(data) {
  const s = data.settings || {};
  const sub = data.subscription || {};
  const paid = !!sub.active && sub.plan && sub.plan !== 'free';

  // المستخدم
  $('user-name').textContent = data.user?.name || 'مستخدم';
  $('user-sub').textContent = 'ID ' + (data.user?.id || '—');
  const ava = $('user-ava');
  if (data.user?.photo) {
    ava.style.backgroundImage = `url("${data.user.photo}")`;
  } else {
    ava.style.backgroundImage = '';
    ava.textContent = (data.user?.name || 'H').trim().charAt(0);
  }

  // الاشتراك
  $('sub-plan').textContent = sub.name || '—';
  $('sub-slots').textContent = `${sub.slotsUsed || 0} / ${sub.maxSlots || 0}`;
  $('sub-remain').textContent = String(sub.remaining ?? '—');
  $('sub-exp').textContent = sub.permanent ? 'دائم' : fmtDate(sub.expiresAt);
  const badge = $('sub-badge');
  if (sub.active) { badge.textContent = sub.permanent ? 'دائم' : 'نشط'; badge.className = 'badge on'; }
  else { badge.textContent = 'غير مشترك'; badge.className = 'badge off'; }

  // الخطط + زر اشتراك
  const plansEl = $('plans');
  const plans = Array.isArray(data.plans) ? data.plans : [];
  plansEl.innerHTML = plans.map(p => {
    const current = String(p.key) === String(sub.plan);
    return `
    <div class="plan ${current ? 'is-current' : ''}">
      ${current ? '<span class="plan-tag">الحالية</span>' : ''}
      <b>${esc(p.name)}</b>
      <small>${esc(p.slots)} أرقام • ${esc(p.days)} يوم</small>
      <span class="price">${esc(p.price)} ج.م</span>
      <button class="btn btn-primary btn-sm" data-buy="${esc(p.key)}" type="button">${current ? 'تجديد' : 'اشترك'}</button>
    </div>`;
  }).join('') + `
    <div class="plan">
      <b>${esc(data.freePlan?.name || 'Free')}</b>
      <small>${esc(data.freePlan?.maxSlots ?? 1)} رقم • ${esc(data.freePlan?.dailyQuota ?? 50)} أمر/يوم</small>
      <span class="price">مجاني</span>
    </div>`;

  // الإحصائيات
  const st = data.stats || {};
  const stats = [
    ['المشاهدات', st.viewed || 0],
    ['التفاعلات', st.liked || 0],
    ['التحميلات', st.downloaded || 0],
    ['المجموعات', st.joinedGroups || 0],
    ['الأخطاء', st.errors || 0],
    ['مدة التشغيل', fmtUptime(st.uptimeMin)]
  ];
  $('stats').innerHTML = stats.map(([k, v]) => `<div class="stat"><b>${esc(v)}</b><span>${esc(k)}</span></div>`).join('');

  // الجلسات
  const ses = Array.isArray(data.sessions) ? data.sessions : [];
  $('sessions-note').textContent = ses.length ? `${ses.filter(x => x.online).length} متصلة من ${ses.length}` : 'لا توجد جلسات';
  $('sessions').innerHTML = ses.length ? ses.map(x => `
    <div class="ses-row">
      <span class="dot ${x.online ? 'on' : ''}"></span>
      <span class="ses-num">+${esc(x.number || x.id)}</span>
      <span class="ses-meta">${x.online ? 'متصلة' : 'غير متصلة'}${x.worker != null ? ' · worker ' + esc(x.worker) : ''}</span>
      <span class="ses-seen">${x.online ? 'الآن' : fmtAgo(x.lastSeen)}</span>
      <span class="ses-spacer"></span>
      <button class="btn btn-danger" data-del="${esc(x.id)}" type="button">حذف</button>
    </div>`).join('') : `<div class="empty">لسه مفيش جلسة مربوطة. اضغط «ربط رقم جديد».</div>`;

  // التوجلات
  $('toggles').innerHTML = TOGGLES.map(t => {
    const on = t.isMode ? (s.botMode === 'self') : !!s[t.key];
    const disabled = t.isMode && !paid ? ' disabled' : '';
    return `<div class="tg-row">
      <div class="tg-info">
        <span class="tg-name">${esc(t.name)}${t.isMode && !paid ? ' <small style="color:var(--text-4)">(مدفوع)</small>' : ''}</span>
        <span class="tg-desc">${esc(t.desc || '')}</span>
      </div>
      <button class="switch ${on ? 'on' : ''}" data-tg="${esc(t.key)}"${disabled} type="button" aria-pressed="${on}"></button>
    </div>`;
  }).join('');
}

// ─── التوجلات ───────────────────────────────────────────────────────────
async function onToggle(btn) {
  if (btn.disabled) return;
  const key = btn.dataset.tg;
  const s = state.data?.settings || {};
  const paid = !!state.data?.subscription?.active && state.data?.subscription?.plan !== 'free';
  const cur = key === 'botMode' ? (s.botMode === 'self') : !!s[key];
  const next = !cur;
  const value = key === 'botMode' ? (next ? 'self' : 'public') : next;

  const dash = $('dash-status');
  btn.disabled = true;
  try {
    await api('/toggle', { method: 'POST', body: JSON.stringify({ field: key, value }) });
    if (state.data?.settings) state.data.settings[key] = value;
    btn.classList.toggle('on', next);
    btn.setAttribute('aria-pressed', String(next));
    if (key === 'botMode' && !paid) status(dash, 'الوضع الخاص متاح للباقة المدفوعة فقط.', 'error');
    else status(dash, '');
  } catch (e) {
    const msg = e.data?.error === 'paid_only' ? 'الوضع الخاص متاح للباقة المدفوعة فقط.' : (e.message || 'فشل التعديل');
    status(dash, msg, 'error');
  } finally {
    if (!(key === 'botMode' && !paid)) btn.disabled = false;
  }
}

async function onDelete(btn) {
  const id = btn.dataset.del;
  if (!id) return;
  if (!confirm('تأكيد حذف الجلسة نهائيًا؟ الخانة هتتحرر.')) return;
  const dash = $('dash-status');
  btn.disabled = true;
  status(dash, 'جاري الحذف...');
  try {
    await api('/session/delete', { method: 'POST', body: JSON.stringify({ sessionId: id }) });
    status(dash, 'تم حذف الجلسة.', 'ok');
    await openPanel();
  } catch (e) {
    status(dash, e.message || 'فشل الحذف', 'error');
    btn.disabled = false;
  }
}

async function onClaim() {
  const input = $('claim-number');
  const num = String(input.value || '').replace(/\D/g, '');
  const dash = $('dash-status');
  if (!num) return status(dash, 'اكتب الرقم بكود الدولة.', 'error');
  const btn = $('btn-claim');
  btn.disabled = true;
  status(dash, 'جاري التثبيت...');
  try {
    await api('/claim-number', { method: 'POST', body: JSON.stringify({ number: num }) });
    status(dash, 'تم تثبيت الرقم على الباقة.', 'ok');
    input.value = '';
    await openPanel();
  } catch (e) {
    const m = e.data?.error === 'no_slots' ? 'مفيش خانات متاحة على باقتك.'
      : e.data?.error === 'not_linked' ? 'الرقم لسه متربطش من صفحة الربط.' : (e.message || 'فشل التثبيت');
    status(dash, m, 'error');
  } finally {
    btn.disabled = false;
  }
}

// ─── الدفع ──────────────────────────────────────────────────────────────
const METHOD_STEPS = {
  vf_cash: ['اتصل بـ *9*22# لتفعيل الطلب', 'هيوصلك رمز متغيّر من 6 أرقام — اكتبه هنا', 'تابع الطلب حتى يتم تأكيده'],
  et_cash: ['اتصل بـ *777*3# لتفعيل الطلب', 'هيوصلك رمز متغيّر من 6 أرقام — اكتبه هنا', 'تابع الطلب حتى يتم تأكيده'],
  we_pay: ['اتصل بـ *7*5# لتفعيل الطلب', 'هيوصلك رمز متغيّر من 6 أرقام — اكتبه هنا', 'تابع الطلب حتى يتم تأكيده'],
  or_cash: ['افتح تطبيق Orange Cash', 'راجع الطلبات المعلقة', 'قبول طلب السحب', 'تابع الطلب حتى يتم تأكيده']
};


async function copyToClipboard(text, btn) {
  const val = String(text || '').trim();
  if (!val) return;
  try {
    await navigator.clipboard.writeText(val);
    if (btn) { const i = btn.querySelector('.co-copy-i'); if (i) { const old = i.textContent; i.textContent = 'تم'; setTimeout(() => { i.textContent = old; }, 1400); } }
    status($('pay-status'), 'تم النسخ', 'ok');
  } catch {
    status($('pay-status'), 'انسخ يدويًا: ' + val, 'ok');
  }
}
const fmtMoney = (n) => { const v = Number(n); return isFinite(v) ? v.toLocaleString('en-US') : String(n == null ? '' : n); };

function stopPoll() {
  if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
}

async function loadMethods() {
  if (state.methods) return state.methods;
  const r = await api('/payment/methods');
  state.methods = (r.methods || []).filter(m => m.method);
  return state.methods;
}

// صفوف قابلة للنسخ (رقم المحفظة / المرجع)
function copyRow(label, value) {
  return `<button class="co-copy" type="button" data-copy="${esc(value)}" title="اضغط للنسخ">
    <span class="co-copy-l">${esc(label)}</span>
    <b>${esc(value)}</b>
    <span class="co-copy-i">نسخ</span>
  </button>`;
}

async function openCheckout(planKey) {
  const plan = (state.data?.plans || []).find(p => p.key === planKey);
  if (!plan) return;
  state.checkoutPlan = planKey;
  state.currentRef = null;

  const box = $('checkout');
  box.hidden = false;
  $('checkout-title').textContent = `اشتراك ${plan.name}`;
  const sum = $('checkout-summary');
  if (sum) sum.innerHTML = `
    <div class="co-line"><span>الباقة</span><b>${esc(plan.name)}</b></div>
    <div class="co-line"><span>السعر</span><b>${fmtMoney(plan.price)} ج.م / ${esc(plan.days || 30)} يوم</b></div>
    <div class="co-line"><span>الأرقام</span><b>${esc(plan.slots || 3)}</b></div>`;
  status($('pay-status'), '');
  $('pay-details').hidden = true;
  $('pay-details').innerHTML = '';
  $('pay-wallet').value = '';
  $('methods').innerHTML = `<div class="empty">جاري تحميل طرق الدفع...</div>`;

  try {
    const methods = await loadMethods();
    if (!methods.length) {
      $('methods').innerHTML = `<div class="empty">تعذر تحميل طرق الدفع. حاول تاني.</div>`;
      return;
    }
    $('methods').innerHTML = methods.map((m, i) => `
      <button class="chip ${i === 0 ? 'on' : ''}" data-method="${esc(m.method)}" data-hint="${esc(m.hint || '')}" type="button">
        ${esc(m.label)}
      </button>`).join('');
    const hint = methods[0].hint || '';
    $('pay-wallet').placeholder = hint || '01xxxxxxxxx';
  } catch (e) {
    $('methods').innerHTML = `<div class="empty">${esc(e.message || 'فشل تحميل الطرق')}</div>`;
  }

  box.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function selectedMethod() {
  const on = $('methods').querySelector('.chip.on');
  return on ? on.dataset.method : '';
}

async function onCreatePayment() {
  const plan = state.checkoutPlan;
  const method = selectedMethod();
  const wallet = String($('pay-wallet').value || '').replace(/\D/g, '');
  const st = $('pay-status');
  if (!plan) return;
  if (!method) return status(st, 'اختر طريقة الدفع.', 'error');
  if (!/^01\d{9}$/.test(wallet)) return status(st, 'رقم المحفظة لازم 11 رقم ويبدأ بـ 01.', 'error');

  const btn = $('btn-pay');
  btn.disabled = true;
  btn.classList.add('loading');
  status(st, 'جاري إنشاء طلب الدفع...');
  try {
    const r = await api('/payment/create', { method: 'POST', body: JSON.stringify({ plan, method, wallet }) });
    renderPaymentInstructions(r);
    status(st, 'تم إنشاء الطلب — أكّد الدفع من هاتفك.', 'ok');
    startPoll(r.reference);
  } catch (e) {
    const map = {
      bad_plan: 'الباقة غير متاحة للشراء.',
      bad_method: 'طريقة الدفع غير متاحة.',
      bad_wallet: 'رقم المحفظة غير صحيح.',
      gateway_failed: 'تعذر إنشاء الطلب من البوابة. حاول تاني.',
      not_primary: 'جرّب تاني بعد لحظات.'
    };
    // أظهر رسالة البوابة الحقيقية حين تفشل (بدل الرسالة العامة)
    const gwMsg = (e.data?.error === 'gateway_failed' && e.data?.message) ? e.data.message : '';
    status(st, gwMsg || map[e.data?.error] || e.message || 'فشل إنشاء الطلب', 'error');
  } finally {
    btn.disabled = false;
    btn.classList.remove('loading');
  }
}

function renderPaymentInstructions(r) {
  const el = $('pay-details');
  if (!el) return;
  const steps = METHOD_STEPS[r.method] || [];
  const instr = r.approveInstruction || '';
  el.hidden = false;
  el.innerHTML = `
    <div class="pay-amt"><span>المبلغ المطلوب</span><b>${fmtMoney(r.amount)} <small>ج.م</small></b></div>
    <div class="pay-copy-wrap">
      ${copyRow('رقم المرجع (مهم)', r.reference || '—')}
    </div>
    ${steps.length ? `<div class="pay-steps"><b>خطوات الدفع:</b><ol>${steps.map(s => `<li>${esc(s)}</li>`).join('')}</ol></div>` : ''}
    ${instr ? `<div class="pay-instr">${esc(instr)}</div>` : ''}
    <button class="btn btn-primary" id="btn-approve" type="button"><span class="btn-label">أكّدت الدفع من محفظتي</span></button>
    <div id="pay-otp-wrap" hidden>
      <label class="pay-otp-l">الرمز المتغيّر من محفظتك (6 أرقام)</label>
      <div class="claim-row">
        <input id="pay-otp" type="tel" inputmode="numeric" dir="ltr" maxlength="6" placeholder="______" />
        <button class="btn btn-primary" id="btn-otp" type="button"><span class="btn-label">تأكيد الرمز</span></button>
      </div>
      <div class="tile-hint">اكتب الرمز الذي وصلك من محفظتك بعد الموافقة.</div>
    </div>
    <div class="pay-pending"><span class="pp-dot"></span> بانتظار تأكيد الدفع… <span id="pay-elapsed">00:00</span></div>`;
}

// تأكيد الدفع عبر البوابة (نفس تدفّق مِحوَر: بدون OTP → MH-4022 يطلب الرمز)
async function submitConfirm(otp) {
  const st = $('pay-status');
  const r = await api('/payment/confirm', { method: 'POST', body: JSON.stringify(otp ? { otp } : {}) });
  if (r.status === 'active') {
    stopPoll();
    status(st, 'تم تفعيل الاشتراك بنجاح', 'ok');
    $('checkout').hidden = true;
    await openPanel();
    return 'active';
  }
  if (r.status === 'need_otp') {
    const w = $('pay-otp-wrap'); if (w) w.hidden = false;
    status(st, r.message || 'اكتب الرمز المتغيّر من محفظتك.', 'ok');
    return 'need_otp';
  }
  if (r.status === 'pending') {
    status(st, 'تم — بانتظار تأكيد البوابة...', 'ok');
    startPoll(state.currentRef);
    return 'pending';
  }
  if (r.status === 'dead') {
    stopPoll();
    status(st, r.message || 'انتهت صلاحية الطلب. ابدأ من جديد.', 'error');
    $('pay-details').hidden = true;
    return 'dead';
  }
  status(st, r.message || 'فشل تأكيد الدفع.', 'error');
  return 'error';
}

async function onApprovePaid() {
  const btn = $('btn-approve'); if (btn) btn.disabled = true;
  status($('pay-status'), 'جاري التحقق من الدفع...');
  try { await submitConfirm(''); }
  catch (e) { status($('pay-status'), e.message || 'فشل تأكيد الدفع.', 'error'); }
  finally { if (btn) btn.disabled = false; }
}

async function onConfirmOtp() {
  const otp = String(($('pay-otp') || {}).value || '').replace(/\D/g, '');
  if (otp.length !== 6) return status($('pay-status'), 'اكتب الرمز المكوّن من 6 أرقام.', 'error');
  const btn = $('btn-otp'); if (btn) btn.disabled = true;
  status($('pay-status'), 'جاري تأكيد الدفع...');
  try { await submitConfirm(otp); }
  catch (e) { status($('pay-status'), e.message || 'فشل تأكيد الدفع.', 'error'); }
  finally { if (btn) btn.disabled = false; }
}

function startPoll(reference) {
  stopPoll();
  state.currentRef = reference || state.currentRef;
  const t0 = Date.now();
  let ticks = 0;
  state.pollTimer = setInterval(async () => {
    ticks++;
    const tickEl = $('pay-elapsed');
    if (tickEl) {
      const s = Math.floor((Date.now() - t0) / 1000);
      tickEl.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    }
    if (ticks > 180) { stopPoll(); return; } // ~15 دقيقة
    try {
      const r = await api('/payment/status');
      if (r.status === 'active') {
        stopPoll();
        status($('pay-status'), 'تم تفعيل الاشتراك بنجاح', 'ok');
        $('checkout').hidden = true;
        await openPanel();
      } else if (r.status === 'none') {
        stopPoll();
        status($('pay-status'), 'انتهت صلاحية طلب الدفع. ابدأ من جديد.', 'error');
      }
      // 'pending' → نبقي مؤشّر الانتظار والمؤقّت شغّالين
    } catch { }
  }, 5000);
}

// استئناف طلب دفع معلّق بعد تحديث الصفحة (المصدر = حالة السيرفر).
async function resumePendingCheckout() {
  try {
    const r = await api('/payment/status');
    if (r.status !== 'pending' || !r.plan) return;
    await openCheckout(r.plan);
    renderPaymentInstructions({ method: r.method, wallet: r.wallet, reference: r.reference, amount: r.amount });
    status($('pay-status'), 'في طلب دفع معلّق — أكّد الدفع من هاتفك.', 'ok');
    startPoll(r.reference);
  } catch { }
}

// تحميل سجل المدفوعات (فواتير)
async function loadHistory() {
  const el = $('pay-history');
  if (!el) return;
  try {
    const r = await api('/subscription/history');
    const list = Array.isArray(r.history) ? r.history : [];
    const note = $('history-note');
    if (note) note.textContent = list.length ? `${list.length} عملية` : '';
    el.innerHTML = list.length ? list.map(h => `
      <div class="hist-row">
        <span class="hist-dot"></span>
        <b>${esc(String(h.plan || '').toUpperCase())}</b>
        <span class="hist-amt">${esc(h.amount)} ج.م</span>
        <span class="hist-ref" dir="ltr">${esc(h.reference || '')}</span>
        <span class="hist-date">${fmtDate(h.at)}</span>
      </div>`).join('') : `<div class="empty">لسه مفيش عمليات دفع.</div>`;
  } catch (e) {
    el.innerHTML = `<div class="empty">${esc(e.message || 'تعذر تحميل السجل.')}</div>`;
  }
}

async function onCancelCheckout() {
  stopPoll();
  $('checkout').hidden = true;
  state.checkoutPlan = null;
  $('pay-details').hidden = true;
  try { await api('/payment/cancel', { method: 'POST', body: '{}' }); } catch { }
}

// ─── الإقلاع ────────────────────────────────────────────────────────────
(function boot() {
  document.addEventListener('click', (ev) => {
    const tg = ev.target.closest('[data-tg]');
    if (tg) return onToggle(tg);
    const del = ev.target.closest('[data-del]');
    if (del) return onDelete(del);
    const buy = ev.target.closest('[data-buy]');
    if (buy) return openCheckout(buy.dataset.buy);
    const chip = ev.target.closest('[data-method]');
    if (chip) {
      $('methods').querySelectorAll('.chip').forEach(c => c.classList.remove('on'));
      chip.classList.add('on');
      if (chip.dataset.hint) $('pay-wallet').placeholder = chip.dataset.hint;
      return;
    }
    const cp = ev.target.closest('[data-copy]');
    if (cp) return copyToClipboard(cp.dataset.copy, cp);
    if (ev.target.closest('#btn-otp')) return onConfirmOtp();
    if (ev.target.closest('#btn-approve')) return onApprovePaid();
  });
  $('btn-logout').addEventListener('click', logout);
  $('btn-claim').addEventListener('click', onClaim);
  $('btn-pay').addEventListener('click', onCreatePayment);
  $('checkout-close').addEventListener('click', onCancelCheckout);

  // نماذج الحساب + التبويبات + أكواد الاسترجاع
  $('view-login').addEventListener('submit', doLogin);
  $('view-register').addEventListener('submit', doRegister);
  $('view-recover').addEventListener('submit', doRecover);
  document.querySelectorAll('.auth-tab').forEach(t => t.addEventListener('click', () => showView(t.dataset.view)));
  // deep-link: /panel#register يفتح تبويب التسجيل مباشرة (زرار «إنشاء حساب» من الموقع)
  const hashView = String(location.hash || '').replace('#', '');
  if (['login', 'register', 'recover'].includes(hashView)) {
    showView(hashView);
    if (hashView === 'register') setTimeout(() => $('rg-email')?.focus(), 50);
  }
  const copyBtn = $('codes-copy');
  if (copyBtn) copyBtn.addEventListener('click', async () => {
    const txt = Array.from($('codes-list').querySelectorAll('code')).map(c => c.textContent).join('\n');
    try { await navigator.clipboard.writeText(txt); copyBtn.textContent = 'تم النسخ'; }
    catch { copyBtn.textContent = 'انسخ يدويًا'; }
  });
  $('codes-done').addEventListener('click', () => {
    $('codes-box').hidden = true;
    openPanel().catch(() => { resetGateUI(); });
  });

  // مراقبة ظهور زرار تيليجرام: نشيل الهيكل المؤقت، ولو مش ظهر → بديل واضح
  let widgetSeen = false;
  const watchWidget = setInterval(() => {
    if (!$('tg-widget').querySelector('iframe')) return;
    widgetSeen = true;
    clearInterval(watchWidget);
    const sk = document.getElementById('tg-skeleton');
    if (sk) sk.remove();
    $('tg-widget').hidden = false;
    $('gate-fallback').hidden = true;
  }, 400);
  setTimeout(() => {
    if (widgetSeen) return;
    const sk = document.getElementById('tg-skeleton');
    if (sk) sk.remove();
    if (!$('gate').hidden) {
      $('tg-widget').hidden = true;
      $('gate-fallback').hidden = false;
    }
  }, 4500);

  // الجلسة بقت كوكي HttpOnly على السيرفر — بنحاول /me على طول: لو الكوكي صالحة
  // نفتح اللوحة، ولو لأ نرجّع لبوابة الدخول. بنحتفظ بتوكن تلجرام القديم لو موجود.
  state.token = loadLegacyToken();
  $('gate').hidden = true;
  $('panel').hidden = true;
  $('boot').hidden = false;
  openPanel().catch((e) => {
    if (e && e.code === 401) return; // handleUnauthorized عرض البوابة بالفعل
    showGate('تعذر الاتصال بالسيرفر. حدّث الصفحة وحاول تاني.');
  });
})();