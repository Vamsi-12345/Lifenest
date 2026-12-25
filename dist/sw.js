// Firebase Cloud Messaging background support for LifeNest PWA.
// Keep this service worker at the site root so it controls the whole app.
importScripts('https://www.gstatic.com/firebasejs/13.5.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/13.5.1/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: "AIzaSyCS47qA5Fhjlqm2rhdCq_qVLCIsqlyHntA",
  authDomain: "lifenest-dcb75.firebaseapp.com",
  projectId: "lifenest-dcb75",
  storageBucket: "lifenest-dcb75.firebasestorage.app",
  messagingSenderId: "313969528177",
  appId: "1:313969528177:web:b157a9de1aff35f767bad0"
});

const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  // FCM automatically displays messages containing a notification payload.
  // Only create a notification here for data-only messages to avoid duplicates.
  if (payload.notification) return;

  const title = payload.data?.title || 'LifeNest Reminder';
  const options = {
    body: payload.data?.body || 'You have a reminder.',
    icon: '/lifenest-192.png',
    badge: '/lifenest-192.png',
    data: { url: payload.data?.url || '/' },
    tag: payload.data?.tag || 'lifenest-reminder'
  };
  return self.registration.showNotification(title, options);
});

const CACHE_NAME = 'lifenest-shell-v2';
const APP_SHELL = ['/'];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL).catch(() => undefined))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const targetUrl = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
      for (const client of clients) {
        if ('focus' in client) {
          client.navigate(targetUrl);
          return client.focus();
        }
      }
      return self.clients.openWindow(targetUrl);
    })
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).then(response => {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put('/', copy));
        return response;
      }).catch(() => caches.match('/') )
    );
  }
});
