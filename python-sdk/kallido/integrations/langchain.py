"""Join LangChain callbacks by run ID before recording their digests."""

from typing import Any, Optional, Union
from uuid import UUID

from ..client import KallidoClient
from ..models import AnchorEntry, BatchFailure, Record
from ._events import digest_event, dispatch, drain, event_entry, optional_symbol

BaseCallbackHandler = optional_symbol(
    "BaseCallbackHandler", "langchain_core.callbacks", "langchain.callbacks.base"
)


class KallidoCallbackHandler(BaseCallbackHandler):  # type: ignore[misc,valid-type]  # BaseCallbackHandler is Any when langchain is not installed
    """LangChain callback handler that anchors agent actions on-chain."""

    def __init__(
        self,
        api_key: str = "",
        client: Optional[KallidoClient] = None,
        agent_name: str = "langchain-agent",
        anchor_llm: bool = True,
        anchor_tools: bool = True,
        anchor_chains: bool = False,
        batch_mode: bool = False,
    ) -> None:
        super().__init__()
        self.client = client or KallidoClient(api_key=api_key)
        self.agent_name = agent_name
        self.anchor_llm = anchor_llm
        self.anchor_tools = anchor_tools
        self.anchor_chains = anchor_chains
        self.batch_mode = batch_mode
        self._pending: list[AnchorEntry] = []
        self._runs: dict[UUID, tuple[str, str]] = {}

    def flush(self) -> list[Union[Record, BatchFailure]]:
        return drain(self.client, self._pending)

    def _begin(self, run: UUID, serialized: dict[str, Any], value: Any, fallback: str) -> None:
        info = serialized or {}
        name = info.get("name") or (info.get("id") or [fallback])[-1]
        self._runs[run] = (name, digest_event(value))

    def _finish(self, kind: str, run: UUID, parent: Optional[UUID], output: Any) -> None:
        label = "model" if kind == "llm" else kind
        name, fingerprint = self._runs.pop(run, ("unknown-" + label, ""))
        if kind == "chain":
            data = {"chain": name, "outputs": output}
            action = "chain_completion"
        else:
            field = "prompt_hash" if kind == "llm" else "input_hash"
            data = {label: name, field: fingerprint, "output": output}
            action = kind + "_call"
        entry = event_entry(
            "langchain",
            self.agent_name,
            action,
            digest_event(data),
            f"{kind}-{name}-{str(run)[:8]}.json",
            parent_run_id=str(parent or ""),
        )
        dispatch(self.client, self.batch_mode, self._pending, entry)

    def on_llm_start(
        self,
        serialized: dict[str, Any],
        prompts: list[str],
        *,
        run_id: UUID,
        parent_run_id: Optional[UUID] = None,
        **kwargs: Any,
    ) -> None:
        if self.anchor_llm:
            self._begin(run_id, serialized, prompts, "unknown")

    def on_llm_end(
        self, response: Any, *, run_id: UUID, parent_run_id: Optional[UUID] = None, **kwargs: Any
    ) -> None:
        if self.anchor_llm:
            text = "".join(
                getattr(item, "text", "")
                for group in getattr(response, "generations", [])
                for item in group
            )
            self._finish("llm", run_id, parent_run_id, text)

    def on_tool_start(
        self,
        serialized: dict[str, Any],
        input_str: str,
        *,
        run_id: UUID,
        parent_run_id: Optional[UUID] = None,
        **kwargs: Any,
    ) -> None:
        if self.anchor_tools:
            self._begin(run_id, serialized, input_str, "unknown-tool")

    def on_tool_end(
        self, output: Any, *, run_id: UUID, parent_run_id: Optional[UUID] = None, **kwargs: Any
    ) -> None:
        if self.anchor_tools:
            self._finish("tool", run_id, parent_run_id, str(output))

    def on_chain_start(
        self,
        serialized: dict[str, Any],
        inputs: dict[str, Any],
        *,
        run_id: UUID,
        parent_run_id: Optional[UUID] = None,
        **kwargs: Any,
    ) -> None:
        if self.anchor_chains:
            self._begin(run_id, serialized, None, "unknown")

    def on_chain_end(
        self,
        outputs: dict[str, Any],
        *,
        run_id: UUID,
        parent_run_id: Optional[UUID] = None,
        **kwargs: Any,
    ) -> None:
        if self.anchor_chains:
            self._finish("chain", run_id, parent_run_id, outputs)
        if self.batch_mode and not parent_run_id:
            self.flush()

    def on_chain_error(
        self,
        error: BaseException,
        *,
        run_id: UUID,
        parent_run_id: Optional[UUID] = None,
        **kwargs: Any,
    ) -> None:
        self._runs.pop(run_id, None)
        if self.batch_mode:
            self.flush()

    def on_llm_error(
        self,
        error: BaseException,
        *,
        run_id: UUID,
        parent_run_id: Optional[UUID] = None,
        **kwargs: Any,
    ) -> None:
        self._runs.pop(run_id, None)

    on_tool_error = on_llm_error
