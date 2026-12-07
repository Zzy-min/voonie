from voonie.backend.tests.test_jobs import jobs_client, auth_headers, wait_for_job
from voonie.backend.app.providers.image import MockImageProvider
from voonie.backend.app.services.image_gen_service import ImageGenService


def test_qwen_jobs_and_retry_use_isolated_cached_identity(jobs_client, monkeypatch):
    calls = []
    class SyntheticQwen(MockImageProvider):
        scene_prompt_required = True
        async def generate(self, prompt, *, ref_image, seed, ref_images=None):
            calls.append((prompt, ref_image))
            return await super().generate(prompt, ref_image=ref_image, seed=seed, ref_images=ref_images)
    async def forbidden_old_scene(*args, **kwargs):
        raise AssertionError("Qwen must not look up old diary scenes")
    monkeypatch.setattr("voonie.backend.app.workers.comic_job.retained_identity_reference", forbidden_old_scene)
    app = jobs_client.app
    app.state.settings.DASHSCOPE_IDENTITY_ENABLED = True
    app.state.image_service = ImageGenService(provider=SyntheticQwen(), app_settings=app.state.settings,
                                              storage=app.state.storage)
    headers = auth_headers(jobs_client, "isolated-qwen-owner")
    for _ in range(2):
        response = jobs_client.post("/api/v1/jobs/comic", headers=headers,
                                    json={"text": "今天下班后去小吃摊买晚饭，感觉很放松。"})
        assert response.status_code == 202
        done = wait_for_job(jobs_client, response.json()["job_id"], headers)
        assert done["status"] == "done"
    portrait_calls = [item for item in calls if item[0].startswith("请绘制独立人物设定图")]
    assert len(portrait_calls) == 1 and portrait_calls[0][1] is None
    scene_calls = [item for item in calls if item not in portrait_calls]
    assert scene_calls and all(ref.startswith(b"\xff\xd8") for _, ref in scene_calls)
    assert len({ref for _, ref in scene_calls}) == 1
    response = jobs_client.post(f"/api/v1/artifacts/{done['result']['artifact_id']}/panels/1/retry", headers=headers)
    assert response.status_code == 202
    retried = wait_for_job(jobs_client, response.json()["job_id"], headers)
    assert retried["status"] == "done"
    assert calls[-1][1] == scene_calls[0][1]
    assert len([item for item in calls if item[0].startswith("请绘制独立人物设定图")]) == 1
    assert jobs_client.delete("/api/v1/me/data", headers=headers).status_code == 204
    assert not app.state.image_service.identity_cache.entries
