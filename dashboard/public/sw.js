// Phone pings: shows the harness's web push notifications, and opens the app when you tap one.
self.addEventListener('push', (event) => {
  let d = { title: 'Harness', body: '', url: '/' }
  try { d = { ...d, ...event.data.json() } } catch { /* plain text or empty */ }
  event.waitUntil(self.registration.showNotification(d.title, { body: d.body, icon: '/icon-180.png', data: { url: d.url } }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = event.notification.data?.url || '/'
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      for (const w of wins) if ('focus' in w) return w.focus()
      return self.clients.openWindow(url)
    }),
  )
})
