"""Fetch.ai uAgents integration for automatic Kallido record."""

import functools
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Callable, Optional

from ..client import KallidoClient
from ..models import AnchorEntry, BatchResult
from ._events import digest_event as _hash_data


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass(frozen=True)
class _AnchorFlag:
    enabled: bool
    callback: Callable[..., Any]

    def __bool__(self) -> bool:
        return self.enabled

    def __call__(self, *args: Any, **kwargs: Any) -> Any:
        return self.callback(*args, **kwargs)

    def __repr__(self) -> str:
        return repr(self.enabled)


class UAgentsRecorder:
    """Central Kallido record middleware for a uAgent."""

    def __init__(
        self,
        api_key: str = "",
        client: Optional[KallidoClient] = None,
        agent_name: str = "uagent",
        anchor_incoming: bool = True,
        anchor_outgoing: bool = True,
        batch_mode: bool = False,
    ) -> None:
        self.client = client or KallidoClient(api_key=api_key)
        self.agent_name = agent_name
        self._incoming_enabled: bool = anchor_incoming
        self._outgoing_enabled: bool = anchor_outgoing
        self.batch_mode = batch_mode
        self._pending: list[AnchorEntry] = []

    @property
    def anchor_incoming(self) -> "_AnchorFlag":
        """Bool-like flag AND callable: anchor an incoming message as intent."""
        return _AnchorFlag(self._incoming_enabled, self._anchor_incoming_impl)

    @property
    def anchor_outgoing(self) -> "_AnchorFlag":
        """Bool-like flag AND callable: anchor an outgoing response as outcome."""
        return _AnchorFlag(self._outgoing_enabled, self._anchor_outgoing_impl)

    @anchor_incoming.setter  # type: ignore
    def anchor_incoming(self, value: bool) -> None:
        """Enable or disable incoming record at runtime."""
        self._incoming_enabled = bool(value)

    @anchor_outgoing.setter  # type: ignore
    def anchor_outgoing(self, value: bool) -> None:
        """Enable or disable outgoing record at runtime."""
        self._outgoing_enabled = bool(value)

    def _anchor(
        self,
        hash: str,
        name: str,
        action_type: str,
        context: str,
        extra_metadata: Optional[dict[str, Any]] = None,
        decision_id: Optional[str] = None,
    ) -> Optional[dict[str, Any]]:
        del context  # never placed in public metadata
        metadata: dict[str, Any] = {
            "actor": self.agent_name,
            "action": hash,
            "action_taken_at": _now_iso(),
            "rationale": action_type,
            "action_type": action_type,
            "framework": "fetchai-uagents",
        }
        if decision_id:
            metadata["decision_id"] = decision_id
        if extra_metadata:
            metadata.update(extra_metadata)

        entry: AnchorEntry = {
            "hash": hash,
            "name": name,
            "author": self.agent_name,
            "metadata": metadata,
        }

        if self.batch_mode:
            self._pending.append(entry)
            return {"queued": True, "hash": hash}

        cert = self.client.anchor(
            hash=hash,
            name=name,
            author=self.agent_name,
            metadata=metadata,
        )
        return {
            "record_id": cert.record_id,
            "hash": cert.hash,
            "tx": cert.chain.tx,
            "record_url": cert.record_url,
        }

    def _anchor_incoming_impl(
        self,
        message: Any,
        sender: str = "unknown",
        context: str = "Incoming uAgent message",
        decision_id: Optional[str] = None,
    ) -> Optional[dict[str, Any]]:
        """Implementation: anchor an incoming message as intent (trigger / justification)."""
        if not self._incoming_enabled:
            return None

        msg_dict = message.__dict__ if hasattr(message, "__dict__") else {"content": str(message)}
        msg_hash = _hash_data({"sender": sender, "message": msg_dict})

        return self._anchor(
            hash=msg_hash,
            name=f"incoming-{self.agent_name}-{msg_hash[:8]}.json",
            action_type="message_received",
            context=context,
            extra_metadata={"sender": sender},
            decision_id=decision_id,
        )

    def _anchor_outgoing_impl(
        self,
        response: Any,
        recipient: str = "unknown",
        context: str = "uAgent response",
        decision_id: Optional[str] = None,
        confidence_level: Optional[float] = None,
    ) -> Optional[dict[str, Any]]:
        """Implementation: anchor an outgoing response as outcome (the output to prove)."""
        if not self._outgoing_enabled:
            return None

        resp_dict = (
            response.__dict__ if hasattr(response, "__dict__") else {"content": str(response)}
        )
        resp_hash = _hash_data({"recipient": recipient, "response": resp_dict})

        extra: dict[str, Any] = {"recipient": recipient}
        if confidence_level is not None:
            extra["confidence_level"] = float(confidence_level)

        return self._anchor(
            hash=resp_hash,
            name=f"outgoing-{self.agent_name}-{resp_hash[:8]}.json",
            action_type="message_sent",
            context=context,
            extra_metadata=extra,
            decision_id=decision_id,
        )

    def anchor_action(
        self,
        action_name: str,
        inputs: Any,
        outputs: Any,
        rationale: str = "",
        confidence_level: Optional[float] = None,
    ) -> dict[str, Any]:
        """Anchor a complete agent action as an intent and outcome pair."""
        decision_id = str(uuid.uuid4())
        inputs_hash = _hash_data(inputs)
        outputs_hash = _hash_data(outputs)

        rationale_extra: dict[str, Any] = {"action_name": action_name}
        if confidence_level is not None:
            rationale_extra["confidence_level"] = float(confidence_level)
        if rationale:
            rationale_extra["rationale"] = rationale

        intent_record = self._anchor(
            hash=inputs_hash,
            name=f"rationale-{action_name}-{inputs_hash[:8]}.json",
            action_type="decision",
            context=f"Stated rationale for {action_name}",
            extra_metadata=rationale_extra,
            decision_id=decision_id,
        )

        outcome_record = self._anchor(
            hash=outputs_hash,
            name=f"action-{action_name}-{outputs_hash[:8]}.json",
            action_type="output",
            context=f"Output of {action_name}",
            extra_metadata={"action_name": action_name},
            decision_id=decision_id,
        )

        return {
            "decision_id": decision_id,
            "intent_record": intent_record,
            "outcome_record": outcome_record,
        }

    def set_anchor_incoming(self, enabled: bool) -> None:
        """Enable or disable incoming message record at runtime."""
        self._incoming_enabled = enabled

    def set_anchor_outgoing(self, enabled: bool) -> None:
        """Enable or disable outgoing response record at runtime."""
        self._outgoing_enabled = enabled

    def flush(self) -> Optional[BatchResult]:
        """Send all pending records in a single batch."""
        if not self._pending:
            return None
        result = self.client.anchor_batch(self._pending)
        self._pending.clear()
        return result


def kallido_handler(
    middleware: UAgentsRecorder,
    incoming_context: str = "Incoming uAgent message",
    outgoing_context: str = "uAgent response",
) -> Callable[..., Any]:
    """Decorator that wraps a uAgent ``on_message`` handler with Kallido record."""

    def decorator(fn: Callable[..., Any]) -> Callable[..., Any]:
        @functools.wraps(fn)
        async def wrapper(ctx: Any, sender: str, msg: Any) -> Any:
            decision_id = str(uuid.uuid4())

            middleware.anchor_incoming(
                message=msg, sender=sender, context=incoming_context, decision_id=decision_id
            )
            result = await fn(ctx, sender, msg)
            if result is not None:
                middleware.anchor_outgoing(
                    response=result,
                    recipient=sender,
                    context=outgoing_context,
                    decision_id=decision_id,
                )
            return result

        return wrapper

    return decorator


def wrap_agent(
    agent: Any,
    api_key: str = "",
    client: Optional[KallidoClient] = None,
    agent_name: Optional[str] = None,
    anchor_incoming: bool = True,
    anchor_outgoing: bool = True,
    batch_mode: bool = False,
) -> UAgentsRecorder:
    """Convenience function — creates middleware bound to a uAgent instance."""
    name: str = str(agent_name or getattr(agent, "name", "uagent"))
    return UAgentsRecorder(
        api_key=api_key,
        client=client,
        agent_name=name,
        anchor_incoming=anchor_incoming,
        anchor_outgoing=anchor_outgoing,
        batch_mode=batch_mode,
    )
