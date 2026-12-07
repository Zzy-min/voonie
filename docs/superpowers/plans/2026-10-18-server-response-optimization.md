# Voling server and mini-program response optimization

## Scope and evidence
- User authorized the ordered server improvements and mini-program response optimization; offsite backup target is a dedicated directory on this Windows computer.
- Live baseline: 2 CPU, 1613 MiB RAM, 2 GiB unused swap, swappiness=0, backend about 670 MiB, global OOM killed Uvicorn on October 14, root filesystem 84% used, journal about 3.6 GiB.
- ASR already serializes transcription. It uses faster-whisper defaults for CPU/decoder threads; waiting requests occupy shared executor threads. Keep small/int8 and beam=5 to preserve accuracy.
- Profile onLoad/onShow duplicate refreshes; profile, diaries and preferences run sequentially.

## Implementation and flow
1. Add bounded single-worker ASR admission, explicit CPU/decoder thread settings, configurable inline job concurrency. Validate saturation/cancellation and normal transcription; enable modest swap use with a reversible sysctl drop-in.
2. Coalesce identical concurrent safe GET requests with session isolation, and parallelize independent profile data loading. Preserve retry and token refresh behavior; no private cross-account caches.
3. Build consistent SQLite backups plus referenced media/configuration and checksums. Schedule daily server snapshots and local pulls; protect local directory with Windows ACLs. Validate checksums and SQLite integrity. Do not print secrets or diary contents.
4. Tighten SSH to key-only after a fresh key-login test, retain root key access until a separately tested administrator replacement exists. Run backend as a dedicated service account with narrowly writable data/cache paths. Avoid enabling a host firewall without verifying Docker routing and cloud security groups.
5. Limit journald size after retaining incident evidence, configure resource/health checks, and verify existing shared sites remain available. Keep inline jobs initially; introducing Redis/independent workers is a later architectural change needing its own recovery validation.

## Files and resources
- backend/app/core/config.py, providers/asr.py, main.py and targeted tests.
- miniprogram/utils/api.ts, pages/profile/index.ts and targeted node tests.
- deploy/optimization-20261018/: deployment, backup, verification and rollback resources.
- Remote /opt/sites/vonnie.xyz; systemd/sysctl/SSH/journald drop-ins; local C:/Users/Lenovo/VolingBackups.

## Verification and failure handling
- Test first, run targeted backend/provider tests and mini-program regression tests, review changes before deployment.
- Save changed remote files and effective settings in a root-only timestamped rollback directory. Hash-check uploaded files. Check active jobs before restarting; defer restart while real jobs are running.
- Compare synthetic ASR output/time/RSS sequentially, never run parallel model benchmarks on this small machine. Sample health/read API latency without paid provider calls or reading private diary contents.
- On health/permission failure restore saved code/drop-ins and restart only Voling; retain backups. Never change other projects' code.
- Mini-program source changes require developer-tools validation; uploading a new package and final device acceptance are separate states and must be reported accurately.

## Limits
- No paid upgrade or new cloud subscription. This computer must be powered on and able to SSH for scheduled local backup pulls.
- A short benchmark does not prove production capacity or long-term leak absence. No deletion of user media, project data or historical backups.
