"""One-time developer utility: translate checked-in UI strings to English."""
import json
import os
import pathlib
import time
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
settings = {}
for line in (ROOT / '.env').read_text(encoding='utf-8').splitlines():
    if '=' in line and not line.lstrip().startswith('#'):
        key, value = line.split('=', 1)
        settings[key.strip()] = value.strip().strip('"').strip("'")

source = json.loads((ROOT / 'frontend/src/i18n-source.json').read_text(encoding='utf-8'))
target = ROOT / 'frontend/src/i18n-map.json'
translations = json.loads(target.read_text(encoding='utf-8')) if target.exists() else {}
base = settings.get('LLM_BASE_URL', 'https://api.openai.com/v1').rstrip('/')
model = settings.get('LLM_MODEL_FAST', 'deepseek-chat')

for start in range(0, len(source), 24):
    pending = [s for s in source[start:start + 24] if s not in translations]
    if not pending:
        continue
    prompt = ('Translate these Chinese user-interface strings into concise, natural English. '
              'Preserve placeholders such as ${...}, {{...}}, HTML entities, IDs, punctuation used as separators, and technical terms. '
              'Return a JSON object whose keys are the original strings and values are English translations. '
              'If a string is code or already English, copy it unchanged. Strings: ' + json.dumps(pending, ensure_ascii=False))
    body = json.dumps({'model': model, 'temperature': 0, 'response_format': {'type': 'json_object'},
                       'messages': [{'role': 'user', 'content': prompt}]}, ensure_ascii=False).encode('utf-8')
    request = urllib.request.Request(base + '/chat/completions', body,
                                     {'Authorization': 'Bearer ' + settings['LLM_API_KEY'], 'Content-Type': 'application/json'})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=90) as response:
                content = json.load(response)['choices'][0]['message']['content']
            result = json.loads(content)
            translations.update({key: result[key] for key in pending if isinstance(result.get(key), str)})
            target.write_text(json.dumps(translations, ensure_ascii=False, indent=2), encoding='utf-8')
            print(f'{len(translations)}/{len(source)}', flush=True)
            break
        except Exception as exc:
            if attempt == 2:
                print(f'Batch {start} failed: {type(exc).__name__}: {exc}', flush=True)
            else:
                time.sleep(2 * (attempt + 1))
