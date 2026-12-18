"""Build the same timing metadata for different framework callbacks."""

from datetime import datetime, timezone
from unittest.mock import Mock

from kallido import KallidoClient, Record, hash_bytes


def now():
    return datetime.now(timezone.utc).isoformat()


def demonstrate(team, turns, client=None):
    if client is None:
        client = Mock(spec=KallidoClient)
        client.anchor_forecast.side_effect = lambda **item: Record.from_dict(
            dict(record_id=item["name"], timing_breakdown=item["timing"])
        )
    for role, jurisdiction, answer in turns:
        received = now()
        started = now()
        fingerprint = hash_bytes(answer.encode())
        timing = dict(
            instruction_received_at=received,
            reasoning_started_at=started,
            action_taken_at=now(),
            jurisdiction_type=jurisdiction,
        )
        receipt = client.anchor_forecast(
            hash=fingerprint,
            name=role + ".json",
            author=role,
            actor=role,
            action=fingerprint,
            decision_id=team,
            confidence_level=0.97,
            threshold_stage="final",
            reversibility_class="reversible",
            rationale="dispatch",
            timing=timing,
        )
        print(team, receipt.record_id, receipt.timing_breakdown["jurisdiction_type"])
    print(f"{team} timed outputs: {len(turns)}")
