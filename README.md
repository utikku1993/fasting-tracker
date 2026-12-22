# Fasting tracker (PWA)

An offline-only intermittent fasting tracker. It is plain HTML, CSS and JavaScript with no build step, no dependencies and no server-side code. All data stays in the browser's private storage (IndexedDB) on your phone.

## Features
Fasting timer and schedule, body status (metabolic stages), meals, water, weight with a goal, and a Run tab:
Couch to 5K (the standard 9-week schedule), 5K to 10K (8 weeks), half marathon (12 weeks) and marathon (16 weeks),
plus a custom interval timer. Cues are beeps (rising = run/work, falling = walk/rest, ticks = 3-2-1), optional
spoken cues using an on-device voice, and vibration. "Screen off" mode plays the cues as an audio track so they
keep sounding with the phone locked.

## Layout
- `app/`: the whole app. Deploy this folder as-is.
- `test/`: unit tests for schedule maths (midnight wrap, DST), streak, units and the import validator.
- `tools/`: icon generator, build checks (size, no network calls, CSP) and a local static server.

## Commands
    npm test        # unit tests (run in Europe/London so DST cases are real)
    npm run check   # size budget, no remote URLs or network APIs, CSP, offline cache list
    npm run serve   # http://localhost:8080 for desktop testing

## Installing on your phone
A PWA has to be loaded once over HTTPS so the browser can install it. After that it runs fully offline.
Any free static host works, and none of them ever sees your data:
- **GitHub Pages**: push the repo and serve the `app/` folder.
- **Netlify Drop**: drag the `app/` folder onto app.netlify.com/drop.

Then open the URL in Chrome on Android and choose **Add to home screen / Install app**.

## Differences from the native-app spec
- **Reminders**: a web app can't schedule a notification for a time when it isn't running. Reminders fire while the
  app is open or recently in the background. For reminders that always fire, Plan offers calendar (.ics) events.
- **Backup**: export or import a JSON file from Plan. Clearing Chrome's site data for the app deletes everything, so export regularly.
- **No network**: the page's CSP is `connect-src 'none'`, so scripts can't send data anywhere. The only traffic is the
  browser checking the host for a new version of `sw.js`.
