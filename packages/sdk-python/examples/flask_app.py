"""Minimal Flask merchant webhook & checkout example using the Ottune Python SDK."""
import os
from ottune import Ottune, OttuneError

ottune = Ottune(
    api_key=os.environ.get("OTTUNE_SECRET_KEY", "ot_sbx_replace_me"),
    base_url=os.environ.get("OTTUNE_API_URL", "http://localhost:3000"),
)


def create_checkout_example():
    return ottune.pay.create(
        amount_credits=250,
        description="Demo Studio AI Pack (Sandbox)",
        idempotency_key="demo-order-001",
    )


def verify_webhook_example(raw_body: str, signature: str, timestamp: int):
    try:
        return ottune.webhooks.construct_event(
            raw_body=raw_body,
            signature=signature,
            timestamp=timestamp,
            secret=os.environ["OTTUNE_WEBHOOK_SECRET"],
        )
    except OttuneError as err:
        raise ValueError(f"Webhook rejected: {err.code}") from err
