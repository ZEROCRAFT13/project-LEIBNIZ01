// スマホへの知らせ（Web プッシュ）の受け口。知らせは題名だけで、押すとその画面を開く
self.addEventListener("push", (event) => {
  let data = { title: "ZERO-BIT", body: "", url: "/" };
  try {
    data = { ...data, ...event.data.json() };
  } catch {
    // 読めないときは既定の文で出す
  }
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      data: { url: data.url },
      tag: "zerobit-urgent",
      renotify: true,
      requireInteraction: true,
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) if (c.url === url && "focus" in c) return c.focus();
      return self.clients.openWindow(url);
    }),
  );
});
