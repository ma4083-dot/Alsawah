// ═══════════════════════════════════════════════════
//  Service Worker — Alsawah Lab
//  v9 — ملفات المحرك pzw-* (Cache First من STATIC_CACHE)
//  v8 — فتح فوري من الكاش + فصل كاش المكتبات والخطوط + دعم manifest/أيقونات PNG
// ═══════════════════════════════════════════════════
//
//  الفكرة:
//   • index.html (صفحة التطبيق)  → يفتح فوراً من الكاش (CACHE_NAME)، والشبكة تحدّث
//     النسخة في الخلفية للفتحة الجاية. تنبيه "إصدار جديد" بيظهر من فحص APP_VERSION في index.html.
//     أول مرة (مفيش كاش): Network-First مع مهلة 4 ثواني.
//   • الخطوط والمكتبات (Google Fonts / Chart.js / SheetJS) → كاش منفصل (STATIC_CACHE)
//     Cache-First عشان تحديث التطبيق ما يجبرش المستخدم يعيد تحميل الخطوط والمكتبات.
//   • manifest.json وأيقونات PNG → تُخزَّن مع التطبيق (CACHE_NAME) للعمل أوفلاين.
//   • Firebase و GitHub وأي موقع خارجي آخر → الـ SW ما يتدخلش خالص.
//   • Google Apps Script → شبكة فقط، ولو أوفلاين يرجّع {status:'offline'}.
//
//  ← غيّر رقم CACHE_NAME عند الحاجة لمسح كاش التطبيق القديم فقط (كاش المكتبات والخطوط يظل محفوظاً).
//    لا تغيّر STATIC_CACHE إلا لو بدّلت إصدار الخطوط أو المكتبات الخارجية.
const CACHE_NAME   = 'alsawah-v8';
const STATIC_CACHE = 'alsawah-static-v1';
const NAV_TIMEOUT  = 4000; // مللي ثانية قبل ما نرجع للكاش لو الشبكة بطيئة

const CDN_HOSTS = [
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'cdnjs.cloudflare.com'
];

// مكتبات لازم تتخزن وقت التثبيت حتى لو بتتحمّل عند الطلب أو من داخل JS
const EXTRA_PRECACHE = [
  'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.0/chart.umd.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'
];

// ─── المسارات: تعمل على أي مسار GitHub Pages ───
const SW_BASE    = self.location.href.replace(/\/sw\.js(\?.*)?$/, '/');
const SW_PATH    = new URL(SW_BASE).pathname;
const INDEX_URL  = SW_BASE + 'index.html';
const APP_ASSETS = [
  SW_BASE + 'manifest.json',
  SW_BASE + 'icon-192.png',
  SW_BASE + 'icon-512.png',
  SW_BASE + 'icon-maskable-512.png'
];

// ملفات محرك الحساب: الاسم فيه رقم الإصدار، فالملف المتخزن مايتغيرش
const ENGINE_RE    = /\/pzw-[\w.-]+\.(js|wasm|dat)$/;
const ENGINE_FILES = ['pzw-1.js', 'pzw-1.wasm', 'pzw-1.dat'].map(f => SW_BASE + f);

// ─── أدوات مساعدة ───
const keep = (e, p) => { try { e.waitUntil(p); } catch (_) {} };

function isGoogleApi(host) {
  if (host === 'fonts.googleapis.com') return false;
  return host === 'script.google.com' ||
         host === 'script.googleusercontent.com' ||
         host === 'googleapis.com' ||
         host.endsWith('.googleapis.com');
}

function isAppShell(url) {
  return url.pathname === SW_PATH || url.pathname === SW_PATH + 'index.html';
}

// نسخة نظيفة من الرد (المتصفح يرفض ردود Redirect في طلبات التنقل)
async function clean(res) {
  if (!res.redirected) return res;
  const body = await res.clone().blob();
  return new Response(body, { status: 200, statusText: 'OK', headers: res.headers });
}

async function cachePut(cache, url) {
  try {
    const res = await fetch(new Request(url, { mode: 'cors', credentials: 'omit' }));
    if (res.ok) { await cache.put(url, res.clone()); return res; }
  } catch (_) {}
  return null;
}

// خطوط جوجل: نخزّن ملفات العربي واللاتيني فقط وقت التثبيت (الباقي يتخزن عند أول استخدام)
async function cacheFontFiles(cache, css) {
  const want = new Set(['arabic', 'latin', 'latin-ext']);
  const re = /\/\*\s*([\w-]+)\s*\*\/\s*@font-face\s*\{[^}]*?url\(['"]?(https:[^)'"]+)/g;
  const files = new Set();
  let m;
  while ((m = re.exec(css))) if (want.has(m[1])) files.add(m[2]);
  await Promise.allSettled([...files].slice(0, 80).map(u => cachePut(cache, u)));
}

// ─── INSTALL ─────────────────────────────────────
async function precache() {
  const shellCache  = await caches.open(CACHE_NAME);
  const staticCache = await caches.open(STATIC_CACHE);
  let html = '';

  // 1) index.html — نتخطى كاش المتصفح (GitHub Pages بيحفظه 10 دقائق) لضمان أحدث نسخة
  try {
    const res = await fetch(INDEX_URL, { cache: 'reload' });
    if (res.ok) { html = await res.clone().text(); await shellCache.put(INDEX_URL, res); }
  } catch (_) {
    console.warn('[SW] تعذّر جلب index.html وقت التثبيت');
  }

  // 2) ملفات PWA المحلية (اختياري — لو مش مرفوعة لسه يتخطاها بدون كسر التثبيت)
  await Promise.allSettled(APP_ASSETS.map(async u => {
    try {
      const res = await fetch(u, { cache: 'no-cache', credentials: 'same-origin' });
      if (res.ok && res.type === 'basic') await shellCache.put(u, res);
    } catch (_) {}
  }));

  // ملفات المحرك (لو لسه مش مرفوعة يتخطاها)
  await Promise.allSettled(ENGINE_FILES.map(async u => {
    if (await staticCache.match(u)) return;
    const res = await fetch(u, { cache: 'no-cache' });
    if (res.ok) await staticCache.put(u, res);
  }));

  // 3) الخطوط والمكتبات الخارجية في كاش مستقل (STATIC_CACHE)
  const found = new Set(EXTRA_PRECACHE);
  const re = /https:\/\/(?:fonts\.googleapis\.com|cdnjs\.cloudflare\.com)[^"'\s<>)`\\]+/g;
  (html.match(re) || []).forEach(u => {
    u = u.replace(/&amp;/g, '&');
    if (!u.includes('${')) found.add(u);
  });

  await Promise.allSettled([...found].slice(0, 20).map(async u => {
    // لو محفوظة مسبقاً في STATIC_CACHE لا نعيد تنزيلها
    const existing = await staticCache.match(u, { ignoreVary: true });
    if (existing) return;
    const res = await cachePut(staticCache, u);
    if (res && u.startsWith('https://fonts.googleapis.com/')) {
      await cacheFontFiles(staticCache, await res.clone().text());
    }
  }));
}

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(precache());
});

// ─── ACTIVATE: احذف الكاشات القديمة فقط (اترك STATIC_CACHE محفوظاً) ───
async function cleanup() {
  const keys       = await caches.keys();
  const olds       = keys.filter(k => k !== CACHE_NAME && k !== STATIC_CACHE);
  const shellCache = await caches.open(CACHE_NAME);

  // أمان: لو التثبيت اتم بدون index.html (مفيش نت وقتها) ننقل النسخة القديمة بدل ما نسيب التطبيق بدون أوفلاين
  if (!(await shellCache.match(INDEX_URL))) {
    for (const k of olds) {
      const old = await caches.open(k);
      const hit = await old.match(INDEX_URL);
      if (hit) { await shellCache.put(INDEX_URL, hit); break; }
    }
  }
  await Promise.all(olds.map(k => caches.delete(k)));
  await self.clients.claim();
}

self.addEventListener('activate', e => e.waitUntil(cleanup()));

// ─── رسائل من الصفحة ─────────────────────────────
self.addEventListener('message', e => {
  const t = e.data && e.data.type;
  if (t === 'SKIP_WAITING') self.skipWaiting();
  if (t === 'GET_VERSION' && e.source) {
    e.source.postMessage({ type: 'SW_VERSION', cache: CACHE_NAME, staticCache: STATIC_CACHE });
  }
  if (t === 'CLEAR_SHELL_CACHE') {
    keep(e, caches.delete(CACHE_NAME));
  }
});

// ─── FETCH ───────────────────────────────────────
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  if (req.headers.has('range')) return;

  const url  = new URL(req.url);
  const host = url.hostname;

  // 1) Google Apps Script / APIs — شبكة فقط (لا كاش أبداً)
  if (isGoogleApi(host)) {
    e.respondWith(
      fetch(req).catch(() =>
        new Response(JSON.stringify({ status: 'offline' }), {
          headers: { 'Content-Type': 'application/json' }
        })
      )
    );
    return;
  }

  // 2) الخطوط والمكتبات — Cache First من STATIC_CACHE
  if (CDN_HOSTS.includes(host)) {
    e.respondWith(cdnCacheFirst(e, req));
    return;
  }

  // 3) أي موقع خارجي تاني (Firebase, GitHub …) — مفيش تدخل
  if (url.origin !== self.location.origin) return;

  // 3b) طلبات فحص الإصدار / التحقق قبل التحديث — شبكة فقط بدون تخزين في الكاش
  if (url.searchParams.has('_t') || url.searchParams.has('_vcheck') || req.cache === 'no-store') {
    return;
  }

  // ملفات المحرك — Cache First
  if (ENGINE_RE.test(url.pathname)) {
    e.respondWith(engineCacheFirst(e, req));
    return;
  }

  // 4) صفحات التطبيق — فتح فوري من الكاش + تحديث في الخلفية
  if (req.mode === 'navigate') {
    e.respondWith(handleNavigation(e, req, url));
    return;
  }

  // 5) باقي ملفات نفس الموقع (manifest, أيقونات…) — Stale While Revalidate
  e.respondWith(staleWhileRevalidate(e, req));
});

async function cdnCacheFirst(e, req) {
  const cache = await caches.open(STATIC_CACHE);
  const hit = await cache.match(req.url, { ignoreVary: true });
  if (hit) return hit;
  try {
    const res = await fetch(new Request(req.url, { mode: 'cors', credentials: 'omit' }));
    if (res.ok) keep(e, cache.put(req.url, res.clone()));
    return res;
  } catch (_) {
    try { return await fetch(req); }
    catch (__) { return new Response('', { status: 503 }); }
  }
}

async function engineCacheFirst(e, req) {
  const cache = await caches.open(STATIC_CACHE);
  const hit = await cache.match(req.url, { ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) keep(e, cache.put(req.url, res.clone()));
  return res;
}

async function handleNavigation(e, req, url) {
  const cache = await caches.open(CACHE_NAME);
  const shell = isAppShell(url);
  const key   = shell ? INDEX_URL : req.url;

  // دايماً نسأل الشبكة (no-cache = تحقق سريع من السيرفر، مش من كاش المتصفح)
  const net = fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' })
    .then(async res => {
      if (res && res.ok) {
        const fresh = await clean(res);
        keep(e, cache.put(key, fresh.clone()));
        return fresh;
      }
      return null;
    })
    .catch(() => null);
  keep(e, net);

  // فتح فوري: لو فيه نسخة محفوظة نرجّعها على طول (الشبكة بتحدّث الكاش في الخلفية)
  if (shell) {
    const hit = await cache.match(key) || await cache.match(INDEX_URL);
    if (hit) return hit;
  }

  // لو الشبكة ردت بسرعة نستخدمها، غير كده نرجع للكاش والشبكة تكمل تحدّث في الخلفية
  const timer = new Promise(r => setTimeout(() => r(null), NAV_TIMEOUT));
  const first = await Promise.race([net, timer]);
  if (first) return first;

  const cached = await cache.match(key) || await cache.match(INDEX_URL);
  if (cached) return cached;

  // مفيش كاش: نستنى الشبكة لو لسه شغالة
  const late = await net;
  if (late) return late;

  return new Response(
    '<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<body dir="rtl" style="font-family:sans-serif;text-align:center;padding:48px 16px">' +
    '<h3>التطبيق غير متاح أوفلاين</h3><p>افتحه مرة واحدة أونلاين أولاً ليتم تخزينه على الجهاز.</p></body>',
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  );
}

async function staleWhileRevalidate(e, req) {
  const cache  = await caches.open(CACHE_NAME);
  const cached = await cache.match(req);

  const net = fetch(req)
    .then(res => {
      if (res && res.ok && res.type === 'basic') keep(e, cache.put(req, res.clone()));
      return res;
    })
    .catch(() => null);
  keep(e, net);

  if (cached) return cached;
  const res = await net;
  return res || new Response('', { status: 504, statusText: 'offline' });
}
