# Waymark — offline GPX hiking navigator

A phone web app (PWA). No build step: these files are the whole app.

## Put it online (needs HTTPS for GPS)
Any static host works. Easiest options:
- **GitHub Pages**: create a repo, upload these files to it, then Settings → Pages → Deploy from branch → main / root.
- **Netlify Drop**: on a computer, drag this folder onto https://app.netlify.com/drop.
- **Cloudflare Pages**: create a project and upload this folder.

## Install on your phone
- iPhone: open the link in Safari → Share → Add to Home Screen.
- Android: open the link in Chrome → ⋮ → Install app.
Open it once while online so it can store itself for offline use.

## Before a walk
1. Import GPX (several at once is fine).
2. Open the route and tap **Save** under "Offline map". A single imported file saves automatically.
3. Start walk. Keep the screen on (the app asks the phone to) — GPS stops when an iPhone locks.

## Notes
- Map: OpenTopoMap (CC-BY-SA), data © OpenStreetMap contributors, SRTM. It is run by volunteers who ask that
  people do not bulk-download tiles, so Waymark saves only a ~500 m strip along each route (zoom 11–16).
- Turns are worked out from bends in the GPX line (GPX files have no junction data), so a sharp bend in a path
  counts as a turn even where there is no junction.
- Time left uses Naismith's rule (5 km/h + 1 min per 10 m climb, pace adjustable in Settings) and shifts to your
  own measured pace over the first few kilometres.
- Everything is stored on the phone only (IndexedDB + Cache Storage). Nothing is sent anywhere.
