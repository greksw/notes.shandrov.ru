"""Reject private build artifacts before CI publishes dist. Never print matches."""
import re
from pathlib import Path

# Keep the path policy in sync with infra/caddy/Caddyfile.
PATH = re.compile(r'(?i)(?:^|/)(?:\.(?:env|netrc|pypirc|npmrc|git|svn|hg|ssh|aws|docker|htpasswd|htaccess)(?:$|[./~_-])|(?:secrets?\.json|credentials\.json|id_rsa|id_ed25519)(?:$|[./~_-])|[^/]+\.(?:pem|p12|pfx|key|jks|kdbx|sql)(?:$|[.~]))')
TOKEN = re.compile(
    rb'-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----'
    rb'|\bgh[pousr]_[a-zA-Z0-9]{36,}\b|\bgithub_pat_[a-zA-Z0-9_]{70,}\b'
    rb'|\bAKIA[A-Z0-9]{16}\b|\bxox[baprs]-[a-zA-Z0-9-]{20,}'
)


def has_token(path):
    tail = b''
    with path.open('rb') as stream:
        while block := stream.read(262144):
            data = tail + block
            if TOKEN.search(data):
                return True
            tail = data[-512:]
    return False


def check(root):
    if root.is_symlink() or not (root / 'index.html').is_file():
        raise ValueError('Expected a static site in dist')
    files = 0
    for path in root.rglob('*'):
        name = path.relative_to(root).as_posix()
        if path.is_symlink() or PATH.search(name):
            raise ValueError(f'Forbidden path or symlink in dist: {name!r}')
        if path.is_dir():
            continue
        if not path.is_file() or has_token(path):
            raise ValueError(f'Unexpected artifact or credential pattern in dist: {name!r}')
        files += 1
    print(f'Publication check OK: {files} files')


if __name__ == '__main__':
    check(Path('dist'))
