"""CrewAI integration for automatic Kallido record."""

import json
from datetime import datetime, timezone
from typing import Any, Optional, cast

from .._policy import record_checked
from ..client import KallidoClient

try:
    from crewai.tools import BaseTool as CrewAIBaseTool
except ImportError:
    CrewAIBaseTool = None


from ._events import digest_event as _hash_data


def _tool_input(text: str, *, strict: bool = False) -> dict[str, Any]:
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass
    if strict:
        raise ValueError(
            "KallidoNativeCrewAnchorTool expects a JSON string with decision_text or hash, confidence_level and decision_id"
        )
    return {"content": text}


def _identity(actor: str, digest: str) -> dict[str, Any]:
    return dict(
        hash=digest,
        author=actor,
        actor=actor,
        action=digest,
        action_taken_at=datetime.now(timezone.utc).isoformat(),
    )


class KallidoAnchorTool:
    """Lightweight tool for explicit agent record (no CrewAI dependency)."""

    name: str = "kallido_anchor"
    description: str = (
        "Anchor a piece of work on the blockchain. "
        "Input should be a JSON string with 'content' (the text to anchor) "
        "and optionally 'name' (name for the record)."
    )

    def __init__(
        self,
        api_key: str = "",
        client: Optional[KallidoClient] = None,
        agent_name: str = "crewai-agent",
    ) -> None:
        self.client = client or KallidoClient(api_key=api_key)
        self.agent_name = agent_name

    def _run(self, input_text: str) -> str:
        data = _tool_input(input_text)
        content = data.get("content", input_text)
        name = data.get("name", "agent-output.json")

        content_hash = _hash_data(content)

        cert = self.client.anchor(
            name=name,
            **_identity(self.agent_name, content_hash),
            rationale="agent_record",
        )

        return json.dumps(
            {
                "record_id": cert.record_id,
                "hash": cert.hash,
                "tx": cert.chain.tx,
                "status": cert.status,
            }
        )


KallidoTool = KallidoAnchorTool


class KallidoCrewAnchorTool:
    """Standalone CrewAI-compatible tool that runs the full record loop."""

    name: str = "kallido_anchor_decision"
    description: str = (
        "Anchor an agent decision on-chain via Kallido using confidence metadata, "
        "then run the compliance gate. "
        "Returns the transaction hash when the policy check passes. "
        "Raises PolicyIncidentError if the decision violates the governance policy."
    )

    def __init__(
        self,
        api_key: str = "",
        client: Optional[KallidoClient] = None,
        author: str = "crewai-agent",
    ) -> None:
        self.client = client or KallidoClient(api_key=api_key)
        self.author = author

    def run(
        self,
        decision_text: str = "",
        hash: Optional[str] = None,
        confidence_level: float = 0.0,
        threshold_stage: str = "pre-commitment",
        decision_id: str = "",
        reversibility_class: Optional[str] = None,
        name: Optional[str] = None,
        author: Optional[str] = None,
        actor: Optional[str] = None,
        action: Optional[str] = None,
        action_taken_at: Optional[str] = None,
        rationale: Optional[str] = None,
        metadata: Optional[dict[str, Any]] = None,
    ) -> str:
        return record_checked(
            self.client,
            self.author,
            decision_id=decision_id,
            confidence_level=confidence_level,
            decision_text=decision_text,
            hash=hash,
            threshold_stage=threshold_stage,
            reversibility_class=reversibility_class,
            author=author,
            name=name,
            actor=actor,
            action=action,
            action_taken_at=action_taken_at,
            rationale=rationale,
            metadata=metadata,
        )


if CrewAIBaseTool is not None:

    class KallidoNativeCrewAnchorTool(CrewAIBaseTool):  # type: ignore[misc]  # CrewAIBaseTool is Any when crewai is not installed
        """Native CrewAI ``BaseTool`` for full-loop record with confidence and policy gate."""

        name: str = "kallido_anchor_decision"
        description: str = (
            "Anchor an agent decision on-chain via Kallido with confidence metadata, "
            "then run the compliance policy gate. "
            "Input: JSON string with fields: decision_text (str), confidence_level (float), "
            "decision_id (str), threshold_stage (str, default 'pre-commitment'), "
            "reversibility_class (str, optional), rationale (str, optional), "
            "hash (str, optional if decision_text provided). "
            "Returns the transaction hash when compliant. "
            "Raises PolicyIncidentError if the policy check fails."
        )

        _anchor_tool: Any = None

        def __init__(
            self,
            api_key: str = "",
            author: str = "crewai-agent",
            client: Optional[KallidoClient] = None,
            **kwargs: Any,
        ) -> None:
            super().__init__(**kwargs)
            self._anchor_tool = KallidoCrewAnchorTool(api_key, client, author)

        def _run(self, input_text: str) -> str:
            params = _tool_input(input_text, strict=True)
            return cast(str, self._anchor_tool.run(**params))


if CrewAIBaseTool is not None:

    class KallidoCrewTool(CrewAIBaseTool):  # type: ignore[misc]  # CrewAIBaseTool is Any when crewai is not installed
        """Native CrewAI ``BaseTool`` for Kallido record."""

        name: str = "kallido_anchor"
        description: str = (
            "Anchor a piece of work on the blockchain for accountability. "
            "Input: JSON with 'content' and optional 'name'."
        )

        _kallido_tool: Any = None

        def __init__(
            self, api_key: str = "", agent_name: str = "crewai-agent", **kwargs: Any
        ) -> None:
            super().__init__(**kwargs)
            self._kallido_tool = KallidoAnchorTool(api_key=api_key, agent_name=agent_name)

        def _run(self, input_text: str) -> str:
            return str(self._kallido_tool._run(input_text))


class KallidoCrewCallback:
    """Callback that auto-anchors CrewAI task and crew completions."""

    def __init__(
        self,
        api_key: str = "",
        client: Optional[KallidoClient] = None,
        crew_name: str = "crewai-crew",
    ) -> None:
        self.client = client or KallidoClient(api_key=api_key)
        self.crew_name = crew_name
        self.records: list[dict[str, Any]] = []

    def on_task_complete(
        self,
        agent_role: str,
        task_description: str,
        output: Any,
    ) -> dict[str, Any]:
        """Anchor a completed task's output."""
        output_hash = _hash_data(output)
        cert = self.client.anchor(
            name=f"task-{agent_role}.json",
            **_identity(agent_role, output_hash),
            rationale="task_completion",
            metadata=dict(
                framework="crewai",
                crew_name=self.crew_name,
                agent_role=agent_role,
                task_description_hash=_hash_data(task_description),
            ),
        )
        record = dict(
            agent_role=agent_role,
            task_description=task_description,
            record_id=cert.record_id,
            hash=cert.hash,
            tx=cert.chain.tx,
        )
        self.records.append(record)
        return record

    def on_crew_complete(
        self,
        crew_name: str,
        goal: str,
        results: Any,
    ) -> dict[str, Any]:
        """Anchor the complete crew execution."""
        results_hash = _hash_data(
            {
                "crew_name": crew_name,
                "goal": goal,
                "results": results,
                "task_records": [c["record_id"] for c in self.records],
            }
        )

        cert = self.client.anchor(
            name=f"crew-{crew_name}-complete.json",
            **_identity(crew_name, results_hash),
            rationale="crew_completion",
            metadata={
                "framework": "crewai",
                "crew_name": crew_name,
                "goal_hash": _hash_data(goal),
                "task_count": len(self.records),
                "task_record_ids": [c["record_id"] for c in self.records],
            },
        )

        return {
            "crew_name": crew_name,
            "record_id": cert.record_id,
            "hash": cert.hash,
            "tx": cert.chain.tx,
            "tasks_anchored": len(self.records),
        }
