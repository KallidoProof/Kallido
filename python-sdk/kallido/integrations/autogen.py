"""AutoGen integration for automatic Kallido record."""

import hashlib
from datetime import datetime, timezone
from typing import Any, Optional, cast

from ..client import KallidoClient
from ..exceptions import PolicyIncidentError
from ..models import AnchorEntry, ReversibilityClass
from ._events import digest_event as _hash_data


def _extract_text(message: Any) -> str:
    """Extract text content from an AutoGen message."""
    if isinstance(message, str):
        return message
    if isinstance(message, dict):
        return str(message.get("content", message))
    return str(message)


class KallidoAutoGenHooks:
    """Manages Kallido record hooks for an AutoGen agent."""

    def __init__(
        self,
        api_key: str = "",
        client: Optional[KallidoClient] = None,
        agent_name: str = "autogen-agent",
        anchor_received: bool = True,
        anchor_sent: bool = True,
        batch_mode: bool = False,
    ) -> None:
        self.client = client or KallidoClient(api_key=api_key)
        self.agent_name = agent_name
        self.anchor_received = anchor_received
        self.anchor_sent = anchor_sent
        self.batch_mode = batch_mode
        self._pending: list[AnchorEntry] = []

    def _anchor(
        self,
        action_type: str,
        data_hash: str,
        name: str,
        context: str = "",
    ) -> None:
        del context  # never placed in public metadata
        metadata: dict[str, Any] = {
            "actor": self.agent_name,
            "action": data_hash,
            "action_taken_at": datetime.now(timezone.utc).isoformat(),
            "rationale": action_type,
            "action_type": action_type,
            "framework": "autogen",
        }
        entry: AnchorEntry = {
            "hash": data_hash,
            "name": name,
            "author": self.agent_name,
            "metadata": metadata,
        }

        if self.batch_mode:
            self._pending.append(entry)
        else:
            self.client.anchor(
                hash=entry["hash"],
                name=entry["name"],
                author=entry["author"],
                metadata=entry["metadata"],
            )

    def flush(self) -> None:
        """Send all pending records in a batch."""
        if not self._pending:
            return
        self.client.anchor_batch(self._pending)
        self._pending.clear()

    def on_received(self, message: Any) -> Any:
        """Hook for ``process_last_received_message``."""
        if self.anchor_received:
            text = _extract_text(message)
            data_hash = _hash_data({"direction": "received", "content": text})
            self._anchor(
                action_type="message_received",
                data_hash=data_hash,
                name=f"msg-recv-{self.agent_name}-{data_hash[:8]}.json",
                context=f"Message received by {self.agent_name}",
            )
        return message

    def on_send(self, message: Any, *args: Any, **kwargs: Any) -> Any:
        """Hook for ``process_message_before_send``."""
        if self.anchor_sent:
            text = _extract_text(message)
            data_hash = _hash_data({"direction": "sent", "content": text})
            self._anchor(
                action_type="message_sent",
                data_hash=data_hash,
                name=f"msg-sent-{self.agent_name}-{data_hash[:8]}.json",
                context=f"Message sent by {self.agent_name}",
            )
        return message


def register_kallido_hooks(
    agent: Any,
    client: Optional[KallidoClient] = None,
    api_key: str = "",
    agent_name: Optional[str] = None,
    anchor_received: bool = True,
    anchor_sent: bool = True,
    batch_mode: bool = False,
) -> "KallidoAutoGenHooks":
    """Register Kallido record hooks on an AutoGen agent."""
    name: str = str(agent_name or getattr(agent, "name", "autogen-agent"))
    hooks = KallidoAutoGenHooks(
        api_key=api_key,
        client=client,
        agent_name=name,
        anchor_received=anchor_received,
        anchor_sent=anchor_sent,
        batch_mode=batch_mode,
    )

    callbacks = {
        "process_last_received_message": hooks.on_received,
        "process_message_before_send": hooks.on_send,
    }
    for event, callback in callbacks.items():
        agent.register_hook(hookable_method=event, hook=callback)
    return hooks


def kallido_anchor_decision(
    decision_text: str = "",
    hash: Optional[str] = None,
    confidence_level: float = 0.0,
    threshold_stage: str = "pre-commitment",
    decision_id: str = "",
    reversibility_class: Optional[str] = None,
    name: Optional[str] = None,
    author: str = "autogen-agent",
    actor: Optional[str] = None,
    action: Optional[str] = None,
    action_taken_at: Optional[str] = None,
    rationale: Optional[str] = None,
    metadata: Optional[dict[str, Any]] = None,
    api_key: str = "",
    client: Optional[KallidoClient] = None,
) -> str:
    """Anchor an AutoGen agent decision and gate on the compliance check."""
    if not decision_id:
        raise ValueError("decision_id must be provided.")

    if decision_text:
        resolved_hash = hashlib.sha256(decision_text.encode()).hexdigest()
    elif hash:
        resolved_hash = hash
    else:
        raise ValueError("Either decision_text or hash must be provided.")

    kallido_client = client or KallidoClient(api_key=api_key)
    artifact_name = name or f"{decision_id}-{threshold_stage}.json"
    resolved_actor = actor if actor is not None else author
    resolved_action = action if action is not None else resolved_hash
    resolved_time = (
        action_taken_at if action_taken_at is not None else datetime.now(timezone.utc).isoformat()
    )

    cert = kallido_client.anchor_forecast(
        hash=resolved_hash,
        name=artifact_name,
        author=author,
        confidence_level=confidence_level,
        threshold_stage=threshold_stage,
        decision_id=decision_id,
        actor=resolved_actor,
        action=resolved_action,
        action_taken_at=resolved_time,
        rationale=rationale,
        reversibility_class=cast(Optional[ReversibilityClass], reversibility_class),
        metadata=metadata,
    )

    check = kallido_client.get_policy_check(decision_id)

    if not check.policy_compliant:
        incident_lines = [
            f"[POLICY INCIDENT] {v.rule} (record_id={v.record_id}, confidence_level={v.confidence_level}, threshold={v.threshold})"
            for v in check.policy_incidents
        ]
        summary = "; ".join(incident_lines)
        raise PolicyIncidentError(
            message=f"Policy compliance check failed for decision '{decision_id}': {summary}",
            decision_id=decision_id,
            incidents=check.policy_incidents,
        )

    return cert.chain.tx or ""


try:
    from autogen import ConversableAgent as _ConversableAgent
except ImportError:
    _ConversableAgent = None

if _ConversableAgent is not None:

    class KallidoConversableAgent(_ConversableAgent):  # type: ignore[misc]  # _ConversableAgent is Any when pyautogen is not installed
        """AutoGen ``ConversableAgent`` with built-in Kallido record."""

        def __init__(
            self,
            name: str,
            kallido_api_key: str = "",
            kallido_client: Optional[KallidoClient] = None,
            anchor_received: bool = True,
            anchor_sent: bool = True,
            kallido_batch_mode: bool = False,
            **kwargs: Any,
        ) -> None:
            super().__init__(name, **kwargs)
            self.kallido_hooks = register_kallido_hooks(
                self,
                api_key=kallido_api_key,
                client=kallido_client,
                agent_name=name,
                anchor_received=anchor_received,
                anchor_sent=anchor_sent,
                batch_mode=kallido_batch_mode,
            )
