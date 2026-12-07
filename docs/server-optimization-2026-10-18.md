# Voling optimization and acceptance record — 2026-10-18

## Implemented and verified

- Server: Ubuntu 24.04, 2 CPU, 1613 MiB RAM. Enabled modest swapping (`vm.swappiness=20`), rather than leaving the existing 2 GiB swap unused under pressure.
- ASR: retained small/int8 and beam=5; one inference worker, one native CPU thread, at most two admitted requests. Cancellation cannot release capacity while native/queued work still retains audio. Full queue returns a retryable 503.
- Inline generation concurrency is configurable and set to one on this server. Redis/independent workers have not been introduced.
- Backend runs as `voling`, with filesystem restrictions, private data permissions and systemd memory bounds. Ready endpoint passed after deployment; other shared sites remained reachable.
- SSH password authentication disabled; root key login retained and tested. Cloud security groups and a host-firewall policy were not changed.
- Journal retention capped at 768 MiB; retained OOM incident evidence before pruning. Root disk usage fell from 84% to 76%, with about 9.1 GiB available at verification.
- Daily server backup: 03:30 Asia/Shanghai, up to five minutes random delay, two server generations. Five-minute health/resource monitor journals changed conditions only.
- Local offsite backup: `C:/Users/Lenovo/VolingBackups`, restricted ACL. Windows task `Voling-Daily-Offsite-Backup` at 04:00, uses `pythonw.exe` and explicit hidden OpenSSH subprocesses. Actual scheduled test completed with result 0, SHA-256 and SQLite restore checks passed. Computer must be on, user logged in, and SSH reachable.
- Existing data limitation: 29 media references already lacked files before this work (26 panel references, three diary references). Archives explicitly report `media_complete=false`; those files were not fabricated or their records deleted.

## Response and navigation

- Identical overlapping authenticated GETs share a request, without caching completed responses. Origin, session revision and credentials isolate accounts; refresh failure regression test prevents recursive refresh deadlock.
- Profile loads independent data in parallel and shares overlapping lifecycle refreshes.
- Bookshelf now has a visible back button. It returns to the previous page, or falls back to the registered diary tab on direct entry. Native button width and header overflow were rendered and corrected.
- Backend targeted suite: 49 passed. Mini-program suite: 43 passed. Type checking of affected TypeScript with existing JavaScript modules allowed passed. Code review findings were addressed before delivery.
- Developer-tools checks: profile refresh sample 94 ms, no observed runtime exception; both bookshelf return paths passed through rendered button taps.
- Synthetic speech benchmark on this server, same transcript: four threads warm run 5.210 s; one thread warm run 4.531 s. This single synthetic sample is not a production-capacity or long-recording benchmark; model memory usage was approximately unchanged.

## External delivery and remaining acceptance

- User explicitly approved developer upload. WeChat CLI uploaded version **1.0.5** successfully, package about 1.8 MB. No review submission or public release was performed.
- At the user's subsequent request, the same current repair package was uploaded again as **1.0.4**. CLI reported successful upload, 1,915,088 bytes; receipt: `C:/Users/Lenovo/VolingBackups/wechat-upload-1.0.4-20261018.json`. This is the latest developer upload; the earlier 1.0.5 evidence remains historical.
- Upload/preview records, screenshots and hashes of changed mini-program sources are retained under `C:/Users/Lenovo/VolingBackups` (release source snapshot: `release-1.0.5`).
- User confirmed phone UI is normal.
- Computer WeChat still showed its native loading screen and `当前网络不稳定` before Voling UI appeared. This was reproduced in the actual WeChat window, not inferred from developer tools. Backend checks remained normal. Resource-domain IPv4 TLS connections succeeded; current evidence does not prove a proxy fault.
- A mini-program-runtime-only restart did not clear the error. A reversible quarantine of Voling downloaded package cache also did not clear the error; original packages were restored and both old/new attempt evidence retained. Local account storage and chat data remain untouched. Cache backup: `wechat-code-cache-20261018-161603` under the private local backup directory.
- Computer loading and final computer return-button acceptance remain unresolved until observed in the actual WeChat client.
- User approved restarting the entire Windows WeChat client. The verified Weixin process tree was stopped (non-force termination was insufficient), then the existing app was relaunched. It reached the account entry screen; user login is required before another Voling acceptance attempt. No chat, login or local mini-program data was deleted.
- After the user completed login, Voling again showed the native network-unstable screen. Both the developer-labelled and ordinary Voling entries reproduced it. A control mini-program, WeChat Developer Assistant, loaded its actual home page successfully. This narrows the observed failure to Voling's client loading path; it does not establish a specific download, proxy or platform root cause. A temporary Clash TUN comparison was proposed and awaits user approval; no network setting has been changed.
- User subsequently clarified that the normal version opens successfully on desktop and only the developer version fails. Treat this newer device report as authoritative; the earlier ordinary-entry observation may have reused the existing developer window. The user declined a TUN change, so network settings remain unchanged.

## Rollback evidence

- Server app code and original permissions: `/opt/sites/vonnie.xyz/backups/optimization-app-20261018-114513`.
- Prior swap value: `/opt/sites/vonnie.xyz/backups/optimization-20261018-113618/baseline.json`.
- SSH change and retained OOM evidence: `/opt/sites/vonnie.xyz/backups/optimization-security-20261018-114740`.
- App override: `/etc/systemd/system/voonie-backend.service.d/90-voling-optimization.conf`. Restore saved code/permissions and disable this override together if rollback is necessary; validate readiness after restarting only Voling.
- No Git commit or push was made; unrelated untracked project files were preserved.
