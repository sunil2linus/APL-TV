# Discovery review against v116

Reviewed PR 73 (c6a30f0 based on 5e83778) against aura-tv at ebabbb5.
The changes here were made on the v116 tree. The old release number and
older versions of the VOD files are excluded.

| Finding | Change |
| --- | --- |
| Playing or paused films blocked new checks | Keep loading, buffering, interactive stream requests, network, visibility and wake guards. Recheck before delayed dispatch. |
| Detail page stopped work indefinitely | Give remote input five seconds of priority on the page and two elsewhere. |
| Paced shared addons held the native slot | Give shared fallbacks a separate queue. Carry season, failure and retry information until completion. |
| No combined index allowance | Count native and linked requests in memory. Background jobs slow after 120 requests and stop at 140 in a rolling five minutes. Interactive requests retain priority. |
| Duplicate Torrentio requests | Skip a plain linked Real-Debrid URL when native RD scraping is active. Keep filtered configurations, TorBox-only accounts and interactive lookups. |
| Storage cleanup could delete the fallback snapshot | Evict regenerable lists only. If still full, keep the working bundle and discovery data and report the failure. Keep the existing durable IndexedDB migration. |

The reported decline from 723 to 63 titles has no confirmed cause. The fallback
eviction path existed, but v116 can also store discovery in IndexedDB.

## Offline results

Run `python tools/qa/run.py discovery`. The same 330 synthetic titles and
provider latencies produced the following virtual times.

| Metric | v116 | Revised |
| --- | ---: | ---: |
| Playable titles | 190 | 190 |
| Found by 15 minutes | 113 | 181 |
| Time to 90% of hits | 21.3 min | 11.6 min |
| Full pass | 22.8 min | 18.3 min |
| Simulated Torrentio refusals | 2 | 0 |

183 shared requests impose at least 182 six-second gaps, or 18.2 minutes,
before the final reply. A separate 330-title fixture with 110 shared fallbacks
checks the 15-minute target. Actual timings and rate limits need a Shield run.
The allowance applies to this running app. Other devices, restarts and
interactive requests can still cause a provider to throttle requests.
