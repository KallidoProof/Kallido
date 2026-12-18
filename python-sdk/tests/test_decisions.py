import kallido as sdk
import pytest

from tests.http_mock import AT, ROW

DECISION = "route/a b&c=d"
PREFIX = "decisions/route%2Fa%20b%26c%3Dd/"
POLICY = "records/policy-check?decision_id=route%2Fa+b%26c%3Dd"
INCIDENT = dict(
    record_id="route",
    confidence_level=0.7,
    threshold_stage="partial",
    reversibility_class="irreversible",
    threshold=0.95,
    rule="confidence_below_threshold",
)
FIELDS = ["model_hash", "tools_version", "strategy_snapshot", "operator_scope"]


def report(api, route, method, **values):
    payload = dict(decision_id=DECISION, extra="retained", **values)
    api.read(route, payload)
    result = method(DECISION)
    assert result.raw == payload
    assert result.decision_id == DECISION
    return result


@pytest.mark.parametrize(
    "method,route",
    [
        ("get_policy_check", POLICY),
        ("get_confidence_trail", PREFIX + "trail"),
        ("get_context_drift", PREFIX + "drift"),
    ],
)
def test_unknown_decision(api, method, route):
    api.read(route, {"error": {"code": "not_found"}}, 404)
    with pytest.raises(sdk.NotFoundError):
        getattr(api.client, method)(DECISION)


@pytest.mark.parametrize("decision", ["", "  "])
def test_policy_requires_identifier(api, decision):
    with pytest.raises(ValueError, match="decision_id is required"):
        api.client.get_policy_check(decision)
    assert not api.requests


@pytest.mark.parametrize("count", [0, 1, 2])
def test_policy_incidents_include_nullable_fields(api, count):
    entries = [
        INCIDENT,
        dict(INCIDENT, record_id="manual", confidence_level=None, threshold_stage=None),
    ][:count]
    check = report(
        api,
        POLICY,
        api.client.get_policy_check,
        checked_at=AT,
        total_anchors=3,
        policy_compliant=not entries,
        policy_incidents=entries,
    )
    assert isinstance(check, sdk.PolicyCheckResult)
    assert (check.total_anchors, check.checked_at) == (3, AT)
    assert check.policy_compliant is (not entries)
    assert check.policy_incidents == [sdk.PolicyIncident(**item) for item in entries]


@pytest.mark.parametrize("changed,absent", [(0, 0), (0, 1), (2, 1), (4, 0)])
def test_context_drift_partitions_and_snapshots(api, changed, absent):
    drifted = FIELDS[:changed]
    stable = FIELDS[changed : 4 - absent]
    missing = FIELDS[4 - absent :]
    stages = [
        dict(record_id="plan", context_break=False, drifted_fields=[]),
        dict(record_id="result", context_break=bool(changed), drifted_fields=drifted),
    ]
    state = report(
        api,
        PREFIX + "drift",
        api.client.get_context_drift,
        stages=stages,
        context_coherent=not changed,
        drift_score=changed / 4,
        fields_absent=missing,
        fields_stable=stable,
        fields_drifted=drifted,
    )
    assert isinstance(state, sdk.ContextDrift)
    assert state.context_coherent is (not changed)
    assert state.drift_score == changed / 4
    assert (state.fields_stable, state.fields_drifted, state.fields_absent) == (
        stable,
        drifted,
        missing,
    )
    assert state.stages == [sdk.ContextDriftStage(**row, raw=row) for row in stages]


@pytest.mark.parametrize("nested", [False, True])
@pytest.mark.parametrize("count", [1, 2, 3])
@pytest.mark.parametrize("blocked", [False, True])
def test_confidence_trail_preserves_stage_order_and_policy(api, count, nested, blocked):
    incidents = [INCIDENT] if blocked else []
    steps = [
        (0.6, "initial", "reversible"),
        (0.7, "partial", "costly"),
        (1.0, "final", "irreversible"),
    ][:count]
    stages = []
    for level, stage, risk in steps:
        info = dict(confidence_level=level, threshold_stage=stage, reversibility_class=risk)
        stage_fields = dict(metadata=info) if nested else info
        stages.append(dict(ROW, record_id=stage, policy_incidents=incidents, **stage_fields))
    trail = report(
        api,
        PREFIX + "trail",
        api.client.get_confidence_trail,
        stages=stages,
        total_anchors=count,
        current_confidence=steps[-1][0],
        current_stage=steps[-1][1],
        is_finalized=count == 3,
        policy_compliant=not blocked,
        policy_incidents=incidents,
    )
    assert isinstance(trail, sdk.ConfidenceTrail)
    assert trail.total_anchors == len(trail.stages) == count
    assert (trail.current_confidence, trail.current_stage) == steps[-1][:2]
    assert trail.is_finalized is (count == 3)
    assert trail.policy_compliant is (not blocked)
    assert trail.policy_incidents == [sdk.PolicyIncident(**item) for item in incidents]
    for i, row in enumerate(trail.stages):
        assert isinstance(row, sdk.ConfidenceTrailStage)
        assert row.record_id == steps[i][1]
        assert (row.confidence_level, row.threshold_stage, row.reversibility_class) == steps[i]
        assert row.anchored_at == AT
        assert row.chain == sdk.Chain(**ROW["chain"])
        assert row.policy_incidents == trail.policy_incidents
