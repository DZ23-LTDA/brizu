// DZ23 — Web Push handler. Imported pelo Workbox-generated /sw.js via `importScripts`.
// Mantenha leve: este arquivo NÃO é processado pelo Vite (vai cru pro navegador).

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { title: "DZ23 Barber", body: event.data ? event.data.text() : "" };
  }

  const title = payload.title || "DZ23 Barber";
  const options = {
    body: payload.body || "",
    icon: payload.icon || "/brand/icon-192.png",
    badge: payload.badge || "/brand/icon-192.png",
    image: payload.image,
    tag: payload.tag,
    renotify: Boolean(payload.tag),
    data: {
      url: payload.url || "/admin",
      ...(payload.data || {}),
    },
    actions: payload.actions || [],
    requireInteraction: payload.requireInteraction === true,
    silent: payload.silent === true,
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/admin";
  event.waitUntil(
    (async () => {
      const allClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of allClients) {
        try {
          const u = new URL(client.url);
          if (u.origin === self.location.origin) {
            await client.focus();
            await client.navigate(url);
            return;
          }
        } catch {
          /* ignore */
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});

self.addEventListener("pushsubscriptionchange", (event) => {
  // Best-effort: notifica o app na próxima abertura para re-subscribe.
  // (Re-subscribe real exige VAPID public key — feito no client.)
  event.waitUntil(
    (async () => {
      const allClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of allClients) {
        client.postMessage({ type: "push:resubscribe" });
      }
    })(),
  );
});
