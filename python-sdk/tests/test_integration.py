import os
from uuid import uuid4

import pytest
from kallido import KallidoClient, PolicyCheckResult, RateLimitError

from tests.http_mock import digest

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(not os.getenv("KALLIDO_INTEGRATION"), reason="Live API disabled"),
]


def trial():
    try:
        return KallidoClient.register("route-" + uuid4().hex[:10])
    except RateLimitError:
        pytest.skip("Registration rate limit")


def test_trial_write_read_and_replay():
    account = trial()
    assert account.api_key.startswith("kd_")
    assert account.registration.trial.left > 0
    data = dict(hash=digest(uuid4()), name="plan.txt", author=account.registration.agent_name)
    row = account.anchor(**data)
    assert row.record_id and row.hash == data["hash"]
    detail = account.get_record(row.record_id)
    assert detail.hash == row.hash
    assert detail.record_id == account.check(row.hash).record_id == row.record_id
    replay = account.anchor(**data)
    assert replay.existing is True and replay.record_id == row.record_id


def test_public_price_is_positive():
    assert KallidoClient().get_pricing().price_usd > 0


@pytest.mark.parametrize(
    "risk,level,allowed", [("reversible", 0.8, True), ("irreversible", 0.7, False)]
)
def test_policy_for_forecast(risk, level, allowed):
    account = KallidoClient() if os.getenv("KALLIDO_API_KEY") else trial()
    decision = uuid4().hex
    receipt = account.anchor_forecast(
        digest(decision),
        "route.json",
        "dispatcher",
        level,
        "partial",
        decision,
        reversibility_class=risk,
    )
    assert receipt.record_id
    report = account.get_policy_check(decision)
    assert isinstance(report, PolicyCheckResult)
    assert report.decision_id == decision and report.total_anchors >= 1
    assert report.policy_compliant is allowed
    assert isinstance(report.policy_incidents, list)
    if not allowed:
        incident = report.policy_incidents[0]
        assert incident.reversibility_class == risk and incident.threshold > level
