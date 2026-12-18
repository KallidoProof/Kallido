import json
import logging
import runpy
from pathlib import Path
from unittest.mock import MagicMock

import pytest
from examples import compliance_observability as example
from kallido import PolicyIncidentError

from tests.http_mock import ROW

SAMPLES = Path(__file__).resolve().parents[1] / "examples"


@pytest.mark.parametrize("delivery", ["disabled", "sent", "offline"])
def test_observability_summary(monkeypatch, caplog, delivery):
    caplog.set_level(logging.INFO, logger=example.log.name)
    sender = MagicMock(side_effect=OSError("offline") if delivery == "offline" else None)
    monkeypatch.setattr(example, "urlopen", sender)
    target = None if delivery == "disabled" else "https://notify.invalid/"
    result = example.review(example.sample("dispatch"), "dispatch", target)
    assert result == dict(
        decision_id="dispatch",
        stages=2,
        incidents=1,
        delivered=int(delivery == "sent"),
        current_confidence=0.72,
        is_finalized=True,
        total_anchors=2,
    )
    events = [json.loads(row.message) for row in caplog.records if row.name == example.log.name]
    assert {row["event"] for row in events} >= {"policy_incident", "audit_trail"}
    assert any(row["event"] == "webhook_error" for row in events) == (delivery == "offline")
    if target:
        request = sender.call_args.args[0]
        assert request.full_url == target and request.get_method() == "POST"
        assert json.loads(request.data) == events[0]
    else:
        sender.assert_not_called()


@pytest.mark.parametrize("framework", ["crewai", "autogen"])
@pytest.mark.parametrize("allowed", [True, False])
def test_observability_policy_outcome(framework, allowed):
    assert example.authorize(framework, allowed) == (
        "demo-tx" if allowed else "confidence_below_threshold"
    )


@pytest.mark.parametrize(
    "script,summary",
    [
        ("autogen/main", "2 batches"),
        ("crewai-crew/main", "links 2 tasks"),
        ("openai-agents/main", "5 records"),
        ("deerflow/main", "2 records"),
        ("fetchai/main", "2 messages"),
        ("llamaindex/main", "2 events"),
        ("langchain_async_chain", "2 receipts"),
        ("autogen/timing_breakdown", "autogen timed outputs: 2"),
        ("crewai-crew/timing_breakdown", "crewai-crew timed outputs: 2"),
        ("langchain-chain/timing_breakdown", "langchain-chain timed outputs: 1"),
    ],
)
def test_example_result(script, summary, capsys):
    if script.startswith("llamaindex"):
        pytest.importorskip("llama_index.core")
    if script == "langchain_async_chain":
        pytest.importorskip("langchain_core")
    runpy.run_path(str(SAMPLES / (script + ".py")), run_name="__main__")
    assert summary in capsys.readouterr().out.splitlines()[-1]


def test_callback_demo_verifies_each_receipt(api):
    pytest.importorskip("langchain_core")
    main = runpy.run_path(str(SAMPLES / "langchain-chain/main.py"))["main"]
    api.batch(2)
    for i in range(2):
        api.read(f"records/row-{i}", dict(ROW, record_id=f"row-{i}"))
    assert main(api.client) == ["row-0", "row-1"]
    assert len(api.body(0)["files"]) == 2


@pytest.mark.parametrize("level", [0.82, 0.97])
def test_langchain_policy_demo(level):
    pytest.importorskip("langchain_core")
    demo = runpy.run_path(str(SAMPLES / "langchain-chain/anchor_tool_demo.py"))
    if level >= 0.95:
        assert demo["submit"](level) == "demo-tx"
        assert demo["run"](level) == "Approved transaction demo-tx"
    else:
        with pytest.raises(PolicyIncidentError) as caught:
            demo["submit"](level)
        assert [issue.rule for issue in caught.value.incidents] == [
            "irreversible actions require confidence_level >= 0.95"
        ]
        assert demo["run"](level) == "Blocked by " + demo["RULE"]


def test_verified_retry_is_stored_once(capsys):
    runpy.run_path(str(SAMPLES / "webhook_receiver.py"), run_name="__main__")
    assert json.loads(capsys.readouterr().out) == {"accepted": True, "retry": True, "stored": 1}
