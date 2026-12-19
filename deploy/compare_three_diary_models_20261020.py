"""Final bounded three-model comparison, never changes production."""
import argparse
import asyncio
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import re
import time
from urllib.parse import urlsplit

import httpx
from PIL import Image, ImageOps


MODELS = {'qwen': 'qwen-image-2.1-turbo', 'seedream': 'doubao-seedream-4-0-250828', 'flash': 'doubao-seedream-5-0-flash-260915'}
COST_CENTS = {'qwen': 10, 'seedream': 20, 'flash': 12}
DIARY = (
    '傍晚结束工作，我侧身坐在办公桌前，双膝弯曲，一手捧着白色水杯，'
    '转头看向窗外渐暗的城市，眉头微蹙，觉得有些疲惫。'
    '走出办公楼后，我沿人行道向左迈步，抬头望向晚霞，露出开心的笑容。'
    '回家后，我站在厨房灶台前，右手拿筷子搅动锅里的面条，'
    '低头看着热气，嘴角轻轻上扬；旁边的平底锅里有一个煎蛋。'
)
SCENES = [
    {'id': 1, 'scene': '傍晚办公室，书桌、合上的笔记本电脑、椅子，窗外城市渐暗。',
     'action': '主角侧身坐在椅子上，双膝弯曲，一手捧白色水杯，转头看向窗外而不是镜头。眉头微蹙，显得疲惫。',
     'framing': '从侧面拍摄的中远景，椅面、弯曲的腿和水杯完整可见。'},
    {'id': 2, 'scene': '办公楼外的人行道，天空有橙粉色晚霞。',
     'action': '主角身体侧向画面左侧，向左迈步，双腿前后分开，手臂自然摆动；抬头看向天空而不是镜头，露出开心的笑容。',
     'framing': '侧面全身远景，双脚完整可见。'},
    {'id': 3, 'scene': '家中厨房的灶台前，锅里是热面条，旁边平底锅里有一个煎蛋，热气升起。',
     'action': '主角站在灶台前，右手用筷子搅面，低头看向锅里的面条而不是镜头，嘴角轻轻上扬，神情放松。',
     'framing': '从侧前方拍摄的中景，手、筷子、面锅和煎蛋完整可见。'},
]


def prompt_for(scene):
    return (
        f'根据以下匿名日记绘制其中一个瞬间，整张图只表现本张场景。日记原文：{DIARY}\n'
        f'本张地点与物件：{scene["scene"]}\n本张身体动作、视线与表情：{scene["action"]}\n'
        f'构图：{scene["framing"]}\n'
        '主角为同一名成年女性：长卷深棕发、奶油色针织裙、琥珀色耳饰、酒红色发带。'
        '参考头像只用于人物身份、五官和发型；不继承正面朝向、眼神、表情或背景。'
        '风格统一为细腻温柔的水彩日记插画，纸张纹理，横幅4:3。'
        '人物身份保持一致，但姿态、目光与情绪必须按照本张动作重新绘制。'
        '只画一个主角；无字幕、气泡、可读文字、水印；不重复肢体，只输出一张图。'
    )


def reference_data(data):
    if len(data) > 10 * 1024 * 1024:
        raise ValueError('Oversized reference')
    with Image.open(io.BytesIO(data)) as image:
        image = ImageOps.exif_transpose(image)
        image.thumbnail((1024, 1024))
        output = io.BytesIO()
        image.convert('RGB').save(output, 'JPEG', quality=85)
    normalized = output.getvalue()
    return normalized, 'data:image/jpeg;base64,' + base64.b64encode(normalized).decode('ascii')


def payload_for(provider, prompt, reference):
    if provider == 'qwen':
        return {'model': MODELS[provider],
                'input': {'messages': [{'role': 'user', 'content': [{'image': reference}, {'text': prompt}]}]},
                'parameters': {'size': '2048*1536', 'n': 1, 'watermark': False,
                               'prompt_extend': True, 'prompt_extend_mode': 'direct', 'enable_thinking': True}}
    if provider in ('seedream', 'flash'):
        payload = {'model': MODELS[provider], 'prompt': prompt, 'image': [reference], 'size': '2048x1536',
                   'watermark': False, 'response_format': 'url', 'optimize_prompt_options': {'mode': 'standard'}}
        if provider == 'seedream':
            payload.update(stream=False, sequential_image_generation='disabled')
        return payload
    raise ValueError('Unknown provider')


def checked_url(url, provider):
    parsed = urlsplit(url)
    host = parsed.hostname or ''
    valid = (re.fullmatch(r'[a-z0-9-]+\.oss-[a-z0-9-]+\.aliyuncs\.com', host)
             if provider == 'qwen' else host.endswith('.tos-cn-beijing.volces.com'))
    if parsed.scheme != 'https' or parsed.username or parsed.password or parsed.port not in (None, 443) or not valid:
        raise ValueError('Unexpected result destination')
    return url


async def evaluate(root, reference_bytes, endpoints, keys, *, panel_count=3, budget_cents=150, transport=None):
    if panel_count not in (1, 3) or not 0 < budget_cents <= 150:
        raise ValueError('Invalid bounded evaluation')
    planned_cost = panel_count * sum(COST_CENTS.values())
    if planned_cost > budget_cents:
        raise ValueError('Budget below planned reservation')
    normalized, reference = reference_data(reference_bytes)
    for provider in MODELS:
        if not keys[provider]:
            raise ValueError('Missing provider credential')
    root.mkdir(parents=True, mode=0o700, exist_ok=False)
    (root / 'reference.jpg').write_bytes(normalized)
    (root / 'diary.txt').write_text(DIARY, encoding='utf-8')
    plan = {'models': MODELS, 'image_size': [2048, 1536], 'panel_count': panel_count,
            'max_calls': panel_count * len(MODELS), 'reserved_cents': planned_cost, 'max_cents': budget_cents,
            'reference_sha256': hashlib.sha256(normalized).hexdigest(), 'seed_policy': 'omitted on all three',
            'model_specific': {'qwen': 'direct prompt enhancement + thinking', 'seedream': 'standard prompt optimization', 'flash': 'standard prompt optimization'},
            'anonymous_only': True, 'paid_retries': 0, 'scenes': SCENES[:panel_count]}
    (root / 'plan.json').write_text(json.dumps(plan, ensure_ascii=False, indent=2), encoding='utf-8')
    rows = []
    started = time.perf_counter()

    async def generate(provider, scene, client):
        prompt = prompt_for(scene)
        row = {'provider': provider, 'model': MODELS[provider], 'panel': scene['id'],
               'reserved_cents': COST_CENTS[provider], 'prompt_sha256': hashlib.sha256(prompt.encode()).hexdigest(),
               'reference_sha256': plan['reference_sha256'], 'start_offset_s': round(time.perf_counter() - started, 3)}
        reservation = root / f'{provider}-{scene["id"]}.reserved.json'
        with reservation.open('x', encoding='utf-8') as output:
            json.dump(row, output)
            output.flush()
            os.fsync(output.fileno())
        rows.append(row)
        (root / f'prompt-{scene["id"]}.txt').write_text(prompt, encoding='utf-8')
        payload = payload_for(provider, prompt, reference)
        # Contains anonymous image/prompt only; never store request headers.
        (root / f'{provider}-{scene["id"]}.payload.json').write_text(json.dumps(payload, ensure_ascii=False), encoding='utf-8')
        began = time.perf_counter()
        try:
            async with asyncio.timeout(180):
                response = await client.post(endpoints[provider], json=payload,
                                             headers={'Authorization': 'Bearer ' + keys[provider]}, follow_redirects=False)
                row['post_s'] = round(time.perf_counter() - began, 3)
                response.raise_for_status()
                body = response.json()
                row['request_id'] = body.get('request_id') or response.headers.get('x-request-id')
                row['usage'] = body.get('usage')
                row['returned_model'] = body.get('model')
                row['model_matches'] = (body.get('model') in (None, MODELS[provider]) if provider == 'qwen' else body.get('model') == MODELS[provider])
                if provider == 'qwen':
                    output = body['output']
                    row['rewrite_status'] = output.get('rewrite_status')
                    urls = [c['image'] for c in output['choices'][0]['message']['content'] if 'image' in c]
                else:
                    urls = [c['url'] for c in body['data'] if 'url' in c]
                if len(urls) != 1:
                    raise ValueError('Expected one generated image')
                download_at = time.perf_counter()
                image_response = await client.get(checked_url(urls[0], provider), follow_redirects=False)
                image_response.raise_for_status()
                data = image_response.content
                row['download_s'] = round(time.perf_counter() - download_at, 3)
                if len(data) > 30 * 1024 * 1024:
                    raise ValueError('Oversized result')
                with Image.open(io.BytesIO(data)) as image:
                    image.load()
                    row['size'] = list(image.size)
                    suffix = '.jpg' if image.format == 'JPEG' else '.png'
                filename = f'{provider}-{scene["id"]}' + suffix
                (root / filename).write_bytes(data)
                row.update(ok=True, file=filename, dimensions_match=row['size'] == [2048, 1536],
                           image_sha256=hashlib.sha256(data).hexdigest())
        except Exception as error:
            row.update(ok=False, error_class=type(error).__name__)
            if isinstance(error, httpx.HTTPStatusError):
                row['http_status'] = error.response.status_code
        finally:
            row['total_s'] = round(time.perf_counter() - began, 3)
            (root / f'{provider}-{scene["id"]}.result.json').write_text(json.dumps(row, indent=2), encoding='utf-8')
            print(json.dumps({k: row[k] for k in ('provider', 'panel', 'ok', 'total_s') if k in row}), flush=True)

    actual_transport = transport if transport is not None else httpx.AsyncHTTPTransport(retries=0, local_address='0.0.0.0')
    async with httpx.AsyncClient(transport=actual_transport, timeout=httpx.Timeout(175, connect=10)) as client:
        try:
            # Free GETs warm connections uniformly; no credentials and no image generation.
            await asyncio.gather(*(client.get('https://' + urlsplit(endpoints[provider]).netloc + '/', follow_redirects=False)
                                   for provider in MODELS for _ in range(panel_count)))
        except httpx.HTTPError as error:
            failure = {'requests': 0, 'all_generated': False, 'all_dimensions_match': False,
                       'all_models_match': False, 'preflight_error': type(error).__name__,
                       'reserved_cents': planned_cost, 'max_cents': budget_cents, 'rows': []}
            (root / 'summary.json').write_text(json.dumps(failure, indent=2))
            return failure
        started = time.perf_counter()
        # All nine paid calls start in one window, three per model; no planners or crops.
        await asyncio.gather(*(generate(provider, scene, client)
                               for scene in SCENES[:panel_count] for provider in MODELS))
    summary = {'requests': len(rows), 'reserved_cents': sum(row['reserved_cents'] for row in rows),
               'max_cents': budget_cents, 'wall_s': round(time.perf_counter() - started, 3),
               'all_generated': all(row.get('ok') for row in rows),
               'all_dimensions_match': all(row.get('dimensions_match') for row in rows),
               'all_models_match': all(row.get('model_matches') for row in rows),
               'rows': rows, 'quality_review': 'pending visual inspection'}
    (root / 'summary.json').write_text(json.dumps(summary, indent=2), encoding='utf-8')
    return summary


def main():
    from voonie.backend.app.core.config import Settings

    parser = argparse.ArgumentParser()
    parser.add_argument('root', type=Path)
    parser.add_argument('reference', type=Path)
    parser.add_argument('--panels', type=int, choices=(1, 3), default=3)
    parser.add_argument('--budget-cents', type=int, required=True)
    args = parser.parse_args()
    os.umask(0o077)
    root = args.root.resolve()
    if root.parent != Path('/opt/sites/vonnie.xyz/backups') or not root.name.startswith('tri-model-comparison-'):
        raise ValueError('Unexpected evaluation directory')
    settings = Settings(_env_file='/opt/sites/vonnie.xyz/backend/.env')
    if settings.ARK_BASE_URL.rstrip('/') != 'https://ark.cn-beijing.volces.com/api/v3':
        raise ValueError('Unexpected Ark endpoint')
    workspace = settings.DASHSCOPE_IMAGE_WORKSPACE_ID or settings.DASHSCOPE_WORKSPACE_ID
    host = f'{workspace}.cn-beijing.maas.aliyuncs.com' if workspace else 'dashscope.aliyuncs.com'
    result = asyncio.run(evaluate(root, args.reference.read_bytes(), {
        'qwen': f'https://{host}/api/v1/services/aigc/multimodal-generation/generation',
        'seedream': settings.ARK_BASE_URL.rstrip('/') + '/images/generations',
        'flash': settings.ARK_BASE_URL.rstrip('/') + '/images/generations',
    }, {'qwen': settings.DASHSCOPE_API_KEY, 'seedream': settings.ARK_API_KEY, 'flash': settings.ARK_API_KEY},
        panel_count=args.panels, budget_cents=args.budget_cents))
    print(json.dumps({k: v for k, v in result.items() if k != 'rows'}), flush=True)
    if not (result['all_generated'] and result['all_dimensions_match'] and result['all_models_match']):
        raise SystemExit(1)


if __name__ == '__main__':
    main()
