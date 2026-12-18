"""Record LlamaIndex query, tool and completion events."""

from typing import Any, Optional

from ..client import KallidoClient
from ..models import AnchorEntry
from ._events import digest_event, dispatch, drain, event_entry, optional_symbol

BaseCallbackHandler = optional_symbol(
    "BaseCallbackHandler", "llama_index.core.callbacks.base", "llama_index.callbacks.base"
)
CBEventType = optional_symbol(
    "CBEventType", "llama_index.core.callbacks.schema", "llama_index.callbacks.schema"
)


class KallidoCallbackHandler(BaseCallbackHandler):  # type: ignore[misc,valid-type]  # BaseCallbackHandler is Any when llama-index is not installed
    """LlamaIndex callback handler that anchors agent actions on-chain."""

    def __init__(
        self,
        api_key: str = "",
        client: Optional[KallidoClient] = None,
        agent_name: str = "llamaindex-agent",
        anchor_llm: bool = True,
        anchor_query: bool = True,
        anchor_function_call: bool = True,
        batch_mode: bool = False,
    ) -> None:
        self._enabled = {
            CBEventType.LLM: anchor_llm,
            CBEventType.QUERY: anchor_query,
            CBEventType.FUNCTION_CALL: anchor_function_call,
        }
        ignored = [event for event in CBEventType if not self._enabled.get(event)]
        super().__init__(event_starts_to_ignore=ignored, event_ends_to_ignore=ignored)
        self.agent_name, self.batch_mode = agent_name, batch_mode
        self.client = client or KallidoClient(api_key=api_key)
        self._pending: list[AnchorEntry] = []
        self._starts: dict[str, str] = {}

    def flush(self) -> None:
        drain(self.client, self._pending)

    def start_trace(self, trace_id: Optional[str] = None) -> None:
        pass

    def end_trace(
        self, trace_id: Optional[str] = None, trace_map: Optional[dict[str, list[str]]] = None
    ) -> None:
        if self.batch_mode:
            self.flush()

    def on_event_start(
        self,
        event_type: Any,
        payload: Optional[dict[str, Any]] = None,
        event_id: str = "",
        parent_id: str = "",
        **kwargs: Any,
    ) -> str:
        if payload is not None and self._enabled.get(event_type):
            self._starts[event_id] = digest_event(payload)
        return event_id

    def on_event_end(
        self,
        event_type: Any,
        payload: Optional[dict[str, Any]] = None,
        event_id: str = "",
        **kwargs: Any,
    ) -> None:
        if not self._enabled.get(event_type):
            return
        result = payload or {}
        kind = event_type.value
        fields = {"start_hash": self._starts.pop(event_id, ""), "event_type": kind}
        prefix, action = kind + "-llamaindex", kind
        if event_type == CBEventType.FUNCTION_CALL:
            fields["tool"] = str(result.get("tool", result.get("function_call", "unknown-tool")))
            prefix = "tool-" + fields["tool"]
            fields["output"] = str(result.get("function_call_response", ""))
        elif event_type == CBEventType.LLM:
            action = "llm_call"
            fields["output"] = str(
                result.get("response", result.get("completion")) or result.get("messages") or ""
            )
        else:
            fields["output"] = str(result.get("response") or "")
        entry = event_entry(
            "llamaindex",
            self.agent_name,
            action,
            digest_event(fields),
            f"{prefix}-{event_id[:8]}.json",
            event_id=event_id,
        )
        dispatch(self.client, self.batch_mode, self._pending, entry)


KallidoLlamaIndexHandler = KallidoCallbackHandler
