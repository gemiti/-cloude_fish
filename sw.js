const CACHE_NAME = 'klev-shell-v1'; // менять больше не нужно — см. стратегию ниже
const SHELL_FILES = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];
const EXTERNAL_FILES = [
  'https://cdn.jsdelivr.net/npm/suncalc@1.9.0/suncalc.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      // первичное наполнение кэша, чтобы офлайн работал сразу после первого визита
      await cache.addAll(SHELL_FILES).catch((e) => console.warn('shell cache failed', e));
      await Promise.all(
        EXTERNAL_FILES.map((url) =>
          fetch(url, { mode: 'cors' }).then((res) => cache.put(url, res)).catch(() => {})
        )
      );
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  self.clients.claim();
});

/*
 * Стратегия: stale-while-revalidate для ВСЕХ запросов (и оболочки, и API).
 * — Есть кэш → отдаём его сразу (быстро, работает офлайн).
 * — Параллельно всегда идём в сеть и обновляем кэш свежим ответом.
 * — Следующий заход уже получит обновлённую версию — без смены CACHE_NAME
 *   и без пересборки sw.js вручную при каждой правке app.js/style.css.
 * Компромисс: на первый показ после правки пользователь ещё видит старую
 * версию (кэш успевает обновиться в фоне), а актуальную увидит при
 * следующем открытии/обновлении страницы. Для мгновенного обновления
 * "прямо сейчас" всё равно нужен hard-refresh — это ограничение SW вообще,
 * не только этой стратегии.
 */
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(event.request);
      const networkFetch = fetch(event.request)
        .then((res) => {
          if (res && res.status === 200) cache.put(event.request, res.clone());
          return res;
        })
        .catch(() => null);

      // если есть кэш — отдаём мгновенно, сеть обновит кэш в фоне
      if (cached) { networkFetch; return cached; }
      // иначе ждём сеть; если и она недоступна — отдаём то, что есть (может быть null)
      const fromNetwork = await networkFetch;
      return fromNetwork || cached;
    })
  );
});
