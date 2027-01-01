"""Notify IndexNow from a successful production deployment only."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
from urllib.request import Request, HTTPRedirectHandler, build_opener
import xml.etree.ElementTree as ET

HOST = 'notes.shandrov.ru'
ORIGIN = 'https://' + HOST
KEY = 'fe8e6f99bce1c47e3f2746168177e933'
KEY_URL = f'{ORIGIN}/{KEY}.txt'
ENDPOINT = 'https://api.indexnow.org/indexnow'


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def valid(url):
    # The two Astro sites exclusively use clean, trailing-slash ASCII paths.
    return url.startswith(ORIGIN + '/') and re.fullmatch(
        r'(?:[A-Za-z0-9_-]+/)*', url[len(ORIGIN) + 1:])


def manifest(root):
    pages = {}
    for loc in ET.parse(root / 'sitemap.xml').findall('{*}url/{*}loc'):
        url = loc.text
        if not valid(url) or url in pages:
            raise ValueError('Unexpected sitemap entry')
        page = root / url[len(ORIGIN) + 1:] / 'index.html'
        # Include metadata and links but ignore Astro stylesheet fingerprints.
        html = re.sub(rb'<link\b[^>]*rel="stylesheet"[^>]*>', b'', page.read_bytes())
        pages[url] = sha256(html).hexdigest()
    if not pages:
        raise ValueError('Empty sitemap')
    return pages


def changes(old, new):
    if not isinstance(old, dict) or not old or not all(valid(u) for u in old):
        raise ValueError('Invalid previous release')
    return sorted(u for u in old.keys() | new.keys() if old.get(u) != new.get(u))


def notify(old, new, opener):
    urls = changes(old, new)
    if not urls:
        print('IndexNow: no changes')
        return
    if len(urls) > 10000:
        raise ValueError('IndexNow batch limit exceeded')
    with opener.open(KEY_URL, timeout=12) as response:
        if response.status != 200 or response.read(256).strip() != KEY.encode():
            raise ValueError('Published IndexNow key mismatch')
    payload = dict(host=HOST, key=KEY, keyLocation=KEY_URL, urlList=urls)
    request = Request(ENDPOINT, data=json.dumps(payload).encode(),
                      headers={'Content-Type': 'application/json; charset=utf-8'})
    with opener.open(request, timeout=20) as response:
        if response.status not in (200, 202):
            raise RuntimeError(f'IndexNow HTTP {response.status}')
        print(f'IndexNow HTTP {response.status}, {len(urls)} URLs')
        if response.status == 202:
            print('Key verification pending')
        print(*urls, sep='\n')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--publish', action='store_true')
    parser.add_argument('previous', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    current = manifest(Path('dist'))
    previous = args.previous.read_text()
    if previous == 'INITIAL\n':
        print(f'First deployment: recording {len(current)} pages without a bulk ping')
    elif args.publish:
        notify(json.loads(previous), current, build_opener(NoRedirects()))
    else:
        print(*changes(json.loads(previous), current), sep='\n')
    args.output.write_text(json.dumps(current, sort_keys=True) + '\n')


if __name__ == '__main__':
    main()
