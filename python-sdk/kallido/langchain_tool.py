"""LangChain BaseTool wrapper for one-line Kallido decision record."""

import asyncio
from typing import Any, Optional

from ._policy import record_checked
from .client import KallidoClient
from .integrations._events import optional_symbol

BaseTool = optional_symbol("BaseTool", "langchain_core.tools", "langchain.tools")
BaseModel = optional_symbol("BaseModel", "pydantic.v1", "pydantic")
Field = optional_symbol("Field", "pydantic.v1", "pydantic")


class _AnchorInput(BaseModel):  # type: ignore[misc,valid-type]  # BaseModel is Any when langchain is not installed
    """Input schema for KallidoAnchorTool."""

    decision_text: str = Field(
        default="",
        description=(
            "A sanitized stated rationale record as a plain string, never "
            "private step-by-step reasoning or internal chain-of-thought. "
            "SHA-256 hashed automatically to produce hash. "
            "Leave empty if you supply hash directly."
        ),
    )
    hash: Optional[str] = Field(
        default=None,
        description=(
            "Pre-computed 64-char lowercase hex SHA-256 digest. "
            "If omitted, it is derived from decision_text."
        ),
    )
    confidence_level: float = Field(
        ...,
        description="Agent's self-assessed confidence between 0.0 and 1.0.",
    )
    threshold_stage: str = Field(
        default="pre-commitment",
        description="Decision stage: initial, partial, pre-commitment or final.",
    )
    decision_id: str = Field(..., description="Identifier shared by every stage of this decision.")
    reversibility_class: Optional[str] = Field(
        default=None,
        description="Use reversible, costly or irreversible. Irreversible decisions need at least 0.95 confidence.",
    )
    name: Optional[str] = Field(
        default=None,
        description=("Label for the record artifact. Defaults to '<decision_id>-<stage>.json'."),
    )
    actor: Optional[str] = Field(
        default=None,
        description=(
            "Decision Record metadata — agent identity. Defaults to the tool's author value when omitted."
        ),
    )
    action: Optional[str] = Field(
        default=None,
        description=(
            "Decision Record metadata — action hash or description. Defaults to the SHA-256 hash when omitted."
        ),
    )
    action_taken_at: Optional[str] = Field(
        default=None,
        description=(
            "Decision Record metadata — ISO-8601 timestamp. Defaults to the current UTC time when omitted."
        ),
    )
    rationale: Optional[str] = Field(
        default=None,
        description=("Public rationale label. The SDK fingerprints this value before sending it."),
    )
    metadata: Optional[dict[str, Any]] = Field(
        default=None,
        description=(
            "Extra key-value pairs stored alongside the record. "
            "Merged with the auto-generated Decision Record fields — caller keys take precedence."
        ),
    )
    author: Optional[str] = Field(
        default=None,
        description=(
            "Override the record author for this specific call. "
            "Defaults to the tool-level author set at construction time."
        ),
    )


class KallidoAnchorTool(BaseTool):  # type: ignore[misc,valid-type]  # BaseTool is Any when langchain is not installed
    """LangChain tool that anchors an agent decision in one line."""

    name: str = "kallido_anchor"
    description: str = (
        "Anchor an agent decision on-chain via Kallido, then run the compliance gate. "
        "Returns the transaction hash when the policy check passes. "
        "Raises PolicyIncidentError if the decision violates the governance policy."
    )
    args_schema: type[BaseModel] = _AnchorInput  # type: ignore[valid-type]

    api_key: str = ""
    author: str = "langchain-agent"
    _client: Optional[KallidoClient] = None

    def __init__(
        self,
        api_key: str = "",
        author: str = "langchain-agent",
        client: Optional[KallidoClient] = None,
        **kwargs: Any,
    ) -> None:
        super().__init__(api_key=api_key, author=author, **kwargs)
        self._client = client or KallidoClient(api_key=api_key)

    def _run(
        self,
        confidence_level: float,
        decision_id: str,
        decision_text: str = "",
        hash: Optional[str] = None,
        threshold_stage: str = "pre-commitment",
        reversibility_class: Optional[str] = None,
        name: Optional[str] = None,
        author: Optional[str] = None,
        actor: Optional[str] = None,
        action: Optional[str] = None,
        action_taken_at: Optional[str] = None,
        rationale: Optional[str] = None,
        metadata: Optional[dict[str, Any]] = None,
    ) -> str:
        assert self._client is not None
        return record_checked(
            self._client,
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

    async def _arun(
        self,
        confidence_level: float,
        decision_id: str,
        decision_text: str = "",
        hash: Optional[str] = None,
        threshold_stage: str = "pre-commitment",
        reversibility_class: Optional[str] = None,
        name: Optional[str] = None,
        author: Optional[str] = None,
        actor: Optional[str] = None,
        action: Optional[str] = None,
        action_taken_at: Optional[str] = None,
        rationale: Optional[str] = None,
        metadata: Optional[dict[str, Any]] = None,
    ) -> str:
        """Async variant of :meth:`_run`."""
        return await asyncio.to_thread(
            self._run,
            confidence_level=confidence_level,
            decision_id=decision_id,
            decision_text=decision_text,
            hash=hash,
            threshold_stage=threshold_stage,
            reversibility_class=reversibility_class,
            name=name,
            author=author,
            actor=actor,
            action=action,
            action_taken_at=action_taken_at,
            rationale=rationale,
            metadata=metadata,
        )
