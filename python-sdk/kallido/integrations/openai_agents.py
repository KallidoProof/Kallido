"""OpenAI Agents SDK integration for automatic Kallido record."""

from datetime import datetime, timezone
from typing import Any, Optional

from ..client import KallidoClient
from ..models import AnchorEntry
from ._events import digest_event as _hash_data

try:
    from agents import RunHooks as _RunHooks
except ImportError:
    _RunHooks = object
try:
    from agents.tracing import TracingProcessor as _TracingProcessor
except ImportError:
    _TracingProcessor = object


class KallidoRunHooks(_RunHooks):  # type: ignore[misc]
    """OpenAI Agents SDK ``RunHooks`` implementation for Kallido record."""

    def __init__(
        self,
        api_key: str = "",
        client: Optional[KallidoClient] = None,
        agent_name: str = "openai-agent",
        anchor_tools: bool = True,
        anchor_agent: bool = True,
        batch_mode: bool = False,
    ) -> None:
        self.client = client or KallidoClient(api_key=api_key)
        self.agent_name = agent_name
        self.anchor_tools = anchor_tools
        self.anchor_agent = anchor_agent
        self.batch_mode = batch_mode
        self._pending: list[AnchorEntry] = []

    def _anchor(
        self,
        action_type: str,
        data_hash: str,
        name: str,
        context: str = "",
        actor_override: Optional[str] = None,
    ) -> None:
        actor = actor_override or self.agent_name
        del context  # never placed in public metadata
        metadata: dict[str, Any] = {
            "actor": actor,
            "action": data_hash,
            "action_taken_at": datetime.now(timezone.utc).isoformat(),
            "rationale": action_type,
            "action_type": action_type,
            "framework": "openai-agents",
        }
        entry: AnchorEntry = {
            "hash": data_hash,
            "name": name,
            "author": actor,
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

    async def on_tool_end(self, context: Any, agent: Any, tool: Any, result: Any) -> None:
        """Anchor a completed tool invocation."""
        if not self.anchor_tools:
            return

        tool_name = getattr(tool, "name", str(tool))
        agent_label = getattr(agent, "name", self.agent_name)

        data_hash = _hash_data(
            {
                "tool": tool_name,
                "agent": agent_label,
                "output": str(result),
            }
        )
        self._anchor(
            action_type="tool_end",
            data_hash=data_hash,
            name=f"tool-{tool_name}-{data_hash[:8]}.json",
            context=f"Tool {tool_name} completed by {agent_label}",
            actor_override=agent_label,
        )

    async def on_agent_end(self, context: Any, agent: Any, output: Any) -> None:
        """Anchor a completed agent run."""
        if not self.anchor_agent:
            return

        agent_label = getattr(agent, "name", self.agent_name)

        data_hash = _hash_data(
            {
                "agent": agent_label,
                "output": str(output),
            }
        )
        self._anchor(
            action_type="agent_end",
            data_hash=data_hash,
            name=f"agent-{agent_label}-{data_hash[:8]}.json",
            context=f"Agent {agent_label} run completed",
            actor_override=agent_label,
        )

        if self.batch_mode:
            self.flush()

    async def on_agent_start(self, context: Any, agent: Any) -> None:
        pass

    async def on_tool_start(self, context: Any, agent: Any, tool: Any) -> None:
        pass

    async def on_handoff(self, context: Any, from_agent: Any, to_agent: Any) -> None:
        pass


class KallidoTracingProcessor(_TracingProcessor):  # type: ignore[misc]
    """Span-based tracing processor for Kallido record."""

    def __init__(
        self,
        api_key: str = "",
        client: Optional[KallidoClient] = None,
        agent_name: str = "openai-agent",
        anchor_tool_spans: bool = True,
        anchor_agent_spans: bool = True,
    ) -> None:
        self.client = client or KallidoClient(api_key=api_key)
        self.agent_name = agent_name
        self.anchor_tool_spans = anchor_tool_spans
        self.anchor_agent_spans = anchor_agent_spans
        self._pending: list[AnchorEntry] = []

    def _anchor(
        self,
        action_type: str,
        data_hash: str,
        name: str,
        context: str = "",
        actor_override: Optional[str] = None,
    ) -> None:
        actor = actor_override or self.agent_name
        del context  # never placed in public metadata
        metadata: dict[str, Any] = {
            "actor": actor,
            "action": data_hash,
            "action_taken_at": datetime.now(timezone.utc).isoformat(),
            "rationale": action_type,
            "action_type": action_type,
            "framework": "openai-agents",
        }
        entry: AnchorEntry = {
            "hash": data_hash,
            "name": name,
            "author": actor,
            "metadata": metadata,
        }
        self.client.anchor(
            hash=entry["hash"],
            name=entry["name"],
            author=entry["author"],
            metadata=entry["metadata"],
        )

    def on_span_start(self, span: Any) -> None:
        """Called when a span starts. No-op — record happens on end."""

    def on_span_end(self, span: Any) -> None:
        """Anchor a completed span if its kind is tool, function, or agent."""
        span_data = getattr(span, "span_data", None)
        if span_data is None:
            return

        kind = getattr(span_data, "type", None)

        if kind in ("tool", "function") and self.anchor_tool_spans:
            tool_name = getattr(span_data, "name", None) or self.agent_name
            candidates = (getattr(span_data, key, None) for key in ("output", "result"))
            output = next((value for value in candidates if value is not None), "")
            data_hash = _hash_data(dict(span_kind=kind, tool=tool_name, output=str(output)))
            self._anchor(
                action_type="tool_span_end",
                data_hash=data_hash,
                name=f"span-tool-{tool_name}-{data_hash[:8]}.json",
                context=f"Tool span {tool_name} completed",
                actor_override=tool_name,
            )
        elif kind == "agent" and self.anchor_agent_spans:
            agent_label = getattr(span_data, "name", self.agent_name)
            output = getattr(span_data, "output", "")
            data_hash = _hash_data(
                {
                    "span_kind": "agent",
                    "agent": agent_label,
                    "output": str(output),
                }
            )
            self._anchor(
                action_type="agent_span_end",
                data_hash=data_hash,
                name=f"span-agent-{agent_label}-{data_hash[:8]}.json",
                context=f"Agent span {agent_label} completed",
                actor_override=agent_label,
            )

    def force_flush(self) -> None:
        """Flush pending data. Currently a no-op (each span anchors immediately)."""

    def shutdown(self) -> None:
        """Shutdown the processor. Currently a no-op."""

    def on_trace_start(self, trace: Any) -> None:
        pass

    def on_trace_end(self, trace: Any) -> None:
        self.force_flush()
