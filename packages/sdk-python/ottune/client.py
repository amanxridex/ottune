import hashlib
import hmac
import json
import time
import urllib.error
import urllib.request
from typing import Any, Dict, Optional


class OttuneError(Exception):
    def __init__(self, code: str, message: str, status: int = 0, details: Any = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status
        self.details = details


class _PayClient:
    def __init__(self, root: "Ottune") -> None:
        self._root = root

    def create(
        self,
        amount_credits: int,
        description: str = "",
        merchant_reference: str = "",
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        return self._root._request(
            "POST",
            "/api/v1/pay/payment-intents",
            {
                "amountCredits": amount_credits,
                "description": description,
                "merchantReference": merchant_reference,
            },
            idempotency_key=idempotency_key,
        )

    def retrieve(self, payment_id: str) -> Dict[str, Any]:
        return self._root._request("GET", f"/api/v1/pay/payment-intents/{payment_id}")

    def capture(self, payment_id: str) -> Dict[str, Any]:
        return self._root._request("POST", f"/api/v1/pay/payment-intents/{payment_id}/capture")

    def cancel(self, payment_id: str) -> Dict[str, Any]:
        return self._root._request("POST", f"/api/v1/pay/payment-intents/{payment_id}/cancel")

    def refund(
        self,
        payment_id: str,
        amount_credits: int,
        reason: str = "",
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        return self._root._request(
            "POST",
            f"/api/v1/pay/payment-intents/{payment_id}/refund",
            {"amountCredits": amount_credits, "reason": reason},
            idempotency_key=idempotency_key,
        )


class _PaymentLinksClient:
    def __init__(self, root: "Ottune") -> None:
        self._root = root

    def create(self, product_name: str, amount_credits: int, description: str = "") -> Dict[str, Any]:
        return self._root._request(
            "POST",
            "/api/v1/pay/payment-links",
            {"productName": product_name, "amountCredits": amount_credits, "description": description},
        )

    def list(self) -> Dict[str, Any]:
        return self._root._request("GET", "/api/v1/pay/payment-links")


class _MerchantClient:
    def __init__(self, root: "Ottune") -> None:
        self._root = root

    def get_balance(self) -> Dict[str, Any]:
        return self._root._request("GET", "/api/v1/pay/balance")

    def list_transactions(self) -> Dict[str, Any]:
        return self._root._request("GET", "/api/v1/pay/transactions")


class _WebhooksClient:
    @staticmethod
    def verify_signature(
        raw_body: str,
        signature: str,
        timestamp: int,
        secret: str,
        tolerance_seconds: int = 300,
    ) -> bool:
        now = int(time.time())
        if abs(now - int(timestamp)) > tolerance_seconds:
            return False
        signed = f"{timestamp}.{raw_body}".encode("utf-8")
        expected = hmac.new(secret.encode("utf-8"), signed, hashlib.sha256).hexdigest()
        return hmac.compare_digest(expected, signature)

    @classmethod
    def construct_event(
        cls,
        raw_body: str,
        signature: str,
        timestamp: int,
        secret: str,
        tolerance_seconds: int = 300,
    ) -> Dict[str, Any]:
        if not cls.verify_signature(raw_body, signature, timestamp, secret, tolerance_seconds):
            raise OttuneError("INVALID_WEBHOOK_SIGNATURE", "Webhook signature or timestamp invalid", 401)
        return json.loads(raw_body)


class Ottune:
    def __init__(self, api_key: str, base_url: str = "http://localhost:3000", timeout: float = 10.0) -> None:
        if not api_key:
            raise OttuneError("INVALID_CONFIG", "api_key is required", 400)
        self.api_key = api_key.strip()
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.pay = _PayClient(self)
        self.payment_links = _PaymentLinksClient(self)
        self.merchant = _MerchantClient(self)
        self.webhooks = _WebhooksClient()

    def _request(
        self,
        method: str,
        path: str,
        body: Optional[Dict[str, Any]] = None,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {self.api_key}",
        }
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key

        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(f"{self.base_url}{path}", data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                parsed = json.loads(resp.read().decode("utf-8"))
                if not parsed.get("ok"):
                    err = parsed.get("error", {})
                    raise OttuneError(err.get("code", "API_ERROR"), err.get("message", "Request failed"), resp.status)
                return parsed.get("data", {})
        except urllib.error.HTTPError as exc:
            try:
                parsed = json.loads(exc.read().decode("utf-8"))
                err = parsed.get("error", {})
                raise OttuneError(err.get("code", f"HTTP_{exc.code}"), err.get("message", str(exc)), exc.code)
            except OttuneError:
                raise
            except Exception as inner:
                raise OttuneError(f"HTTP_{exc.code}", str(exc), exc.code) from inner
