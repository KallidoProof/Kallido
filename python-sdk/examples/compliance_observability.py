"""Review a sample decision, log incidents and optionally notify a receiver."""

import json
import logging
from dataclasses import asdict
from unittest.mock import Mock
from urllib.request import Request, urlopen

from kallido import ConfidenceTrail, PolicyCheckResult, PolicyIncident, PolicyIncidentError, Record
from kallido.integrations.autogen import kallido_anchor_decision
from kallido.integrations.crewai import KallidoCrewAnchorTool

log = logging.getLogger("kallido.compliance")


def sample(decision, allowed=False):
    client = Mock()
    issue = PolicyIncident(
        "release", 0.72, "irreversible", "final", 0.95, "confidence_below_threshold"
    )
    client.get_policy_check.return_value = PolicyCheckResult(
        decision,
        total_anchors=2,
        policy_compliant=allowed,
        policy_incidents=[] if allowed else [issue],
    )
    client.anchor_forecast.return_value = Record.from_dict(
        {"record_id": "release", "chain": {"tx": "demo-tx"}}
    )
    client.get_confidence_trail.return_value = ConfidenceTrail.from_dict(
        dict(
            decision_id=decision,
            current_confidence=0.72,
            is_finalized=True,
            stages=[{"record_id": key} for key in ("plan", "release")],
        )
    )
    return client


def review(client, decision, url=None):
    report = client.get_policy_check(decision)
    delivered = 0
    for issue in report.policy_incidents:
        payload = json.dumps(dict(event="policy_incident", decision_id=decision, **asdict(issue)))
        log.error(payload)
        if url:
            request = Request(url, payload.encode(), {"Content-Type": "application/json"})
            try:
                with urlopen(request, timeout=5):
                    delivered += 1
            except OSError as error:
                log.warning(json.dumps(dict(event="webhook_error", detail=str(error))))
    trail = client.get_confidence_trail(decision)
    summary = dict(
        decision_id=decision,
        stages=len(trail.stages),
        incidents=len(report.policy_incidents),
        delivered=delivered,
        current_confidence=trail.current_confidence,
        is_finalized=trail.is_finalized,
        total_anchors=trail.total_anchors,
    )
    log.info(json.dumps(dict(event="audit_trail", **summary)))
    return summary


def authorize(framework, allowed):
    client = sample("dispatch", allowed)
    options = dict(
        decision_id="dispatch",
        decision_text="Release order",
        threshold_stage="final",
        confidence_level=0.98 if allowed else 0.72,
        reversibility_class="irreversible",
    )
    try:
        if framework == "crewai":
            return KallidoCrewAnchorTool(client=client).run(**options)
        return kallido_anchor_decision(client=client, **options)
    except PolicyIncidentError as error:
        return error.incidents[0].rule


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    for name in ("crewai", "autogen"):
        print(name, authorize(name, True), authorize(name, False))
    print(json.dumps(review(sample("dispatch"), "dispatch")))
