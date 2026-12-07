# Voice recognition and independent text cleanup

Scope: return ASR text before emotion analysis; independently propose cleanup, preserve original text and changes, and protect account/draft/editor state. No cloud ASR subscription, live call, or deployment is included without the required available credentials and authorization. User deferred cloud tests until an account is available.

Flow: retained local audio → existing idempotent voice upload → raw transcript draft → bounded, separate polish request → basic formatting applied only if the draft is unchanged; lexical changes require explicit acceptance → existing diary submission. A failure keeps the raw transcript and permits polish-only retry. Editing, switching accounts/drafts, recording again, submitting, or leaving the page invalidates automatic application.

Backend: `services/transcript_polisher.py`, owned-entry proposal endpoint, raw transcript retained in entry metadata. No schema migration. Existing configured text LLM may be used; absent credentials use honest basic formatting without semantic claims. No historical private recording is used in evaluation.

Validation: service fidelity/failure tests, endpoint ownership/no-mutation tests, mini-program edit/account/race/storage tests, relevant regression tests and TypeScript checks, developer-tools rendering. Prepare an offline evaluation manifest/scorer with explicitly synthetic samples; no claimed real-device accuracy without labeled recordings.

Failure/rollback: endpoint proposal does not overwrite entries; old clients keep using ASR text. Keep raw draft and audio; no automatic recording deletion. Cloud credentials stay server-side. Deploy and developer upload remain separate from local validation.

## Implemented locally

- `/entries/voice` returns the raw draft without waiting for emotion analysis. Confirmation or generation performs deferred analysis. The raw transcript is retained in entry metadata and propagated through job results and exports.
- Owned, rate-limited `/entries/{id}/polish` returns an independent proposal with a 12-second processing deadline and bounded LLM concurrency. Existing configured text providers can supply semantic proposals; absent credentials the service reports `basic` mode (formatting only), never a fake AI correction.
- The editor starts cleanup after ASR, remains editable, displays changes, and requires explicit acceptance for every changed AI proposal. Original text can be viewed/restored. Failed cleanup can be retried without uploading audio again. Numeric/date/time and negation changes are rejected by the service; this safeguard does not replace user review of ambiguous names or facts.
- Account/draft identity, edit revision, request revision and page lifecycle guard late results. Results must save successfully before application. Accepting cleanup confirms the same original voice entry, preserving its true raw transcript rather than creating an unrelated text entry.
- `LOCAL_ASR_HOTWORDS` accepts an optional bounded vocabulary. Existing model (`small/int8`) and beam default (5) are retained. No server environment was modified.
- Six public, invented daily-life sentences were synthesized with the preinstalled Microsoft Huihui voice. WAVs and raw evaluation outputs remain under `C:/Users/Lenovo/VolingBackups/speech-evaluation-20261018-local`. The evaluator and case manifest are under `deploy/speech-evaluation`.

## Measured local smoke results

Windows laptop, cached faster-whisper small, CPU/int8, one native thread; six synthetic clips of 5.76–8.66 seconds. Model loading is excluded; the first inference may include initialization. One pass per configuration, not a capacity or real-device latency benchmark:

| Configuration | Character errors / reference chars | CER | Median ASR seconds | Maximum seconds |
|---|---:|---:|---:|---:|
| beam 5, no added vocabulary | 4 / 142 | 2.82% | 4.038 | 4.436 |
| beam 5, four vocabulary terms | 5 / 142 | 3.52% | 4.721 | 5.260 |
| beam 3, no added vocabulary | 4 / 142 | 2.82% | 3.550 | 3.865 |

The vocabulary fixed `Voling` (baseline `Volume`); four apparent errors in the number sample were equivalent Arabic-vs-Chinese numeral formatting, not changed values. All configurations misrecognized the synthetic hesitation once. The beam-3 median was about 12.1% lower in this single local sample. These observations justify broader evaluation, not an automatic production-parameter change or a claimed real-world accuracy gain.

## Validation and remaining scope

- Final relevant backend suites: **52 passed**, including both confirmation and direct-generation branches. Mini-program suite: **51 passed**, including versioned API transport, account isolation, selected-day preservation and edited-voice submission. Affected TypeScript type check and `git diff --check` passed.
- Developer-tools rendering inspected both original-text and proposal states. No observed runtime exceptions. Screenshots: `C:/Users/Lenovo/VolingBackups/speech-cleanup-render-20261018.png` and `speech-cleanup-proposal-20261018.png`. Only temporary synthetic page data was injected and restored; no draft/audio was submitted by the render check.
- Review findings about decimals, quadratic diff work, account isolation, selected-day preservation, raw-source association and deferred analysis were corrected and covered by tests.
- No deployment, new WeChat upload, review submission, or publication was performed for these changes. The previously uploaded 1.0.4 package does not include this new work.
- Cloud ASR tests are deferred because the user has not opened a service account. No paid cloud call was made. Actual streaming transcription, first-text latency, real-speaker CER and phone/desktop microphone acceptance remain unverified. The current local recorder still uploads the complete recording after stopping; it is not streaming.

Later update: the user supplied a credential and explicitly selected `fun-asr-flash-2026-06-15`. Local cloud configuration and six real synthetic smoke calls now passed; see `docs/bailian-asr-2026-10-18.md`. The earlier deferred-cloud status above describes the previous phase. No deployment or new developer upload has occurred for this work.

Final update: the user then approved deployment and developer upload. The server now uses Bailian Fun-ASR-Flash, passed readiness and an actual service-user ASR→AI-polish smoke (raw preserved), and WeChat developer version 1.0.4 was uploaded successfully. See the Bailian record for receipts/rollback. Actual phone microphone acceptance remains pending.
