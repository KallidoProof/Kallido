"""Record a forecast and enforce the server's policy result."""

import hashlib
from datetime import datetime, timezone
from typing import Any, Optional, cast

from .client import KallidoClient
from .exceptions import PolicyIncidentError
from .models import ReversibilityClass


def record_checked(
    client: KallidoClient,
    default_author: str,
    *,
    decision_id: str,
    confidence_level: float,
    decision_text: str,
    hash: Optional[str],
    threshold_stage: str,
    reversibility_class: Optional[str],
    name: Optional[str],
    author: Optional[str],
    actor: Optional[str],
    action: Optional[str],
    action_taken_at: Optional[str],
    rationale: Optional[str],
    metadata: Optional[dict[str, Any]],
) -> str:
    """Anchor a decision and gate on the compliance check."""
    if not decision_id:
        raise ValueError("decision_id must be provided.")

    digest = hashlib.sha256(decision_text.encode()).hexdigest() if decision_text else hash
    if not digest:
        raise ValueError("Either decision_text or hash must be provided.")
    signer = default_author if author is None else author
    taken_at = (
        datetime.now(timezone.utc).isoformat() if action_taken_at is None else action_taken_at
    )
    receipt = client.anchor_forecast(
        hash=digest,
        name=name or f"{decision_id}-{threshold_stage}.json",
        author=signer,
        confidence_level=confidence_level,
        threshold_stage=threshold_stage,
        decision_id=decision_id,
        reversibility_class=cast(Optional[ReversibilityClass], reversibility_class),
        metadata=metadata,
        rationale=rationale,
        actor=signer if actor is None else actor,
        action=digest if action is None else action,
        action_taken_at=taken_at,
    )
    report = client.get_policy_check(decision_id)
    if report.policy_compliant:
        return receipt.chain.tx or ""
    summary = "; ".join(
        f"[POLICY INCIDENT] {item.rule} (record_id={item.record_id}, "
        f"confidence_level={item.confidence_level}, threshold={item.threshold})"
        for item in report.policy_incidents
    )
    raise PolicyIncidentError(
        message=f"Policy compliance check failed for decision '{decision_id}': {summary}",
        decision_id=decision_id,
        incidents=report.policy_incidents,
    )
