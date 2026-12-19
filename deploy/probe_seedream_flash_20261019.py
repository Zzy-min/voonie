"""A fresh, bounded Flash probe using the preceding anonymous comparison inputs."""
import argparse
import asyncio
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import time
from urllib.parse import urlsplit

import httpx
from PIL import Image


MODEL = 'doubao-seedream-5-0-flash-260915'
ENDPOINT = 'https://ark.cn-beijing.volces.com/api/v3/images/generations'


def load_payloads(source, count):
    if count not in (1, 3):
        raise ValueError('Only one or three approved images')
    payloads = []
    for number in range(1, count + 1):
        payload = json.loads((source / f'seedream-{number}.payload.json').read_text())
        if (payload['model'] != 'doubao-seedream-4-0-250828' or payload['size'] != '2048x1536'
                or len(payload['image']) != 1 or not payload['image'][0].startswith('data:image/jpeg;base64,')
                or payload['watermark'] is not False or payload['response_format'] != 'url'
                or payload['optimize_prompt_options'] != {'mode': 'standard'}):
            raise ValueError('Unexpected source comparison')
        payload['model'] = MODEL
        payload.pop('sequential_image_generation', None)
        payload.pop('stream', None)
        payloads.append(payload)
    return payloads


async def probe(root, source, key, *, count=3, budget_cents=50, transport=None):
    if count not in (1, 3) or not 0 < budget_cents <= 50 or count * 12 > budget_cents:
        raise ValueError('Probe budget exceeded')
    if not key:
        raise ValueError('Missing credential')
    payloads = load_payloads(source, count)
    root.mkdir(parents=True, mode=0o700, exist_ok=False)
    plan = {'model': MODEL, 'max_requests': count, 'reserved_cents': count * 12,
            'max_cents': budget_cents, 'anonymous_only': True, 'paid_retries': 0,
            'size': [2048, 1536], 'per_request_timeout_s': 180,
            'purpose': 'Current request latency, not proof of global service recovery'}
    with (root / 'budget.json').open('x') as output:
        json.dump(plan, output, indent=2)
        output.flush()
        os.fsync(output.fileno())
    rows = []
    started = time.perf_counter()

    async with httpx.AsyncClient(transport=transport, timeout=httpx.Timeout(175, connect=10)) as client:
        try:
            await asyncio.gather(*(client.get('https://ark.cn-beijing.volces.com/', follow_redirects=False)
                                   for _ in payloads))
        except httpx.HTTPError as error:
            result = {'requests': 0, 'preflight_error': type(error).__name__, 'all_generated': False,
                      'all_dimensions_match': False, 'rows': [], **plan}
            (root / 'summary.json').write_text(json.dumps(result, indent=2))
            return result

        async def one(number, payload):
            ref = base64.b64decode(payload['image'][0].split(',', 1)[1], validate=True)
            row = {'panel': number, 'model': MODEL, 'reserved_cents': 12,
                   'prompt_sha256': hashlib.sha256(payload['prompt'].encode()).hexdigest(),
                   'reference_sha256': hashlib.sha256(ref).hexdigest()}
            with (root / f'flash-{number}.reserved.json').open('x') as output:
                json.dump(row, output)
                output.flush()
                os.fsync(output.fileno())
            (root / f'flash-{number}.payload.json').write_text(json.dumps(payload, ensure_ascii=False), encoding='utf-8')
            (root / f'prompt-{number}.txt').write_text(payload['prompt'], encoding='utf-8')
            began = time.perf_counter()
            try:
                async with asyncio.timeout(180):
                    response = await client.post(ENDPOINT, json=payload,
                                                 headers={'Authorization': 'Bearer ' + key}, follow_redirects=False)
                    row['post_s'] = round(time.perf_counter() - began, 3)
                    row['http_status'] = response.status_code
                    if response.is_error:
                        try:
                            error = response.json().get('error', {})
                            if isinstance(error, dict):
                                row['provider_error_code'] = str(error.get('code', 'unknown'))[:120]
                        except ValueError:
                            pass
                    response.raise_for_status()
                    body = response.json()
                    row.update(returned_model=body.get('model'), usage=body.get('usage'),
                               request_id=body.get('request_id') or response.headers.get('x-request-id'))
                    if len(body['data']) != 1:
                        raise ValueError('Expected one output')
                    url = body['data'][0]['url']
                    parsed = urlsplit(url)
                    if (parsed.scheme != 'https' or parsed.username or parsed.password
                            or parsed.port not in (None, 443)
                            or not (parsed.hostname or '').endswith('.tos-cn-beijing.volces.com')):
                        raise ValueError('Unexpected result destination')
                    download_at = time.perf_counter()
                    image_response = await client.get(url, follow_redirects=False)
                    image_response.raise_for_status()
                    data = image_response.content
                    row['download_s'] = round(time.perf_counter() - download_at, 3)
                    if len(data) > 30 * 1024 * 1024:
                        raise ValueError('Oversized image')
                    with Image.open(io.BytesIO(data)) as image:
                        image.load()
                        row['size'] = list(image.size)
                        suffix = '.jpg' if image.format == 'JPEG' else '.png'
                    filename = f'flash-{number}' + suffix
                    with (root / filename).open('xb') as output:
                        output.write(data)
                    row.update(ok=True, file=filename, dimensions_match=row['size'] == [2048, 1536],
                               model_matches=row['returned_model'] == MODEL,
                               image_sha256=hashlib.sha256(data).hexdigest())
            except Exception as error:
                row.update(ok=False, error_class=type(error).__name__)
            finally:
                row['total_s'] = round(time.perf_counter() - began, 3)
                (root / f'flash-{number}.result.json').write_text(json.dumps(row, indent=2))
                rows.append(row)
                print(json.dumps(row), flush=True)

        await asyncio.gather(*(one(n, payload) for n, payload in enumerate(payloads, 1)))
    result = {**plan, 'requests': len(rows), 'rows': rows, 'wall_s': round(time.perf_counter() - started, 3),
              'all_generated': all(row.get('ok') for row in rows),
              'all_dimensions_match': all(row.get('dimensions_match') for row in rows),
              'all_models_match': all(row.get('model_matches') for row in rows)}
    (root / 'summary.json').write_text(json.dumps(result, indent=2))
    return result


def main():
    from voonie.backend.app.core.config import Settings

    parser = argparse.ArgumentParser()
    parser.add_argument('root', type=Path)
    parser.add_argument('--count', type=int, choices=(1, 3), default=3)
    parser.add_argument('--budget-cents', type=int, required=True)
    args = parser.parse_args()
    os.umask(0o077)
    root = args.root.resolve()
    if root.parent != Path('/opt/sites/vonnie.xyz/backups') or not root.name.startswith('flash-recheck-'):
        raise ValueError('Unexpected probe directory')
    source = Path('/opt/sites/vonnie.xyz/backups/diary-model-comparison-20261019-215336')
    settings = Settings(_env_file='/opt/sites/vonnie.xyz/backend/.env')
    result = asyncio.run(probe(root, source, settings.ARK_API_KEY, count=args.count, budget_cents=args.budget_cents))
    print(json.dumps({k: v for k, v in result.items() if k != 'rows'}), flush=True)
    if not (result['all_generated'] and result['all_dimensions_match'] and result.get('all_models_match')):
        raise SystemExit(1)


if __name__ == '__main__':
    main()
