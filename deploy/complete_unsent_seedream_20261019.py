"""Complete only the three ConnectTimeout slots; never repeat an accepted POST."""
import asyncio
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import time
from urllib.parse import urlsplit

import httpx
from PIL import Image


def validate_slots(root):
    summary = json.loads((root / 'summary.json').read_text())
    plan = json.loads((root / 'plan.json').read_text())
    if (summary['requests'] != 6 or summary['reserved_cents'] != 90 or plan['max_cents'] != 100
            or plan['panel_count'] != 3 or len(summary['rows']) != 6):
        raise ValueError('Not the approved six-image comparison')
    slots = []
    for panel in (1, 2, 3):
        pair = [r for r in summary['rows'] if r['panel'] == panel]
        if len(pair) != 2:
            raise ValueError('Unexpected panel pair')
        qwen = next(r for r in pair if r['provider'] == 'qwen')
        failed = next(r for r in pair if r['provider'] == 'seedream')
        if (not qwen.get('ok') or failed.get('ok') or failed.get('error_class') != 'ConnectTimeout'
                or 'post_s' in failed or 'request_id' in failed):
            raise ValueError('Only pre-request connection timeouts may be completed')
        payload = json.loads((root / f'seedream-{panel}.payload.json').read_text())
        if (payload['model'] != 'doubao-seedream-4-0-250828' or payload['size'] != '2048x1536'
                or payload['sequential_image_generation'] != 'disabled' or len(payload['image']) != 1
                or payload['watermark'] is not False or payload['response_format'] != 'url'
                or payload['optimize_prompt_options'] != {'mode': 'standard'}):
            raise ValueError('Comparison payload changed')
        if hashlib.sha256(payload['prompt'].encode()).hexdigest() != qwen['prompt_sha256']:
            raise ValueError('Prompt changed')
        reference = 'data:image/jpeg;base64,'
        if not payload['image'][0].startswith(reference):
            raise ValueError('Unexpected reference encoding')
        import base64
        data = base64.b64decode(payload['image'][0][len(reference):], validate=True)
        if hashlib.sha256(data).hexdigest() != qwen['reference_sha256']:
            raise ValueError('Reference changed')
        slots.append((panel, payload, failed))
    return slots


async def complete(root, key, *, transport=None):
    if not key:
        raise ValueError('Missing credential')
    slots = validate_slots(root)
    with (root / 'connection-recovery-once.json').open('x') as output:
        json.dump({'slots': [s[0] for s in slots], 'prior_error': 'ConnectTimeout',
                   'max_new_outputs': 3, 'existing_qwen_outputs': 3, 'total_reserved_cents': 90,
                   'max_cents': 100, 'note': 'Resume unsent slots; no accepted generation request is retried'}, output)
        output.flush()
        os.fsync(output.fileno())
    rows = []
    started = time.perf_counter()
    async with httpx.AsyncClient(transport=transport, timeout=httpx.Timeout(175, connect=10)) as client:
        # Authentication-free GETs cannot generate images; confirm three connections first.
        await asyncio.gather(*(client.get('https://ark.cn-beijing.volces.com/', follow_redirects=False)
                               for _ in slots))

        async def one(panel, payload, failed):
            began = time.perf_counter()
            row = {k: failed[k] for k in ('provider', 'model', 'panel', 'prompt_sha256', 'reference_sha256')}
            row.update(resumed_after='ConnectTimeout', prior_connect_s=failed['total_s'])
            try:
                async with asyncio.timeout(180):
                    response = await client.post('https://ark.cn-beijing.volces.com/api/v3/images/generations',
                                                 json=payload, headers={'Authorization': 'Bearer ' + key},
                                                 follow_redirects=False)
                    row['post_s'] = round(time.perf_counter() - began, 3)
                    response.raise_for_status()
                    body = response.json()
                    row.update(request_id=body.get('request_id') or response.headers.get('x-request-id'),
                               returned_model=body.get('model'), usage=body.get('usage'))
                    if len(body['data']) != 1:
                        raise ValueError('Expected one output')
                    url = body['data'][0]['url']
                    parsed = urlsplit(url)
                    if (parsed.scheme != 'https' or parsed.username or parsed.password
                            or parsed.port not in (None, 443)
                            or not (parsed.hostname or '').endswith('.tos-cn-beijing.volces.com')):
                        raise ValueError('Unexpected result destination')
                    before_download = time.perf_counter()
                    result = await client.get(url, follow_redirects=False)
                    result.raise_for_status()
                    data = result.content
                    row['download_s'] = round(time.perf_counter() - before_download, 3)
                    if len(data) > 30 * 1024 * 1024:
                        raise ValueError('Oversized result')
                    with Image.open(io.BytesIO(data)) as image:
                        image.load()
                        row['size'] = list(image.size)
                        suffix = '.jpg' if image.format == 'JPEG' else '.png'
                    filename = f'seedream-{panel}' + suffix
                    with (root / filename).open('xb') as output:
                        output.write(data)
                    row.update(ok=True, file=filename, dimensions_match=row['size'] == [2048, 1536],
                               image_sha256=hashlib.sha256(data).hexdigest())
            except Exception as error:
                row.update(ok=False, error_class=type(error).__name__)
                if isinstance(error, httpx.HTTPStatusError):
                    row['http_status'] = error.response.status_code
            finally:
                row['total_s'] = round(time.perf_counter() - began, 3)
                (root / f'seedream-{panel}.completion.json').write_text(json.dumps(row, indent=2))
                rows.append(row)
                print(json.dumps(row), flush=True)

        await asyncio.gather(*(one(*slot) for slot in slots))
    summary = {'rows': rows, 'all_generated': all(r.get('ok') for r in rows),
               'all_dimensions_match': all(r.get('dimensions_match') for r in rows),
               'wall_s': round(time.perf_counter() - started, 3), 'new_post_attempts': 3,
               'expected_total_output_cents': 90, 'max_cents': 100}
    (root / 'connection-recovery-summary.json').write_text(json.dumps(summary, indent=2))
    return summary


def main():
    from voonie.backend.app.core.config import Settings

    os.umask(0o077)
    root = Path(sys.argv[1]).resolve()
    if root != Path('/opt/sites/vonnie.xyz/backups/diary-model-comparison-20261019-215336'):
        raise ValueError('Unexpected approved output directory')
    settings = Settings(_env_file='/opt/sites/vonnie.xyz/backend/.env')
    summary = asyncio.run(complete(root, settings.ARK_API_KEY))
    if not summary['all_generated'] or not summary['all_dimensions_match']:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
