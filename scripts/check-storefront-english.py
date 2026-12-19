"""Check rendered EasyStore copy against the existing You Zi Music EN dictionaries.
Input is a local export of published EasyStore products. No store writes or page uploads.
"""
import argparse
import json
import re
from collections import defaultdict
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote

CJK = re.compile(r'[\u3400-\u9fff]')
SKIP = set('script style noscript template textarea pre code svg iframe'.split())
VOID = set('area base br col embed hr img input link meta param source track wbr'.split())


def key(text):
    return ' '.join((text or '').split())


def shard(text, count):
    value = 2166136261
    for byte in text.encode('utf-8'):
        value = ((value ^ byte) * 16777619) & 0xffffffff
    return value % count


class Copy(HTMLParser):
    def __init__(self, collect):
        super().__init__(convert_charrefs=True)
        self.collect = collect
        self.hidden = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if self.hidden or tag in SKIP or attrs.get('translate') == 'no' or attrs.get('contenteditable') == 'true':
            if tag not in VOID:
                self.hidden.append(tag)
            return
        for name in ('title', 'alt', 'placeholder', 'aria-label', 'data-label'):
            self.collect(name, attrs.get(name))

    def handle_endtag(self, tag):
        if tag in self.hidden:
            del self.hidden[len(self.hidden) - 1 - self.hidden[::-1].index(tag):]

    def handle_data(self, text):
        if not self.hidden:
            self.collect('body', text)


def audit(products, directory, core=None):
    if not products:
        raise ValueError('Empty product export')
    missing = defaultdict(list)
    cache = {}

    def dictionary(name):
        if name not in cache:
            cache[name] = json.loads((directory / (name + '.json')).read_text(encoding='utf-8'))
        return cache[name]

    shared = dictionary('shared')
    checked = 0
    for item in products:
        if item.get('is_published') is False:
            continue
        checked += 1
        page = dictionary('p' + str(shard('/products/' + unquote(item['handle']).rstrip('/'), 128)))

        def check(field, text):
            zh = key(text)
            if not CJK.search(zh):
                return
            translated = (core or {}).get(zh) or page.get(zh) or shared.get(zh)
            if not translated:
                translated = dictionary('t' + str(shard(zh, 64))).get(zh)
            if not key(translated) or CJK.search(translated) or translated.strip() == zh:
                ref = [item['id'], field]
                if ref not in missing[zh]:
                    missing[zh].append(ref)

        if not key(item['title']):
            raise ValueError('Missing title for ' + str(item['id']))
        check('title', item['title'])
        if CJK.search(item['title']):
            check('tab', key(item['title']) + ' – 柚子樂器/Yamaha音樂教室')
        for field in ('description', 'metafields_global_title_tag', 'metafields_global_description_tag'):
            check(field, item.get(field))
        for field in ('variant_types', 'variant_options', 'variants'):
            for option in item.get(field) or []:
                check(field, option.get('name'))
                if field == 'variants' and CJK.search(option.get('name') or ''):
                    check('selector', key(option['name']) + ' -')
        reader = Copy(check)
        reader.feed(item['body_html'] or '')
        reader.close()
    if not checked:
        raise ValueError('No published products')
    return checked, dict(missing)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('products', type=Path)
    parser.add_argument('dictionary', type=Path)
    parser.add_argument('--core', type=Path, help='Optional JSON dictionary from the live storefront language switcher')
    parser.add_argument('--report', type=Path, required=True)
    args = parser.parse_args()
    data = json.loads(args.products.read_text(encoding='utf-8-sig'))
    if isinstance(data, dict):
        if data.get('page_count', 1) > 1:
            parser.error('Combine all product pages before the full catalogue audit')
        data = data['products']
    core = json.loads(args.core.read_text(encoding='utf-8-sig')) if args.core else None
    count, missing = audit(data, args.dictionary, core)
    args.report.write_text(json.dumps({'published': count, 'missing': missing}, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f'{count} published products, {len(missing)} missing English strings')
    raise SystemExit(1 if missing else 0)
