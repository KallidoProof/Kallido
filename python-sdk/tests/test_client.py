import hashlib

import kallido as sdk
import pytest

from tests.http_mock import AT, FILE, KEY, ROW, TRIAL, digest

FORECAST = dict(confidence_level=0.82, threshold_stage="partial", decision_id="routing")
TIMING = dict(
    instruction_received_at="2026-10-11T12:23:30Z",
    reasoning_started_at="2026-10-11T12:23:31Z",
    action_taken_at=AT,
    jurisdiction_type="autonomous_inference",
)
DECISION = dict(actor="dispatch", action="deliver", action_taken_at=AT)
STAGES = ("initial", "partial", "pre-commitment", "final")
CLASSES = ("reversible", "costly", "irreversible")


def test_register_issues_trial_credentials(api):
    agent = FILE["author"]
    endpoints = {"anchor": "/v1/records"}
    api.reply("agents", dict(api_key=KEY, agent_name=agent, endpoints=endpoints, trial=TRIAL))
    account = sdk.KallidoClient.register(agent)
    assert api.body() == {"agent_name": agent}
    assert account.api_key == KEY
    assert account.registration.agent_name == agent
    assert account.registration.endpoints == endpoints
    assert account.registration.trial == sdk.TrialInfo(**TRIAL)


@pytest.mark.parametrize("method", ["anchor", "anchor_forecast", "anchor_intent"])
@pytest.mark.parametrize("decision", [False, True])
def test_record_payload_and_receipt(api, method, decision):
    options = FORECAST.copy() if method == "anchor_forecast" else {}
    expected = options.copy()
    if method == "anchor_intent":
        expected["type"] = "alignment_check"
    if decision:
        options.update(DECISION, metadata={"lane": 2}, rationale="private route")
        expected.update(DECISION, lane=2, rationale=digest("private route"))
    api.reply()
    receipt = getattr(api.client, method)(**FILE, **options)
    assert receipt == sdk.Record.from_dict(ROW)
    assert receipt.record_id == "route" and receipt.status == "final"
    assert receipt.author == FILE["author"] and receipt.name == FILE["name"]
    assert receipt.chain.tx == ROW["chain"]["tx"] and receipt.hash == FILE["hash"]
    assert api.body() == (dict(FILE, metadata=expected) if expected else FILE)
    assert b"private route" not in api.requests[0].body


@pytest.mark.parametrize("override", [None, "archive.bin"])
def test_anchor_file_sends_only_a_local_digest(api, tmp_path, override):
    path = tmp_path / "dispatch.bin"
    data = b"manifest\x00\xff"
    path.write_bytes(data)
    expected = hashlib.sha256(data).hexdigest()
    assert sdk.hash_bytes(data) == sdk.hash_file(path) == expected
    assert len(expected) == 64
    api.reply(data=dict(ROW, hash=expected))
    receipt = api.client.anchor_file(path, "courier", override)
    assert api.body() == dict(name=override or path.name, hash=expected, author="courier")
    assert receipt.hash == expected and receipt.record_id == ROW["record_id"]


@pytest.mark.parametrize("method", ["anchor", "anchor_forecast", "anchor_intent"])
@pytest.mark.parametrize("source", ["metadata", "argument"])
@pytest.mark.parametrize("value", ["private note", digest("canonical"), 12345])
def test_rationale_is_never_sent_in_clear(api, method, source, value):
    fields = dict(rationale=value)
    options = dict(metadata=fields) if source == "metadata" else fields
    if method == "anchor_forecast":
        options.update(FORECAST)
    api.reply()
    getattr(api.client, method)(**FILE, **options)
    canonical = value == digest("canonical")
    assert api.body()["metadata"]["rationale"] == (value if canonical else digest(value))
    if not canonical:
        assert str(value).encode() not in api.requests[0].body


def test_anchor_intent_returns_pending_callback(api):
    webhook = dict(url="https://notify.invalid/events", secret="once")
    api.reply(data=dict(ROW, webhook=webhook, chain=dict(tx=None), status="pending"))
    receipt = api.client.anchor_intent(**FILE, webhook_url=webhook["url"])
    assert receipt.record_ref is None and receipt.chain.tx is None
    assert receipt.webhook == sdk.Webhook(**webhook)
    assert api.body() == dict(
        FILE, webhook_url=webhook["url"], metadata={"type": "alignment_check"}
    )


@pytest.mark.parametrize("method", ["get_record", "check"])
@pytest.mark.parametrize("value", ["route", FILE["hash"], "a/b c"])
def test_public_record_queries(api, method, value):
    prefix = "records/" if method == "get_record" else "records/by-hash/"
    api.read(prefix + ("a%2Fb%20c" if value == "a/b c" else value), ROW)
    record = getattr(api.client, method)(value)
    assert (record.record_id, record.name, record.hash) == ("route", FILE["name"], FILE["hash"])


def test_nullable_track_record_rank(api):
    wallet = "0x" + "0" * 39 + "1"
    score = dict(wallet=wallet, grade="New", rank=None, score=7)
    score.update(
        anchors_total=1,
        anchors_30d=1,
        active_weeks_12=1,
        first_anchor_at=None,
        last_anchor_at=None,
        updated_at=AT,
        components={},
        penalties={},
    )
    api.read("track-record/" + wallet, score)
    assert api.client.get_track_record(wallet) == score


def test_pricing_has_one_open_tier(api):
    api.read("pricing", dict(protocol="kallido", price_usd=0.01, tiers=[dict(price_usd=0.01)]))
    pricing = api.client.get_pricing()
    assert pricing.protocol == "kallido"
    assert pricing.price_usd == 0.01
    assert [tier.price_usd for tier in pricing.tiers] == [0.01]


@pytest.mark.parametrize("method", ["anchor", "anchor_forecast", "anchor_batch", "anchor_file"])
def test_writes_require_key(api, method):
    args = {
        "anchor_batch": {"files": [FILE]},
        "anchor_file": dict(path="missing", author="test"),
        "anchor_forecast": dict(FILE, **FORECAST),
    }
    with pytest.raises(ValueError, match="api_key is required"):
        getattr(sdk.KallidoClient(), method)(**args.get(method, FILE))
    assert not api.requests


@pytest.mark.parametrize("count,created", [(1, 1), (2, 1), (2, 2), (40, 40)])
@pytest.mark.parametrize("extra", ["plain", "timing", "rationale"])
def test_anchor_batch_shapes(api, count, created, extra):
    files: list[sdk.AnchorEntry] = []
    expected = []
    for i in range(count):
        fields = dict(name=f"{i}.txt", hash=digest(i))
        entry = sdk.AnchorEntry(**fields, author="dispatch")
        if extra == "timing":
            entry["timing"] = dict(TIMING, jurisdiction_type="human_approved")
            fields["metadata"] = entry["timing"]
        if extra == "rationale":
            private = f"private-{i}"
            entry["metadata"] = dict(rationale=private)
            fields["metadata"] = dict(rationale=digest(private))
        files.append(entry)
        expected.append(fields)
    api.batch(count, created)
    result = api.client.anchor_batch(files)
    assert api.body() == dict(author="dispatch", files=expected)
    assert b"private-" not in api.requests[0].body
    assert result.batch_id == "delivery"
    assert result.summary == sdk.BatchResultSummary(count, created, count - created)
    assert result.summary.anchored == created
    assert [item.record_id for item in result.results] == [f"row-{i}" for i in range(count)]


def test_failed_batch_item_retains_reason_and_trial(api):
    failure = dict(name="route", hash=digest("failed"), status="failed", reason="busy")
    api.reply("records/batch", dict(results=[failure], trial=TRIAL))
    result = api.client.anchor_batch([FILE])
    assert result.results == [sdk.BatchFailure(**failure)]
    assert result.trial.left == 10 and result.summary.failed == 1


@pytest.mark.parametrize("size", [0, 41])
def test_batch_size_limits(api, size):
    with pytest.raises(ValueError, match="maximum of 40"):
        api.client.anchor_batch([FILE] * size)


def test_forecast_public_constants():
    assert sdk.KallidoClient.VALID_THRESHOLD_STAGES == STAGES
    assert sdk.KallidoClient.VALID_REVERSIBILITY_CLASSES == CLASSES
    assert sorted(sdk.JURISDICTION_TYPES) == [
        "autonomous_inference",
        "human_approved",
        "instruction_following",
    ]
    kind: sdk.JurisdictionType = "autonomous_inference"
    assert sdk.TimingBreakdown(jurisdiction_type=kind)["jurisdiction_type"] == kind


@pytest.mark.parametrize("level", [0.0, 0.8, 1.0])
@pytest.mark.parametrize("stage", STAGES)
@pytest.mark.parametrize("risk", [None, *CLASSES])
def test_forecast_allowed_values(api, level, stage, risk):
    api.reply()
    receipt = api.client.anchor_forecast(
        **FILE,
        confidence_level=level,
        decision_id="route",
        threshold_stage=stage,
        reversibility_class=risk,
    )
    expected = dict(confidence_level=level, decision_id="route", threshold_stage=stage)
    if risk:
        expected["reversibility_class"] = risk
    assert api.body() == dict(FILE, metadata=expected)
    assert receipt.record_id == ROW["record_id"]


@pytest.mark.parametrize(
    "field,values,message",
    [
        ("confidence_level", [-0.1, 1.01], "confidence_level must be between 0.0 and 1.0"),
        (
            "confidence_level",
            [None, "high", float("nan"), float("inf"), float("-inf")],
            "finite number",
        ),
        ("threshold_stage", ["invalid"], "threshold_stage must be one of"),
        ("decision_id", ["", "  "], "decision_id is required"),
        (
            "reversibility_class",
            ["maybe", "", "REVERSIBLE", "unknown", "0"],
            "reversibility_class must be one of",
        ),
    ],
)
def test_forecast_invalid_inputs(api, field, values, message):
    for value in values:
        with pytest.raises(ValueError, match=message):
            api.client.anchor_forecast(**FILE, **{**FORECAST, field: value})
    assert not api.requests


@pytest.mark.parametrize("field,value", [*DECISION.items(), ("rationale", "private")])
def test_forecast_optional_fields(api, field, value):
    api.reply()
    api.client.anchor_forecast(**FILE, **FORECAST, **{field: value})
    assert api.body()["metadata"] == {
        **FORECAST,
        field: digest(value) if field == "rationale" else value,
    }


@pytest.mark.parametrize("batch", [False, True])
def test_rejects_unknown_jurisdiction(api, batch):
    timing = {"jurisdiction_type": "unknown"}
    with pytest.raises(ValueError, match=r"timing\['jurisdiction_type'\] must be one of"):
        if batch:
            api.client.anchor_batch([dict(FILE, timing=timing)])
        else:
            api.client.anchor_forecast(**FILE, **FORECAST, timing=timing)


@pytest.mark.parametrize(
    "timing",
    [
        None,
        {},
        TIMING,
        dict(instruction_received_at=TIMING["instruction_received_at"], action_taken_at=AT),
        dict(TIMING, jurisdiction_type="human_approved"),
    ],
)
@pytest.mark.parametrize("decision", [False, True])
def test_forecast_timing(api, timing, decision):
    options = dict(actor="dispatch", reversibility_class="irreversible") if decision else {}
    expected = dict(FORECAST, **options, **(timing or {}))
    if decision:
        options["rationale"] = "private"
        expected["rationale"] = digest("private")
    api.reply()
    api.client.anchor_forecast(**FILE, **FORECAST, timing=timing, **options)
    assert api.body()["metadata"] == expected


@pytest.mark.parametrize("source", ["absent", "metadata", "timing_breakdown"])
def test_record_decodes_durations(source):
    values = dict(TIMING, reasoning_duration_ms=3000, total_duration_ms=4000)
    if source == "timing_breakdown":
        values["jurisdiction_type"] = "instruction_following"
    payload = ROW if source == "absent" else {**ROW, source: values}
    assert sdk.Record.from_dict(payload).timing_breakdown == (
        None if source == "absent" else values
    )


@pytest.mark.parametrize(
    "status,code,kind",
    [
        (400, "invalid_request", sdk.ValidationError),
        (401, "invalid_api_key", sdk.AuthenticationError),
        (403, "api_key_revoked", sdk.AuthenticationError),
        (402, "payment_required", sdk.PaymentRequired),
        (402, "trial_exhausted", sdk.TrialExhausted),
        (404, "not_found", sdk.NotFoundError),
        (409, "record_exists", sdk.ConflictError),
        (429, "rate_limited", sdk.RateLimitError),
        (500, "internal_error", sdk.ServerError),
    ],
)
def test_api_problem_details(api, status, code, kind):
    response = dict(
        error=dict(
            code=code, message="Unavailable", record_id="route", param="entries", retry_after=17
        )
    )
    if status == 402:
        response["accepts"] = [{"scheme": "exact", "amount": "10000"}]
    if status == 404:
        api.read("records/missing", response, status)
    else:
        api.reply(data=response, status=status)
    with pytest.raises(kind) as caught:
        if status == 404:
            api.client.get_record("missing")
        else:
            api.client.anchor(**FILE)
    error = caught.value
    assert error.response == response and error.code == code
    assert (error.param, error.retry_after) == ("entries", 17)
    if status == 409:
        assert error.record_id == "route"


def test_invalid_json(api):
    api.reply(data=b"<html>")
    with pytest.raises(sdk.KallidoError, match="Unexpected non-JSON response"):
        api.client.anchor(**FILE)
