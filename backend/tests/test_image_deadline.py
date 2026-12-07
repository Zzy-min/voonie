import asyncio
from threading import Event

from test_jobs import auth_headers, jobs_client, wait_for_job
from voonie.backend.app.workers import comic_job


def test_rendering_deadline_fails_job_and_preserves_entry(jobs_client, monkeypatch):
    cancelled = Event()

    class StalledProvider:
        async def generate(self, *args, **kwargs):
            try:
                await asyncio.Event().wait()
            finally:
                cancelled.set()

    monkeypatch.setattr(comic_job, 'RENDERING_TIMEOUT_SECONDS', 0.1)
    jobs_client.app.state.image_service.provider = StalledProvider()
    headers = auth_headers(jobs_client, 'deadline-owner')
    text = '今天在公园散步，心情平静。'
    created = jobs_client.post('/api/v1/entries/text', headers={**headers, 'Idempotency-Key': 'deadline-entry'}, json={
        'local_id': 'deadline-entry', 'text': text,
        'entry_date': '2026-10-19T12:00:00+08:00', 'timezone': 'Asia/Shanghai',
    })
    assert created.status_code == 201, created.text
    entry_id = created.json()['id']
    queued = jobs_client.post(f'/api/v1/entries/{entry_id}/comic-jobs', headers=headers, json={})
    assert queued.status_code == 202
    result = wait_for_job(jobs_client, queued.json()['job_id'], headers)
    assert result['status'] == 'failed'
    assert '图片生成超时' in result['error']
    assert cancelled.wait(1)
    entry = jobs_client.get(f'/api/v1/entries/{entry_id}', headers=headers)
    assert entry.status_code == 200
    assert entry.json()['redacted_text'] == text
