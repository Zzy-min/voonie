# PR-1 to PR-4 Audit Optimization Plan (2026-12-13)

1. **PR-1**: Fix Counterexamples #1–#7 in backend and miniprogram, verify with `test_audit_counterexamples.py` and `auditCounterexamples.test.mjs`, commit and push.
2. **PR-2**: Compute exact transitive closure of `web-v2/components/ui/`, delete unused UI components, `web/`, `app/`, and dormant miniprogram pages, verify `npm test` + CI budget + `pytest`, commit and push.
3. **PR-3**: Implement thumbnail disk cache, `asyncio.to_thread()` I/O offload, lock-free `_fit_without_crop`, SQLite FTS5 search acceleration, and miniprogram store write-through caches, verify with fresh tests, commit and push.
4. **PR-4**: Install `hypothesis` and `fast-check`, author `backend/tests/test_properties.py` and `miniprogram/tests/properties.test.mjs`, update `.github/workflows/ci.yml`, run full verification + `auto-preview`, commit and push.
