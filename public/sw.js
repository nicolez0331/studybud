// StudyBud service worker. Kept small on purpose: it only makes the app installable
// and lets a notification click bring StudyBud to the front. No offline caching,
// so a new version is always picked up on reload.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const url = event.notification.data?.url || '/';
      const same = list.find((c) => new URL(c.url).pathname === url);
      return same ? same.focus() : self.clients.openWindow(url);
    }),
  );
});
