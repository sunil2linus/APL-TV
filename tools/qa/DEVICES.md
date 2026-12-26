# Device checks

Record the commit, installed package, device, OS, network and result for each
applicable item. Use a test profile and test accounts. Avoid publishing logs
with private titles, identifiers, addresses, playlists or credentials.

## Shield, Fire TV and Android TV

- [ ] Cold start, wake from extended sleep, navigate Home and compare single taps and holds in both directions. Check first-row motion, synopsis fade, hero rotation, focus and returning poster art. Repeat in Light Mode.
- [ ] Time a cold discovery pass with a known list. Record titles checked, hits, queue size, refusals and any buffering. Repeat during playback, pause, loading, idle detail and active remote use. Confirm playback stays smooth.
- [ ] Record hits, favorites, resume points and settings before an OTA. Verify them after restarting. On a test profile with limited space verify a rejected update leaves the working bundle usable.
- [ ] Open an older test package with two newer releases. One Update press should install the latest compatible build. Check cancellation and retry.
- [ ] Switch ExoPlayer and experimental playback. Check resume, subtitle timing, chapter preview, SDR/HDR, audio, cast drawer and Skip Intro visibility. Verify connection speed after playback.
- [ ] Check Live TV, Guide and Sports. Test 2x2 Multiview, audio focus and decoder release. Test account sync, profiles, first-run phone pairing and sign-out on disposable accounts.

## Android phones and tablets

- [ ] Navigate away from a detail sheet using each bottom tab. Check back, side swipe, focus after rotation, paste, and a single-row swipe versus a fling.
- [ ] Check seek thumb against elapsed time and progress, drag and rotate, chapter text and preview. Test PiP entry, return and permission denial.
- [ ] With Picture-in-Picture allowed in Android and enabled by default under Playback & Video, play a full-screen movie and swipe Home without tapping PiP. Verify that the floating video advances, pause/resume works, and expansion restores playback. Repeat with both playback engines and with Live TV in the channel browser and full screen. Check portrait and landscape. Only the video should fill the floating window.
- [ ] Start another media app, then play a movie or channel in Aura. Check that only Aura is audible. Expand PiP and verify continuous playback. Start the other app during PiP and confirm Aura pauses without retrying. Resume Aura, tap the system × in PiP and check that sound stops and audio focus is released, including while buffering.
- [ ] Swipe Home when paused, after closing a video, during Multiview and with Android PiP permission denied. Confirm no automatic window appears. Turn Picture-in-Picture off and restart the app. Check that Home leaves no floating window. Turn it back on and repeat. Neither player should have a PiP button.
- [ ] Check foreground service progress on Wi-Fi, blocked background data on cellular and recovery on returning to Wi-Fi.

## iPhone and iPad

- [ ] Check safe areas, tap sizes, portrait and landscape. Check iPad split view. Repeat detail navigation, seeking and phone setup.
- [ ] Check KSPlayer startup, resume, subtitle timing, Live TV timeshift cleanup and controls. Verify unavailable PiP stays hidden.

## Tizen and webOS

- [ ] Check cold boot, OTA fallback, quota handling, Guide focus after refresh and smooth navigation with a low-memory catalog.

The original local hardware scripts can modify app storage or deploy builds.
Review their flags before any device run. These items are manual and a
desktop suite pass does not certify them.
