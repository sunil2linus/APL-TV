# Aura TV shared QA

Run from the repository root in the checkout you are changing.

    python tools/qa/run.py all

Each run writes individual logs and a report.json under tools/qa/results. A failed
check, missing executable or empty selection returns a nonzero status. Use
`--list` for the inventory, `--match <substring>` to select names, and `--jobs 2`
for concurrent runs. The default is sequential for timing-sensitive tests.

## Setup for a fresh checkout

Use Python 3.12, Node 20 or newer, npm and JDK 21 with java and javac on PATH.
On macOS or Linux use python3 if needed.

    npm ci --prefix tools/ui-qa --ignore-scripts
    npm ci --prefix tools/ios-pairing --ignore-scripts
    npx --prefix tools/ui-qa playwright install chromium

On Windows with installed Chrome the final step is optional. Set QA_BROWSER to
chrome or msedge to select a locally installed browser. A new Git worktree
needs its own dependencies. Keep generated reports and dependencies out of Git.

## Test groups

| Command suffix | What runs |
| --- | --- |
| unit | Static and translation checks, every tools/test-*.js and tools/test-*.py, Java provider traffic |
| browser | Every tools/ui-qa/t-*.js with local fixtures and temporary browser profiles |
| ios | Generate the four phone forms in a temporary directory and verify the actual pairing implementation |
| discovery | Virtual-clock regressions, VOD, later seasons, cache migration and the 330-title benchmark |
| all | Unit, browser, iOS and benchmark with each test run once |

Changes to the shared app should include a regression test in the matching
directory. The runner finds new files by name. Use synthetic accounts and
media. Return a nonzero exit status on failure. Never put live credentials,
playlists, device IDs, screencaps or personal logs into fixtures or commits.
The GitHub Checks workflow runs the unit group, stages iOS and compiles Android.
The browser group and benchmark can be run locally before submitting changes.

## Working together

Codex, Neon and Opus use the same repository and command. With a single editor
use this folder. When editing concurrently, create separate branches and Git
worktrees from the same reviewed commit. For example, run
`git worktree add -b neon/topic ../Aura-Neon HEAD` from the shared checkout.
Run QA in the worktree containing the edits. Commit source and tests together.
Review and rerun the combined changes before pushing to the release branch.
A push to aura-tv can start a release.

## Coverage and boundaries

- The v116 inventories had 95 common Git paths. Existing tests stay in place.
  The shared runner replaces the individual launchers. The cover check now
  reflects four light-mode or eight normal slots plus one focused download.
- The v114 acceptance checks, v116 regressions and TV motion suite live under
  tools/ui-qa. Discovery uses an adapted PR 73 test and the Opus simulator.
  [Discovery notes](DISCOVERY.md) describe the workload and limits.
- [Device checklist](DEVICES.md) covers real playback, mobile and TV hardware.
  Physical HDR, Android ScraperChecks, SdrFormatChecks, HdrEvidenceChecks,
  iOS builds and live providers require their respective platforms or fixtures.
  They are outside the portable command. No device is reset or upgraded by it.
- On the shared PC, tools/qa/archive holds the original Codex, Neon and Opus
  exports for reference. This ignored directory is local only. Old diagnostics
  may assume obsolete paths, contact services, change device data or overwrite
  outputs. They are excluded from automatic execution. Port useful assertions
  into the maintained suite before relying on them.
