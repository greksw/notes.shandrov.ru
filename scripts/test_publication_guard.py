import tempfile
import unittest
from pathlib import Path
from publication_guard import check


class GuardTests(unittest.TestCase):
    def test_output(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / 'index.html').write_text('Documentation about .env')
            (root / '.well-known').mkdir()
            (root / '.well-known/matrix').write_text('ok')
            check(root)
            for name in ('.env.save', '.ENV', 'secrets.json', 'id_ed25519', '.pypirc',
                         '.netrc', '.git', 'db.sql.gz', 'server.key'):
                item = root / name
                item.touch()
                with self.assertRaises(ValueError):
                    check(root)
                item.unlink()
            link = root / 'alias'
            link.symlink_to(root / 'index.html')
            with self.assertRaises(ValueError):
                check(root)
            link.unlink()
            (root / 'app.js').write_bytes(b'x' * 262140 + b'-----BEGIN OPENSSH PRIVATE KEY-----')
            with self.assertRaises(ValueError):
                check(root)
