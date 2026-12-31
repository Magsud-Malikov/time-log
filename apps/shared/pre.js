// Runs before the app's own script: inside the native apps there is no service worker or web push.
try { delete Navigator.prototype.serviceWorker; } catch {}
