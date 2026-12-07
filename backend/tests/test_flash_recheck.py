import asyncio
import io
import json

import httpx
from PIL import Image
import pytest

from voonie.deploy.compare_diary_models_20261019 import payload_for
from voonie.deploy.probe_seedream_flash_20261019 import MODEL, probe


def inputs(tmp_path):
    source = tmp_path / 'source'
    source.mkdir()
    for n in (1, 2, 3):
        (source / f'seedream-{n}.payload.json').write_text(json.dumps(payload_for('seedream', 'same diary', 'data:image/jpeg;base64,YQ==')))
    return source


def test_probe_uses_only_flash_three_posts_no_legacy_fields_or_credential_leak(tmp_path):
    source = inputs(tmp_path)
    calls = []
    output = io.BytesIO()
    Image.new('RGB', (2048, 1536)).save(output, 'JPEG')

    def handle(request):
        calls.append(request)
        if request.method == 'GET':
            assert 'authorization' not in request.headers
            return httpx.Response(200, content=output.getvalue())
        payload = json.loads(request.content)
        assert payload['model'] == MODEL and payload['size'] == '2048x1536'
        assert 'stream' not in payload and 'sequential_image_generation' not in payload
        return httpx.Response(200, json={'model': MODEL, 'data': [{'url': 'https://test.tos-cn-beijing.volces.com/a.jpg'}]})

    root = tmp_path / 'out'
    result = asyncio.run(probe(root, source, 'private-credential', transport=httpx.MockTransport(handle)))
    assert result['all_generated'] and result['all_dimensions_match'] and result['all_models_match']
    assert result['requests'] == 3 and result['reserved_cents'] == 36
    assert len([r for r in calls if r.method == 'POST']) == 3
    for file in root.glob('*.json'):
        assert 'private-credential' not in file.read_text()
    with pytest.raises(FileExistsError):
        asyncio.run(probe(root, source, 'private-credential', transport=httpx.MockTransport(handle)))
    assert len([r for r in calls if r.method == 'POST']) == 3


def test_generation_timeout_is_not_retried(tmp_path):
    calls = []

    def handle(request):
        if request.method == 'GET':
            return httpx.Response(401)
        calls.append(request)
        raise httpx.ReadTimeout('synthetic', request=request)

    result = asyncio.run(probe(tmp_path / 'out', inputs(tmp_path), 'test', transport=httpx.MockTransport(handle)))
    assert result['requests'] == len(calls) == 3 and not result['all_generated']


def test_failed_free_preflight_sends_no_paid_post(tmp_path):
    def handle(request):
        assert request.method == 'GET'
        raise httpx.ConnectTimeout('synthetic', request=request)

    result = asyncio.run(probe(tmp_path / 'out', inputs(tmp_path), 'test', transport=httpx.MockTransport(handle)))
    assert result['requests'] == 0 and not result['all_generated']


def test_budget_rejected_before_creating_output(tmp_path):
    root = tmp_path / 'out'
    with pytest.raises(ValueError, match='budget'):
        asyncio.run(probe(root, inputs(tmp_path), 'test', budget_cents=20))
    assert not root.exists()
