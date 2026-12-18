"""Decode one response without retrying state-changing requests."""

from typing import Any

from requests import Response

from .exceptions import (
    AuthenticationError,
    ConflictError,
    KallidoError,
    NotFoundError,
    PaymentRequired,
    RateLimitError,
    ServerError,
    TrialExhausted,
    ValidationError,
)


def decode_response(response: Response) -> dict[str, Any]:
    status = response.status_code
    try:
        body = response.json()
    except ValueError:
        body = None
    if 200 <= status < 300:
        if isinstance(body, dict):
            return body
        raise KallidoError(f"Unexpected non-JSON response: {response.text[:200]}")
    problem = body.get("error") if isinstance(body, dict) else None
    fields = problem if isinstance(problem, dict) else {}
    native = (
        isinstance(body, dict) and "x402Version" in body and isinstance(body.get("accepts"), list)
    )
    message = fields.get("message") or (body.get("message") if native else None) or f"HTTP {status}"
    fixed = {400: ValidationError, 404: NotFoundError, 429: RateLimitError}
    if status in fixed:
        raise fixed[status](message, response=body)
    if status in (401, 403):
        raise AuthenticationError(message, body, status)
    if status == 409:
        raise ConflictError(message, fields.get("record_id", ""), body)
    if status == 402:
        exhausted = fields.get("code") == "trial_exhausted" or (
            native and problem == "trial_exhausted"
        )
        kind = TrialExhausted if exhausted else PaymentRequired
        raise kind(message, status, body)
    raise (ServerError if status >= 500 else KallidoError)(message, status, body)
