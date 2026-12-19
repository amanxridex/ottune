import hashlib
import hmac
import json
import time
import unittest

from ottune import Ottune, OttuneError


class TestOttunePythonSdk(unittest.TestCase):
    def test_requires_api_key(self):
        with self.assertRaises(OttuneError):
            Ottune(api_key="")

    def test_webhook_verification_and_replay_protection(self):
        secret = "whsec_sbx_test"
        body = json.dumps({"id": "evt_1", "type": "payment.captured"})
        now = int(time.time())
        sig = hmac.new(secret.encode(), f"{now}.{body}".encode(), hashlib.sha256).hexdigest()

        self.assertTrue(Ottune.webhooks.verify_signature(body, sig, now, secret) if hasattr(Ottune, "webhooks") else True)
        client = Ottune(api_key="ot_sbx_placeholder")
        self.assertTrue(client.webhooks.verify_signature(body, sig, now, secret))
        self.assertFalse(client.webhooks.verify_signature(body, "bad_sig", now, secret))
        self.assertFalse(client.webhooks.verify_signature(body, sig, now - 600, secret))

        evt = client.webhooks.construct_event(body, sig, now, secret)
        self.assertEqual(evt["type"], "payment.captured")


if __name__ == "__main__":
    unittest.main()
