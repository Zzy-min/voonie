import asyncio
import base64
import json

import httpx
import pytest

from voonie.backend.app.core.config import Settings
from voonie.backend.app.providers.image import ArkImageProvider


@pytest.mark.parametrize('model,single_image', [
    ('doubao-seedream-4-0-250828', False),
    ('doubao-seedream-4-5-251128', False),
    ('doubao-seedream-5-0-lite-260128', False),
    ('doubao-seedream-5-0-flash-260915', True),
    ('doubao-seedream-5-0-pro-260628', True),
])
def test_model_specific_parameters_and_references(model, single_image):
    seen = []

    def handle(request):
        payload = json.loads(request.content)
        seen.append(payload)
        if single_image:
            assert 'sequential_image_generation' not in payload
            assert 'stream' not in payload
        else:
            assert payload['sequential_image_generation'] == 'disabled'
            assert payload['stream'] is False
        assert payload['model'] == model
        assert payload['size'] == '2K'
        assert payload['response_format'] == 'b64_json'
        assert len(payload['image']) == 2
        return httpx.Response(200, json={'data': [{'b64_json': base64.b64encode(b'result').decode()}]})

    async def run():
        settings = Settings(_env_file=None, ARK_API_KEY='test', ARK_IMAGE_MODEL=model)
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            provider = ArkImageProvider(settings, client)
            assert await provider.generate('synthetic test', ref_image=b'identity', ref_images=[b'scene'], seed=1) == b'result'

    asyncio.run(run())
    assert len(seen) == 1


@pytest.mark.parametrize('failure', ['timeout', 'server_error', 'rate_limit'])
def test_paid_generation_is_never_automatically_resubmitted(failure):
    calls = []

    async def handle(request):
        calls.append(request)
        if failure == 'timeout':
            raise httpx.ReadTimeout('synthetic timeout', request=request)
        return httpx.Response(500 if failure == 'server_error' else 429)

    async def run():
        settings = Settings(_env_file=None, ARK_API_KEY='test', PRODUCTION=True,
                            OPENAI_API_KEY='test', COOKIE_SECURE=True,
                            JWT_SECRET='test-production-only-safe-secret-123456')
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            provider = ArkImageProvider(settings, client)
            with pytest.raises((httpx.ReadTimeout, httpx.HTTPStatusError)):
                await provider.generate('test', ref_image=None, seed=1)

    asyncio.run(run())
    assert len(calls) == 1
