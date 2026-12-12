// Minimal service worker so Chrome treats CodeWorks as an installable app. It caches nothing:
// CodeWorks is live data, and a stale cached build would be worse than none.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// Android "Share → CodeWorks" (manifest share_target): park the shared files, of any type (screenshots, PDFs,
// recordings…), in a cache under their own names and open the phone page, which picks them up once it is signed in.
// Files still waiting from an earlier share (one made while signed out) are kept, up to 10 waiting in all: as many as
// one send takes. Everything else goes straight to the network as before.
const MAX_WAITING = 10;
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'POST' || url.origin !== self.location.origin || url.pathname !== '/share-target') return;
  e.respondWith((async () => {
    const form = await e.request.formData();
    const cache = await caches.open('cw-share');
    let waiting = (await cache.keys()).length;
    let added = 0;
    for (const f of form.getAll('files')) {
      if (!(f instanceof File)) continue;
      if (waiting >= MAX_WAITING) break;
      // A key of its own, so a later share never replaces a file still waiting. The cache keeps them in this order.
      await cache.put(`/shared/${crypto.randomUUID()}`, new Response(f, {
        headers: { 'content-type': f.type || 'application/octet-stream', 'x-name': encodeURIComponent(f.name || 'shared') },
      }));
      added++;
      waiting++;
    }
    return Response.redirect(`/phone.html?shared=${added}`, 303);
  })());
});
