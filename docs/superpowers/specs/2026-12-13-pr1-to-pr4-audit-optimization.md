# PR-1 to PR-4 Audit Optimization Spec (2026-12-13)

## Scope
Based on `zzy_min_voonie.html`, execute four sequential PR batches on `Zzy-min/voonie`:
- **PR-1**: Fix all 7 remaining verified counterexamples (Counterexample #8 JWT Base64 padding already fixed in `apiJwt.ts`):
  1. `backend/app/workers/comic_job.py`: Move `embedding_provider.embed()` outside the SQLite write transaction.
  2. `backend/app/db/models.py` + `guest_account_merge.py` + `auth.py` + `guest_generation_limit.py`: Persist `GuestDeviceQuota` tombstone across guest merges so `device_id` cannot be reset for unlimited free generations.
  3. `backend/app/services/guest_account_merge.py`: Deduplicate `ShareReaction` and `ShareReport` before transferring `user_id` / `reporter_user_id`.
  4. `backend/app/services/memory_service.py`: Align yearless month/day queries to the past (`resolve_past_date`).
  5. `miniprogram/utils/localDiaryStore.js`: Preserve locally saved items/pins newer than a stale `saveList()`.
  6. `miniprogram/utils/localMediaStore.js`: Strict `safePath` traversal rejection (backslashes, null bytes, `/..`, `/.`, empty segments).
  7. `backend/app/services/storage_service.py`: Use `.resolve().is_relative_to()` in `delete()`.
- **PR-2**: Delete verified zero-usage dead code (`web-v2/components/ui/` unused components, legacy `web/`, abandoned `app/`, dormant `miniprogram/pages/{square,share,local-book,storage}` + `localBook.test.mjs`). Keep `web-v2/` business code and `hardware*`.
- **PR-3**: Hot-path performance: disk-cached thumbnails (`<stem>_thumb.jpg`), `asyncio.to_thread()` for sync file/PIL I/O, remove global `_fit_lock` in `image_gen_service.py` with fast PNG compression, SQLite FTS5 pre-filter in `memory_service.py`, and in-memory write-through cache in `localDiaryStore.js` & `localMediaStore.js`.
- **PR-4**: Add `Hypothesis` (`backend/tests/test_properties.py`) and `fast-check` (`miniprogram/tests/properties.test.mjs`) property-based test suites and wire them into `.github/workflows/ci.yml`.
