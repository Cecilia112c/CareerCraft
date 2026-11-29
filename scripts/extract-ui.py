import json
import pathlib
import re

root = pathlib.Path(__file__).resolve().parents[1] / 'frontend/src'
strings = set()
for file in root.rglob('*'):
    if file.suffix not in ('.vue', '.ts') or file.name in ('i18n.ts', 'translateDom.ts'):
        continue
    text = file.read_text(encoding='utf-8')
    matches = re.findall(r'(?<=>)[^<>]+(?=<)', text) + re.findall(r'(?<=["\'`])[^"\'`\n]+(?=["\'`])', text)
    for match in matches:
        value = match.strip()
        if re.search(r'[\u3400-\u9fff]', value) and len(value) < 240 and not re.search(r'<|>|=>|\bconst\b', value):
            strings.add(value)
source = root / 'i18n-source.json'
source.write_text(json.dumps(sorted(strings), ensure_ascii=False, indent=2), encoding='utf-8')
print(len(strings))
