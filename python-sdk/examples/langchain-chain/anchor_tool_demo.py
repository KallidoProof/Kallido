from unittest.mock import Mock

from kallido import PolicyCheckResult, PolicyIncident, PolicyIncidentError, Record
from kallido.langchain_tool import KallidoAnchorTool

RULE = "irreversible actions require confidence_level >= 0.95"


def submit(level):
    client = Mock()
    incident = PolicyIncident("route", level, "irreversible", "final", 0.95, RULE)
    issues = [incident] if level < incident.threshold else []
    client.get_policy_check.return_value = PolicyCheckResult(
        "dispatch", policy_compliant=not issues, policy_incidents=issues
    )
    client.anchor_forecast.return_value = Record.from_dict(
        {"record_id": "route", "chain": {"tx": "demo-tx"}}
    )
    tool = KallidoAnchorTool(client=client)
    return tool.run(
        dict(
            decision_id="dispatch",
            decision_text="Release order",
            confidence_level=level,
            reversibility_class="irreversible",
            threshold_stage="final",
        )
    )


def run(level):
    try:
        return f"Approved transaction {submit(level)}"
    except PolicyIncidentError as error:
        return f"Blocked by {error.incidents[0].rule}"


if __name__ == "__main__":
    for confidence in (0.97, 0.82):
        print(run(confidence))
