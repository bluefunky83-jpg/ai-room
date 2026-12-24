/* AI 단톡방 서비스 워커 — 정적 자산 Network-First(오프라인일 때만 캐시 fallback).
   새 버전은 CACHE 이름을 올리면 대기 없이 바로 활성화된다(skipWaiting + clients.claim). */
const CACHE = 'ai-room-v1.2.3';
const ASSETS = [
  './',
  './index.html',
  './css/style.css',
  './js/app.js',
  './js/store.js',
  './js/api.js',
  './manifest.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './backend/Code.gs',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function offlineResponse() {
  return new Response('오프라인 상태예요. 연결한 뒤 새로고침해 주세요.', {
    status: 503,
    statusText: 'Offline',
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

function saveCopy(cacheKey, res) {
  if (res && res.ok) {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(cacheKey, copy)).catch(() => {});
  }
  return res;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // 외부(API·Apps Script) 요청은 캐시하지 않는다.
  if (url.origin !== location.origin) return;

  if (req.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('/index.html')) {
    // 화면 문서: 네트워크 우선. HTTP 캐시를 건너뛰고(no-cache) 서버에 최신 여부를 묻는다.
    event.respondWith(
      fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' })
        .then((res) => saveCopy('./index.html', res))
        .catch(() => caches.match('./index.html').then((hit) => hit || caches.match(req)).then((hit) => hit || offlineResponse()))
    );
    return;
  }

  // 정적 파일: Network-First — 네트워크 성공 시 캐시를 갱신하고 반환, 오프라인/실패 시에만 캐시 fallback.
  event.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then((res) => saveCopy(req, res))
      .catch(() => caches.match(req).then((hit) => hit || offlineResponse()))
  );
});
