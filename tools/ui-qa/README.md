# UI checks in a browser

See [shared QA](../qa/README.md) for setup and the full test command.

Runs the app's own files in Chromium with a stand-in Android bridge and a small fixture catalog (no network),
as a TV (1920x1080), a phone in portrait (720x1600) and in landscape (1733x780), and checks behaviours that broke before
(1.5.0.4 UI audit). Needs Node and Playwright with Chromium (`require('playwright')`).

    python tools/qa/run.py browser  # every browser check
    node tools/ui-qa/t-pill.js     one check

- `lib.js` serves `app/`, opens a profile, presses remote keys (`key`), taps (`tapEl`), drags with touch (`drag`),
  mounts a Home with fake rows (`mountHome`) and opens its first See All (`openSeeAll`).
- `bridge.js` is the Android bridge stand-in, `fixture.js` the catalog (prepended to js/app.js when served).
- Each `t-*.js` prints OK/FAIL lines and exits 1 on a failure.
