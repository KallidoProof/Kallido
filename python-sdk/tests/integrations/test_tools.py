import asyncio
import json
from datetime import datetime
from functools import partial

import pytest
from kallido import PolicyIncident, PolicyIncidentError
from kallido.integrations import autogen, crewai, deerflow

from tests.http_mock import ROW, digest, event

ACTOR = "dispatcher"
NOTE = "internal route"
TX = ROW["chain"]["tx"]


@pytest.fixture(params=["autogen", "crewai", "langchain", "async"])
def submit(request, api):
    if request.param == "autogen":
        return partial(autogen.kallido_anchor_decision, client=api.client, author=ACTOR)
    if request.param == "crewai":
        return crewai.KallidoCrewAnchorTool(client=api.client, author=ACTOR).run
    pytest.importorskip("langchain_core")
    from kallido.langchain_tool import KallidoAnchorTool

    tool = KallidoAnchorTool(client=api.client, author=ACTOR)
    return (
        tool._run
        if request.param == "langchain"
        else lambda **data: asyncio.run(tool._arun(**data))
    )


@pytest.mark.parametrize(
    "text,precomputed", [(NOTE, None), ("", digest("given")), (NOTE, digest("other"))]
)
@pytest.mark.parametrize("label,risk", [(None, "costly"), ("plan.md", "reversible")])
def test_decision_tool_writes_then_checks_policy(api, submit, text, precomputed, label, risk):
    api.reply().read("records/policy-check?decision_id=dispatch", {"policy_compliant": True})
    result = submit(
        decision_id="dispatch",
        decision_text=text,
        hash=precomputed,
        name=label,
        rationale=NOTE,
        confidence_level=0.85,
        reversibility_class=risk,
    )
    assert result == TX
    body = api.body(0)
    assert body["hash"] == (digest(text) if text else precomputed)
    assert body["name"] == (label or "dispatch-pre-commitment.json")
    fields = body["metadata"]
    assert fields["actor"] == body["author"] == ACTOR
    assert fields["action"] == body["hash"]
    assert fields["reversibility_class"] == risk
    assert fields["rationale"] == digest(NOTE) and NOTE not in str(body)
    assert datetime.fromisoformat(fields["action_taken_at"]).tzinfo


@pytest.mark.parametrize(
    "decision,text,reason",
    [
        ("", NOTE, "decision_id"),
        ("dispatch", "", "Either decision_text or hash must be provided"),
    ],
)
def test_decision_tool_requires_id_and_content(api, submit, decision, text, reason):
    with pytest.raises(ValueError, match=reason):
        submit(decision_id=decision, decision_text=text, confidence_level=0.9)
    assert not api.requests


def test_decision_tool_reports_all_incidents(api, submit):
    issues = [
        dict(
            record_id="route",
            confidence_level=0.7,
            threshold=0.95,
            threshold_stage="partial",
            reversibility_class="irreversible",
            rule=rule,
        )
        for rule in ["confidence_below_threshold", "missing_reversibility_class"]
    ]
    api.reply().read(
        "records/policy-check?decision_id=dispatch",
        dict(policy_compliant=False, policy_incidents=issues),
    )
    with pytest.raises(PolicyIncidentError) as caught:
        submit(decision_id="dispatch", confidence_level=0.7, decision_text=NOTE)
    assert caught.value.decision_id == "dispatch"
    assert caught.value.incidents == [PolicyIncident(**issue) for issue in issues]
    for part in ["dispatch", "POLICY INCIDENT", "confidence_below_threshold", "route"]:
        assert part in str(caught.value)


@pytest.mark.parametrize("framework", ["crewai", "deerflow"])
@pytest.mark.parametrize("shape", ["text", "json", "missing"])
def test_content_tool(api, framework, shape):
    deer = framework == "deerflow"
    factory = deerflow.KallidoDeerFlowSkill if deer else crewai.KallidoAnchorTool
    tool = factory(client=api.client, agent_name=ACTOR)
    payload = {"name": "route.txt", "author": "router", "rationale": "routing"}
    if shape == "json":
        payload["content"] = NOTE
    raw = NOTE if shape == "text" else json.dumps(payload)
    api.reply()
    result = json.loads(tool._run(raw))
    assert result == dict(record_id=ROW["record_id"], tx=TX, status="final", hash=ROW["hash"])
    body = api.body()
    fields = body["metadata"]
    assert body["hash"] == fields["action"] == event(raw if shape == "missing" else NOTE)
    assert fields["actor"] == body["author"] == ("router" if deer and shape != "text" else ACTOR)
    assert datetime.fromisoformat(fields["action_taken_at"]).tzinfo
    default = "deerflow-output.json" if deer else "agent-output.json"
    assert body["name"] == (default if shape == "text" else "route.txt")
    if deer:
        assert tool.name == "kallido_anchor"
        assert all(term in tool.description.lower() for term in ("anchor", "blockchain"))
        assert fields["action_type"] == "skill_record" and fields["framework"] == "deerflow"
        assert fields["rationale"] == digest("skill_record" if shape == "text" else "routing")


def test_deerflow_dictionary_overrides(api):
    api.reply()
    deerflow.KallidoDeerFlowSkill(client=api.client)._run(
        dict(author=ACTOR, name="dispatch.md", content=NOTE, rationale="routing")
    )
    body = api.body()
    assert body["name"] == "dispatch.md"
    assert body["author"] == body["metadata"]["actor"] == ACTOR
    assert body["metadata"]["rationale"] == digest("routing")


@pytest.mark.parametrize("size", [1, 2])
def test_crew_summary_references_tasks_without_disclosing_text(api, size):
    callback = crewai.KallidoCrewCallback(client=api.client, crew_name="dispatch")
    ids = []
    for i in range(size):
        ids.append(f"task-{i}")
        api.reply(data=dict(ROW, record_id=ids[-1]))
        task = callback.on_task_complete(ACTOR, NOTE, {"slot": i})
        assert task["agent_role"] == ACTOR and task["record_id"] == ids[-1]
        assert len(callback.records) == i + 1
        body = api.body()
        meta = body["metadata"]
        assert meta["action"] == body["hash"] == event({"slot": i})
        assert meta["actor"] == meta["agent_role"] == body["author"] == ACTOR
        assert meta["framework"] == "crewai" and meta["crew_name"] == "dispatch"
        assert meta["rationale"] == digest("task_completion")
        assert meta["task_description_hash"] == event(NOTE)
        assert "task_description" not in meta and NOTE not in str(meta)
        assert datetime.fromisoformat(meta["action_taken_at"]).tzinfo
    api.reply()
    result = callback.on_crew_complete("dispatch", NOTE, ids)
    assert result["tasks_anchored"] == size and result["crew_name"] == "dispatch"
    meta = api.body()["metadata"]
    assert meta["actor"] == "dispatch" and meta["rationale"] == digest("crew_completion")
    assert meta["task_count"] == size and meta["task_record_ids"] == ids
    assert "goal" not in meta and NOTE not in str(meta)
    assert meta["goal_hash"] == event(NOTE)
