import asyncio
import io
import json

import httpx
from PIL import Image
import pytest

from voonie.deploy.compare_diary_models_20261019 import evaluate, payload_for
from voonie.deploy.complete_unsent_seedream_20261019 import complete, validate_slots


def picture(size=(2048, 1536)):
    output = io.BytesIO()
    Image.new('RGB', size, 'white').save(output, 'PNG')
    return output.getvalue()


def test_common_inputs_are_identical_and_provider_features_are_explicit():
    qwen = payload_for('qwen', 'same full prompt', 'same reference bytes')
    seedream = payload_for('seedream', 'same full prompt', 'same reference bytes')
    content = qwen['input']['messages'][0]['content']
    assert content == [{'image': seedream['image'][0]}, {'text': seedream['prompt']}]
    assert qwen['parameters']['size'].replace('*', 'x') == seedream['size'] == '2048x1536'
    assert qwen['parameters']['watermark'] is seedream['watermark'] is False
    assert 'seed' not in qwen['parameters'] and 'seed' not in seedream
    assert qwen['parameters']['prompt_extend'] and qwen['parameters']['enable_thinking']
    assert seedream['optimize_prompt_options']['mode'] == 'standard'
    assert seedream['model'] == 'doubao-seedream-4-0-250828'


@pytest.mark.parametrize('size', [(2048, 1536), (1024, 1024)])
def test_six_requests_are_bounded_and_saved_with_identical_pair_hashes(tmp_path, size):
    requests = []
    data = picture(size)

    def handle(request):
        requests.append(request)
        if request.method == 'GET':
            assert 'authorization' not in request.headers
            return httpx.Response(200, content=data)
        payload = json.loads(request.content)
        if payload['model'].startswith('qwen'):
            return httpx.Response(200, json={'output': {'rewrite_status': 'success', 'choices': [
                {'message': {'content': [{'image': 'https://test.oss-cn-beijing.aliyuncs.com/a.png'}]}}]}})
        return httpx.Response(200, json={'data': [{'url': 'https://test.tos-cn-beijing.volces.com/a.png'}]})

    root = tmp_path / 'run'
    summary = asyncio.run(evaluate(root, data, {'qwen': 'https://qwen.test/run', 'seedream': 'https://seed.test/run'},
                                   {'qwen': 'private-qwen', 'seedream': 'private-seed'},
                                   transport=httpx.MockTransport(handle)))
    assert summary['requests'] == 6 and summary['reserved_cents'] == 90
    assert summary['all_generated']
    assert summary['all_dimensions_match'] is (size == (2048, 1536))
    assert len([r for r in requests if r.method == 'POST']) == 6
    for panel in range(1, 4):
        pair = [r for r in summary['rows'] if r['panel'] == panel]
        assert len({r['prompt_sha256'] for r in pair}) == 1
        assert len({r['reference_sha256'] for r in pair}) == 1
    for path in root.glob('*.json'):
        assert 'private-qwen' not in path.read_text() and 'private-seed' not in path.read_text()


def test_insufficient_budget_does_not_create_directory_or_request(tmp_path):
    root = tmp_path / 'run'
    with pytest.raises(ValueError, match='Budget'):
        asyncio.run(evaluate(root, picture(), {}, {}, budget_cents=50))
    assert not root.exists()


def test_timeout_does_not_repeat_paid_posts_and_existing_root_blocks_rerun(tmp_path):
    calls = []

    def handle(request):
        calls.append(request)
        raise httpx.ReadTimeout('test', request=request)

    root = tmp_path / 'run'
    args = (root, picture(), {'qwen': 'https://qwen.test/run', 'seedream': 'https://seed.test/run'},
            {'qwen': 'test', 'seedream': 'test'})
    summary = asyncio.run(evaluate(*args, transport=httpx.MockTransport(handle)))
    assert not summary['all_generated'] and len(calls) == 6
    with pytest.raises(FileExistsError):
        asyncio.run(evaluate(*args, transport=httpx.MockTransport(handle)))
    assert len(calls) == 6


@pytest.mark.parametrize('error', ['ReadTimeout', 'ConnectTimeout'])
def test_recovery_only_accepts_unsent_connection_slots(tmp_path, error):
    import base64
    import hashlib

    root = tmp_path / 'run'
    root.mkdir()
    data = picture()
    reference = 'data:image/jpeg;base64,' + base64.b64encode(data).decode()
    rows = []
    for n in (1, 2, 3):
        common = {'panel': n, 'prompt_sha256': hashlib.sha256(b'same').hexdigest(),
                  'reference_sha256': hashlib.sha256(data).hexdigest()}
        rows.extend([{**common, 'provider': 'qwen', 'ok': True},
                     {**common, 'provider': 'seedream', 'ok': False, 'error_class': error}])
        (root / f'seedream-{n}.payload.json').write_text(json.dumps(payload_for('seedream', 'same', reference)))
    (root / 'summary.json').write_text(json.dumps({'requests': 6, 'reserved_cents': 90, 'rows': rows}))
    (root / 'plan.json').write_text(json.dumps({'max_cents': 100, 'panel_count': 3}))
    if error == 'ConnectTimeout':
        assert len(validate_slots(root)) == 3
    else:
        with pytest.raises(ValueError, match='Only pre-request'):
            validate_slots(root)


def test_completion_sends_only_three_posts_and_cannot_be_repeated(tmp_path):
    data = picture()
    root = tmp_path / 'run'

    def initial(request):
        if request.method == 'GET':
            return httpx.Response(200, content=data)
        if json.loads(request.content)['model'].startswith('doubao'):
            raise httpx.ConnectTimeout('before HTTP', request=request)
        return httpx.Response(200, json={'output': {'choices': [{'message': {'content': [
            {'image': 'https://test.oss-cn-beijing.aliyuncs.com/a.png'}]}}]}})

    asyncio.run(evaluate(root, data, {'qwen': 'https://qwen.test/run', 'seedream': 'https://seed.test/run'},
                         {'qwen': 'test', 'seedream': 'test'}, transport=httpx.MockTransport(initial)))
    calls = []

    def recovery(request):
        calls.append(request)
        if request.method == 'POST':
            return httpx.Response(200, json={'data': [{'url': 'https://test.tos-cn-beijing.volces.com/a.png'}]})
        assert 'authorization' not in request.headers
        return httpx.Response(200, content=data)

    result = asyncio.run(complete(root, 'private-key', transport=httpx.MockTransport(recovery)))
    assert result['all_generated'] and result['all_dimensions_match']
    assert len([r for r in calls if r.method == 'POST']) == 3
    with pytest.raises(FileExistsError):
        asyncio.run(complete(root, 'private-key', transport=httpx.MockTransport(recovery)))
    assert len([r for r in calls if r.method == 'POST']) == 3
