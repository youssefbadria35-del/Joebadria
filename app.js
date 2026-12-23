const numberInput = document.getElementById('number');
const generateBtn = document.getElementById('generate');
const statusBox = document.getElementById('status');
const resultBox = document.getElementById('result');
const codeText = document.getElementById('code-text');
const codeBtn = document.getElementById('code');
const btnLabel = generateBtn.querySelector('.btn-label');
let currentSessionId = null;
let cooldownTimer = null;

const CODE_TTL_MS = 2 * 60 * 1000;   // صلاحية كود واتساب الفعلية

function showStatus(message, type) {
  statusBox.hidden = false;
  statusBox.className = 'status' + (type ? ' ' + type : '');
  statusBox.textContent = message;
}

function hideResult() {
  resultBox.hidden = true;
  codeText.textContent = '';
}

// ─── تطبيع الرقم ────────────────────────────────────────────────────────
// واتساب يولّد الكود للرقم اللي بيوصله حرفيًا: أي صفر زيادة = كود لرقم تاني
// والمستخدم يشوف «تعذر ربط الجهاز» على رقمه الصحيح.
//   00 20...                → 20...
//   010/011/012/015 + 8 (مصر) → 20 + الباقي
function normalizeNumber(input) {
  let n = String(input || '').replace(/\D/g, '');
  if (!n) return '';
  if (n.startsWith('00')) n = n.slice(2);
  if (n.startsWith('0')) {
    const rest = n.replace(/^0+/, '');
    if (rest.length === 10 && /^1[0125]/.test(rest)) n = '20' + rest;
    else return '';
  }
  if (n.length < 8 || n.length > 16) return '';
  return n;
}

function minutes(retryAfterMs) {
  return Math.max(1, Math.ceil(Number(retryAfterMs || 0) / 60000));
}

function errorMessage(data) {
  const mins = minutes(data.retryAfterMs);

  switch (data.error) {
    case 'rate_limited':
      return `طلبات كتير على الرقم ده. استنى ${mins} دقيقة وحاول تاني.`;
    case 'cooldown':
      return data.retryAfterMs
        ? `واتساب أزال جهاز الرقم ده قريب. استنى ${mins} دقيقة قبل إعادة الربط.`
        : 'واتساب أزال جهاز الرقم ده قريب. استنى شوية قبل إعادة الربط.';
    case 'already_linked':
      return 'الرقم ده مربوط بالفعل في جلسة تانية. شيل الربط القديم من واتساب ← الأجهزة المرتبطة الأول.';
    case 'on_paid_plan':
      return data.message || 'الرقم ده مربوط على باقة مدفوعة. اربطه من بوت تيليجرام بتاعك.';
    case 'busy':
      return 'الضغط عالي دلوقتي على توليد الأكواد. جرّب بعد دقيقة.';
    case 'number_required':
      return 'اكتب الرقم بكود الدولة بدون صفر في الأول. مثال: 201050977255';
    default:
      return data.message || 'فشل توليد الكود. جرّب بعد قليل.';
  }
}

async function copyCode() {
  const code = codeText.textContent.trim();
  if (!code) return;
  try { await navigator.clipboard.writeText(code); showStatus('تم نسخ الكود', 'ok'); }
  catch { showStatus('انسخ الكود يدويًا من المربع.', 'ok'); }
}

codeBtn.addEventListener('click', copyCode);

// ─── قفل الزرار مدة صلاحية الكود ────────────────────────────────────────
// أي طلب جديد بيبطل الكود اللي قبله عند واتساب. القفل ده بيمنع المستخدم
// يطلب كود تاني وهو لسه بيدخل الأول — وهو أكبر سبب لرسالة «الكود خطأ».
function startCooldown(ms = CODE_TTL_MS) {
  const until = Date.now() + ms;
  if (cooldownTimer) clearInterval(cooldownTimer);
  generateBtn.disabled = true;
  generateBtn.classList.add('waiting');

  const tick = () => {
    const left = until - Date.now();
    if (left <= 0) {
      clearInterval(cooldownTimer);
      cooldownTimer = null;
      generateBtn.disabled = false;
      generateBtn.classList.remove('waiting');
      btnLabel.textContent = 'توليد كود جديد';
      return;
    }
    const s = Math.ceil(left / 1000);
    btnLabel.textContent = `الكود شغال — ${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };
  tick();
  cooldownTimer = setInterval(tick, 1000);
}

async function pollStatus(sessionId) {
  for (let i = 0; i < 90; i++) {
    if (currentSessionId !== sessionId) return;
    await new Promise(r => setTimeout(r, 3000));
    try {
      const res = await fetch('/api/web-pair/status/' + encodeURIComponent(sessionId), { cache: 'no-store' });
      const data = await res.json();
      if (data.status === 'connected') {
        clearInterval(cooldownTimer);
        cooldownTimer = null;
        generateBtn.disabled = false;
        generateBtn.classList.remove('waiting');
        btnLabel.textContent = 'توليد كود جديد';
        showStatus('تم الربط بنجاح. افتح واتساب واكتب .اوامر', 'ok');
        return;
      }
    } catch {}
  }
}

generateBtn.addEventListener('click', async () => {
  if (cooldownTimer) return;
  hideResult();
  currentSessionId = null;

  const number = normalizeNumber(numberInput.value);
  if (!number) {
    return showStatus('اكتب الرقم بكود الدولة بدون صفر في الأول. مثال: 201050977255', 'error');
  }
  // نعرض الرقم بعد التصحيح — المستخدم يشوف الكود تبع أنهي رقم بالظبط
  if (numberInput.value.trim() !== number) numberInput.value = number;

  generateBtn.disabled = true;
  generateBtn.classList.add('loading');
  showStatus('جاري توليد كود الربط...');

  try {
    const res = await fetch('/api/web-pair/code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ number })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      generateBtn.classList.remove('loading');
      generateBtn.disabled = false;
      return showStatus(errorMessage(data), 'error');
    }

    // الرقم مربوط بالفعل — السيرفر شغّل الجلسة الموجودة بدل توليد جهاز جديد
    if (data.alreadyLinked) {
      currentSessionId = data.sessionId;
      generateBtn.classList.remove('loading');
      generateBtn.disabled = false;
      showStatus('الرقم ده مربوط بالفعل وشغال. ابعت .اوامر للبوت على واتساب.', 'ok');
      pollStatus(data.sessionId);
      return;
    }

    currentSessionId = data.sessionId;
    codeText.textContent = data.code;
    resultBox.hidden = false;
    generateBtn.classList.remove('loading');
    showStatus(`الكود جاهز للرقم ${number} وصلاحيته دقيقتين. اضغط عليه لنسخه.`, 'ok');
    copyCode().catch(() => {});
    startCooldown();
    pollStatus(data.sessionId);
  } catch {
    generateBtn.classList.remove('loading');
    generateBtn.disabled = false;
    showStatus('فشل الاتصال بالسيرفر. جرّب بعد قليل.', 'error');
  }
});

// ─── الأسعار (صفحة الهبوط) ───────────────────────────────────────────────
// تُجلب من الخدمة حتى لا تتعارض مع تعديل الباقات؛ مع بديل احتياطي لو تعذّر.
(function loadPricing() {
  const grid = document.getElementById('pricing-grid');
  if (!grid) return;

  const FALLBACK = {
    freePlan: { name: 'Free', maxSlots: 1, dailyQuota: 50 },
    plans: [{ key: 'basic', name: 'Basic', price: 50, slots: 3, days: 30 }]
  };

  const paidCard = (p, featured) => `
    <div class="price-card anim-fade ${featured ? 'featured' : ''}">
      ${featured ? '<span class="p-badge">الأكثر طلبًا</span>' : ''}
      <div class="p-name">${p.name}</div>
      <div class="p-price">${p.price}<small> ج.م / ${p.days || 30} يوم</small></div>
      <ul>
        <li>${p.slots || 3} أرقام واتساب</li>
        <li>أوامر بلا حدود</li>
        <li>صور وفيديو وأغاني بسقوف أعلى</li>
        <li>دعم فني</li>
      </ul>
      <a href="/panel" class="btn btn-primary">اشترك الآن</a>
    </div>`;

  const freeCard = (free) => `
    <div class="price-card anim-fade">
      <div class="p-name">${free.name || 'Free'}</div>
      <div class="p-price">مجانًا</div>
      <ul>
        <li>${free.maxSlots ?? free.slots ?? 1} رقم واتساب</li>
        <li>${free.dailyQuota ?? 50} أمر / يوم</li>
        <li>توليد صور وفيديو وأغاني (حصص يومية)</li>
      </ul>
      <a href="/panel" class="btn btn-ghost">ابدأ مجانًا</a>
    </div>`;

  const render = (d) => {
    const free = d.freePlan || FALLBACK.freePlan;
    const paid = (Array.isArray(d.plans) && d.plans.length) ? d.plans : FALLBACK.plans;
    grid.innerHTML = freeCard(free) + paid.map((p, i) => paidCard(p, i === 0)).join('');
  };

  fetch('/api/panel/plans', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : Promise.reject()))
    .then((d) => render(d))
    .catch(() => render(FALLBACK));
})();

// ─── scroll reveal (مُزال: كان يخفي أقسام كاملة لو الـIO ماشتغلش) ─────────