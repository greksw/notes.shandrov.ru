from io import BytesIO
import json
import unittest
from unittest.mock import Mock
from indexnow import changes, notify, ORIGIN, KEY, ENDPOINT


class IndexNow(unittest.TestCase):
    def test_delta(self):
        a, b, c, d = [ORIGIN + x for x in ('/', '/b/', '/c/', '/d/')]
        old, new = {a:'1', b:'2', c:'3'}, {a:'1', b:'4', d:'5'}
        http = Mock()
        notify(old, old, http)
        http.open.assert_not_called()
        key, response = BytesIO(KEY.encode()), BytesIO()
        key.status, response.status = 200, 202
        http.open.side_effect = [key, response]
        notify(old, new, http)
        req = http.open.call_args.args[0]
        self.assertEqual(req.full_url, ENDPOINT)
        self.assertEqual(json.loads(req.data)['urlList'], [b, c, d])
        for bad in ('https://other.example/', ORIGIN + '/../', ORIGIN + '/?x'):
            with self.assertRaises(ValueError):
                changes({bad:'x'}, new)
        bad_key = BytesIO(b'bad')
        bad_key.status = 200
        http.open.side_effect = [bad_key]
        with self.assertRaises(ValueError):
            notify(old, new, http)
