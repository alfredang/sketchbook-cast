# Sketchbook Cast

Show what you draw in **LahLah Sketch** on an iPad or iPhone live on a Mac or PC screen. A trainer draws on the tablet and the class watches on the projector.

![Sketchbook Cast: the pairing screen with its QR code and 6-character code](screenshot.png)

## Download

| | |
|---|---|
| 🍎 **Mac** (Apple silicon and Intel) | [Download Sketchbook-Cast-mac.dmg](https://github.com/alfredang/sketchbook-cast/releases/latest/download/Sketchbook-Cast-mac.dmg) |
| 🪟 **Windows** (64-bit and ARM) | [Download Sketchbook-Cast-Setup.exe](https://github.com/alfredang/sketchbook-cast/releases/latest/download/Sketchbook-Cast-Setup.exe) |
| 🌐 **Any browser** (no install) | [Open the web viewer](https://alfredang.github.io/sketchbook-cast/) |

Older versions are on the [Releases](https://github.com/alfredang/sketchbook-cast/releases) page.

**Mac:** open the `.dmg` and drag **Sketchbook Cast** into **Applications**. The first time, right-click the app and choose **Open**, then **Open** again (the app is not yet signed by Apple).
**Windows:** run the installer. If SmartScreen says "Windows protected your PC", choose **More info > Run anyway** (the installer is not yet signed).

## How to use it

1. On the Mac or PC, open the web viewer or the Sketchbook Cast app. It shows a QR code and a 6-character code.
2. In LahLah Sketch (1.10 or later), open a drawing and tap the **Cast** button in the top bar (iPad), or choose **Actions (•••) > Cast to Screen**.
3. Scan the QR code, or type the code.
4. Draw. Each stroke appears on the screen as you draw it, and then the screen shows the exact page with all its layers, brushes and photos. When you change pages, the screen follows.

To stop, tap the **Casting** badge on the tablet and choose **Stop Casting**. On the screen, **New session** shows a new code, **Full screen** (or the F key) fills the screen, and **Connect a tablet** shows the QR code again.

The Android version of LahLah Sketch will get Cast to Screen in a later release.

## How it works

The viewer opens a room in Firebase Realtime Database (`cast/<CODE>`). The tablet joins it and writes:

| Path | Content |
|---|---|
| `meta` | `created` (server time), `v`. Written by the viewer. A room lasts 48 hours. |
| `tablet` | `name`, `on`, `t`: a heartbeat every 5 seconds. The viewer shows the tablet as offline after 20 seconds without one. |
| `page` | `img` (base64 JPEG of the whole page), `id`, `w` × `h` (canvas points), `n` of `of` (page number), `seq`, `upto` (the last live stroke the image includes). |
| `live` | The stroke being drawn: `seq`, colour `c`, alpha `a`, width `w`, eraser `e`, and points in chunks `p/k00000` as `"x,y,f;…"` (f = pressure factor). |
| `viewers/<id>` | `true` while a screen is watching. |

The full notes are at the top of [`web/cast.js`](web/cast.js). The database rules live in the whiteboard project's `database.rules.json` (the `cast` block) and refuse any other field.

## Project layout

```
web/                 the viewer (static site, deployed to GitHub Pages)
  index.html, styles.css, cast.js
  vendor/qrcode.min.js
electron/main.js     the desktop app: serves web/ over app:// in a window
build/icon.png       app icon
.github/workflows/   pages.yml (viewer) and desktop.yml (dmg + exe, Release on a v* tag)
```

## Development

```bash
npm install
npm run serve        # viewer at http://localhost:8765
npm start            # desktop app
npm run dist:mac     # dist/Sketchbook-Cast-mac.dmg
npm run dist:win     # dist/Sketchbook-Cast-Setup.exe (run on Windows: it sets the icon inside the .exe)
```

To publish a release, push a tag such as `v1.14.1`: the `desktop.yml` workflow builds both installers and attaches them to the release under the same file names, so the download links above always get the newest version.

---

Powered by Tertiary Infotech Academy Pte Ltd
