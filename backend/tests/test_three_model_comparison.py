import asyncio
import io
import json

import httpx
from PIL import Image
import pytest

from voonie.deploy.compare_three_diary_models_20261020 import MODELS, evaluate, payload_for


def picture():
    data = io.BytesIO()
    Image.new('RGB', (2048, 1536), 'white').save(data, 'JPEG')
    return data.getvalue()


def arguments(root):
    return (root, picture(), {p: f'https://{p}.test/run' for p in MODELS},
            {p: f'private-{p}-key' for p in MODELS})


def test_three_payloads_have_identical_common_inputs_and_explicit_features():
    payloads = {p: payload_for(p, 'same full prompt', 'same image bytes') for p in MODELS}
    qwen = payloads['qwen']
    content = qwen['input']['messages'][0]['content']
    assert content == [{'image': 'same image bytes'}, {'text': 'same full prompt'}]
    assert qwen['parameters']['prompt_extend'] and qwen['parameters']['enable_thinking']
    assert qwen['parameters']['size'] == '2048*1536' and 'seed' not in qwen['parameters']
    for provider in ('seedream', 'flash'):
        payload = payloads[provider]
        assert payload['prompt'] == content[1]['text'] and payload['image'] == [content[0]['image']]
        assert payload['size'] == '2048x1536' and payload['watermark'] is False
        assert payload['optimize_prompt_options'] == {'mode': 'standard'}
        assert 'seed' not in payload
    assert payloads['flash']['model'] == 'doubao-seedream-5-0-flash-260915'
    assert 'stream' not in payloads['flash'] and 'sequential_image_generation' not in payloads['flash']
    assert payloads['seedream']['sequential_image_generation'] == 'disabled'


def test_nine_posts_reserve_126_cents_and_all_triples_share_input_hashes(tmp_path):
    seen = []
    image = picture()

    def handle(request):
        seen.append(request)
        if request.method == 'GET':
            assert 'authorization' not in request.headers
            return httpx.Response(401) if request.url.path == '/' else httpx.Response(200, content=image)
        payload = json.loads(request.content)
        if payload['model'].startswith('qwen'):
            return httpx.Response(200, json={'output': {'rewrite_status': 'success', 'choices': [
                {'message': {'content': [{'image': 'https://test.oss-cn-beijing.aliyuncs.com/a.jpg'}]}}]}})
        return httpx.Response(200, json={'model': payload['model'], 'data': [
            {'url': 'https://test.tos-cn-beijing.volces.com/a.jpg'}]})

    root = tmp_path / 'out'
    result = asyncio.run(evaluate(*arguments(root), transport=httpx.MockTransport(handle)))
    assert result['requests'] == 9 and result['reserved_cents'] == 126 and result['max_cents'] == 150
    assert result['all_generated'] and result['all_dimensions_match'] and result['all_models_match']
    assert len([r for r in seen if r.method == 'POST']) == 9
    for panel in (1, 2, 3):
        triple = [r for r in result['rows'] if r['panel'] == panel]
        assert len(triple) == 3
        assert len({r['prompt_sha256'] for r in triple}) == len({r['reference_sha256'] for r in triple}) == 1
    for file in root.glob('*.json'):
        for provider in MODELS:
            assert f'private-{provider}-key' not in file.read_text()


def test_low_budget_blocks_all_calls_and_files(tmp_path):
    root = tmp_path / 'out'
    with pytest.raises(ValueError, match='Budget'):
        asyncio.run(evaluate(*arguments(root), budget_cents=125))
    assert not root.exists()


def test_timeout_never_resubmits_and_existing_root_blocks_rerun(tmp_path):
    calls = []

    def handle(request):
        if request.method == 'GET':
            return httpx.Response(401)
        calls.append(request)
        raise httpx.ReadTimeout('synthetic', request=request)

    args = arguments(tmp_path / 'out')
    result = asyncio.run(evaluate(*args, transport=httpx.MockTransport(handle)))
    assert len(calls) == result['requests'] == 9 and not result['all_generated']
    with pytest.raises(FileExistsError):
        asyncio.run(evaluate(*args, transport=httpx.MockTransport(handle)))
    assert len(calls) == 9


def test_preflight_failure_sends_no_paid_request(tmp_path):
    def handle(request):
        assert request.method == 'GET'
        raise httpx.ConnectTimeout('synthetic', request=request)

    result = asyncio.run(evaluate(*arguments(tmp_path / 'out'), transport=httpx.MockTransport(handle)))
    assert result['requests'] == 0 and not result['all_generated']


def test_wrong_returned_model_does_not_pass_model_validation(tmp_path):
    image = picture()

    def handle(request):
        if request.method == 'GET':
            return httpx.Response(401) if request.url.path == '/' else httpx.Response(200, content=image)
        payload = json.loads(request.content)
        if payload['model'].startswith('qwen'):
            return httpx.Response(200, json={'output': {'choices': [
                {'message': {'content': [{'image': 'https://test.oss-cn-beijing.aliyuncs.com/a.jpg'}]}}]}})
        return httpx.Response(200, json={'model': 'wrong-model', 'data': [
            {'url': 'https://test.tos-cn-beijing.volces.com/a.jpg'}]})

    result = asyncio.run(evaluate(*arguments(tmp_path / 'out'), transport=httpx.MockTransport(handle)))
    assert result['all_generated'] and not result['all_models_match']
