# Field Notes — an offline-first notebook as a progressive web app

An installable notes app that keeps everything on the device: notes in IndexedDB, the interface in a
service-worker cache. Turn the network off and it still opens, still edits and still saves.

**Live demo:** https://mohamed-esmat-soliman.github.io/field-notes/

Open it, then use the Install button (or the browser menu) to add it to your home screen and launch it
without a browser bar.

## What it does

**Notes that belong to the device.** Create, edit, pin, search, tag and delete notes. Every keystroke
is written to IndexedDB after a 350 ms debounce, so a crash or a closed tab loses at most a few
characters, and there is no account, no sync and no server.

**Works offline, by design.** A service worker precaches the app shell on install. The notes were
never on the network to begin with, so with the connection off the app opens, lists and edits notes
exactly as it does online. A dot in the header shows the current connection state, and the app keeps
working when it is red.

**Installable.** A web app manifest with a name, icons (including a maskable one), theme colour and
`display: standalone` makes it installable on Android and desktop Chrome, and the app listens for
`beforeinstallprompt` to offer its own Install button.

**Honest updates.** A new deployment does not swap the app under the reader. The new worker waits, the
page shows "A new version is ready", and the reload only happens when the reader taps Reload.

**Real storage handling.** The footer shows how much space the app is using from
`navigator.storage.estimate()`, and on first run the app asks for persistent storage so the browser
does not evict notes under pressure.

**Your data is yours.** Export writes every note to a JSON file; import merges a file back. Delete
shows an Undo action instead of an "are you sure" dialog.

## How to run it

```bash
python3 -m http.server 8000
# then open http://localhost:8000/
```

Service workers need a secure context: `localhost` counts, a plain `http://` LAN address does not.
The GitHub Pages link above is HTTPS, so installation and offline mode work there too.

To see offline mode: load the page once, then stop the server (or switch the network off in DevTools)
and reload. The app still opens.

## Technical decisions

**IndexedDB, not localStorage.** Notes are objects with tags and timestamps, and localStorage only
stores strings with a synchronous API that blocks the main thread. IndexedDB gives an object store, an
index on `updatedAt` for ordering, and transactions, which is what an editor needs. `db.js` is a thin
promise wrapper: about seventy lines, no library.

**The database is the source of truth.** The UI never holds the only copy of an edit. Typing updates
the in-memory note and schedules a write; every render rebuilds from the note objects that came out of
IndexedDB. That is why reloading mid-sentence does not lose the sentence.

**A cache-first shell, because there is no data to fetch.** With no server API, the only network
request is for the shell itself, so serving it from cache first is both faster and correct. Static
assets use stale-while-revalidate so a deploy is picked up on the next load without a blank screen
today.

**Updates wait for a human.** `skipWaiting()` on install is the common shortcut and it is the wrong
one for an editor: it can swap the JavaScript under an open tab. The worker here waits, the page
offers a Reload button, and only that message calls `skipWaiting()`.

**One layout, two behaviours.** The same markup is a two-pane app on a wide screen and a single pane
on a phone, switched by a `is-editing` class on `<body>`. No separate mobile page, no router.

**No framework.** The whole app is four files and no dependencies, which keeps the shell small enough
to precache in one request and makes the offline behaviour easy to reason about.

## What was hard

- **Making the cache version explicit.** A service worker only updates when its own bytes change, so
  editing `styles.css` alone leaves installed copies on the old cache forever. The fix is the
  `VERSION` constant at the top of `sw.js`, which has to be bumped with any shell change; it is
  documented there because it is the easiest thing in the project to forget.
- **Keeping writes durable without hammering the database.** Saving on every keystroke opens a
  transaction per character. A 350 ms debounce plus a flush on `visibilitychange` and `beforeunload`
  keeps the writes cheap and still safe when the tab closes.
- **The mobile editor.** A textarea inside a flex column does not grow the way a page does: it needs
  `min-height` on the body, a scrollable parent and `dvh` units for the app shell so the on-screen
  keyboard does not push the toolbar off screen.
- **Install prompts.** `beforeinstallprompt` fires only when the browser decides the app qualifies,
  and it fires once. The handler has to stash the event and hide the button again after a choice,
  otherwise the button stays visible and does nothing.
- **Maskable icons.** A normal icon gets cropped to a circle on Android, so the artwork lives inside
  the 80% safe zone in `maskable-512.png` while the regular icon uses the full square.

## Project layout

```
index.html            the app shell
styles.css            paper-light and dark themes, two-pane layout
app.js                state, rendering, editing, install and update flows
db.js                 IndexedDB wrapper
sw.js                 service worker: precache, navigate fallback, revalidation
manifest.webmanifest  name, icons, colours, display mode
icons/                app icons, including the maskable one
```

## Licence

MIT.
