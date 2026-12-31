# Time Log

A tiny offline time logger. Type what you are doing, press Enter, and it records the time. Installable on Android and Windows as a web app. Data stays on the device; export to CSV or JSON.

## Windows and Android apps

`apps/` wraps this same page, unchanged, in two small native apps. `apps/shared/build-web.mjs` copies `index.html` and adds hooks, so the web version is not affected.

- **Windows** (`apps/windows`, Tauri): tray icon, a global shortcut (Ctrl+Alt+L) that opens a quick box, and check-ins in the corner of the screen.
- **Android** (`apps/android`, plain Java): home screen widget with quick buttons, a quick box, and check-ins set as alarms on the phone.

Every push to a `claude/` branch builds and tests both against a mock server (`apps/test`), never the real log. The builds land in the `apps-preview` pre-release. The Android build there is unsigned: it is signed outside this public repository, always with the same key, or phones refuse the update.
