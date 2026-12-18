"""Data models for the Kallido SDK."""

from dataclasses import dataclass, field
from typing import Any, Literal, Optional, TypedDict, Union, cast

ReversibilityClass = Literal["reversible", "costly", "irreversible"]

JurisdictionType = Literal["instruction_following", "autonomous_inference", "human_approved"]
JURISDICTION_TYPES: tuple[str, ...] = (
    "instruction_following",
    "autonomous_inference",
    "human_approved",
)
"""Tuple of all valid :data:`JurisdictionType` values — useful for runtime validation."""


class TimingBreakdown(TypedDict, total=False):
    """Decomposed decision timeline for forensic audit."""

    instruction_received_at: str
    reasoning_started_at: str
    action_taken_at: str
    jurisdiction_type: JurisdictionType
    reasoning_duration_ms: Optional[int]
    total_duration_ms: Optional[int]


class _AnchorEntryRequired(TypedDict):
    hash: str
    name: str


class AnchorEntry(_AnchorEntryRequired, total=False):
    """Typed shape for a hash-based entry passed to anchor_hash or anchor_batch."""

    author: str
    metadata: dict[str, Any]
    timing: TimingBreakdown


class PathAnchorEntry(TypedDict, total=False):
    """Local file to hash before submission."""

    timing: TimingBreakdown
    path: str
    name: str
    author: str
    metadata: dict[str, Any]


BatchFileEntry = Union[AnchorEntry, PathAnchorEntry]
"""Union of all entry shapes accepted by :meth:`KallidoClient.anchor_batch`."""


class TrackRecord(TypedDict):
    wallet: str
    score: int
    grade: Literal["New", "Established", "Proven", "Exemplary"]
    rank: Optional[int]
    components: dict[str, float]
    penalties: dict[str, float]
    anchors_total: int
    anchors_30d: int
    active_weeks_12: int
    first_anchor_at: Optional[str]
    last_anchor_at: Optional[str]
    updated_at: str


RecordStatus = Literal["pending", "final", "failed"]


@dataclass
class Chain:
    id: Optional[str] = None
    name: str = ""
    tx: Optional[str] = None
    explorer_url: Optional[str] = None
    status: Optional[RecordStatus] = None
    cluster: Optional[str] = None


@dataclass
class TrialInfo:
    limit: int = 0
    used: int = 0
    left: int = 0


@dataclass
class Webhook:
    url: str
    secret: str = field(repr=False)


@dataclass
class ContextDriftStage:
    """Per-stage context snapshot from a context-drift check."""

    record_id: str
    context_break: bool = False
    drifted_fields: list[str] = field(default_factory=list)
    raw: dict[str, Any] = field(default_factory=dict, repr=False)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "ContextDriftStage":
        return cls(
            data.get("record_id", ""),
            context_break=bool(data.get("context_break")),
            drifted_fields=list(data.get("drifted_fields") or []),
            raw=data,
        )


@dataclass
class _DecisionState:
    decision_id: str = ""
    context_coherent: bool = True
    drift_score: float = 0.0


@dataclass
class ContextDrift(_DecisionState):
    """Differences observed between snapshots for one decision."""

    fields_drifted: list[str] = field(default_factory=list)
    fields_stable: list[str] = field(default_factory=list)
    fields_absent: list[str] = field(default_factory=list)
    stages: list[ContextDriftStage] = field(default_factory=list)
    raw: dict[str, Any] = field(default_factory=dict, repr=False)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "ContextDrift":
        groups = {
            key: list(data.get(key) or [])
            for key in ("fields_drifted", "fields_stable", "fields_absent")
        }
        snapshots = [ContextDriftStage.from_dict(row) for row in data.get("stages") or []]
        return cls(
            decision_id=data.get("decision_id", ""),
            drift_score=data.get("drift_score", 0.0),
            context_coherent=data.get("context_coherent", True),
            stages=snapshots,
            raw=data,
            **groups,
        )


@dataclass
class PolicyIncident:
    """A single policy incident detected by the server."""

    record_id: str
    confidence_level: Optional[float]
    reversibility_class: str
    threshold_stage: Optional[str]
    threshold: float
    rule: str

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "PolicyIncident":
        return cls(
            data.get("record_id", ""),
            data.get("confidence_level"),
            data.get("reversibility_class", ""),
            data.get("threshold_stage"),
            float(data.get("threshold", 0.0)),
            data.get("rule", ""),
        )


@dataclass
class ConfidenceTrailStage:
    """One stage anchor in a confidence trail."""

    record_id: str
    confidence_level: Optional[float]
    threshold_stage: Optional[str]
    reversibility_class: Optional[str] = None
    anchored_at: str = ""
    chain: Chain = field(default_factory=Chain)
    timing_breakdown: Optional[TimingBreakdown] = None
    name: str = ""
    hash: str = ""
    author: Optional[str] = None
    metadata: dict[str, Any] = field(default_factory=dict)
    policy_incidents: list[PolicyIncident] = field(default_factory=list)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "ConfidenceTrailStage":
        metadata = data.get("metadata", {})
        incidents_raw = data.get("policy_incidents", [])
        return cls(
            record_id=data.get("record_id", ""),
            confidence_level=data.get("confidence_level", metadata.get("confidence_level", 0.0)),
            threshold_stage=data.get("threshold_stage", metadata.get("threshold_stage", "")),
            reversibility_class=data.get(
                "reversibility_class", metadata.get("reversibility_class")
            ),
            anchored_at=data.get("anchored_at", ""),
            chain=Chain(**(data.get("chain") or {})),
            timing_breakdown=data.get("timing_breakdown"),
            name=data.get("name", ""),
            hash=data.get("hash", ""),
            author=data.get("author"),
            metadata=metadata,
            policy_incidents=[PolicyIncident.from_dict(v) for v in incidents_raw],
        )


@dataclass
class ConfidenceTrail:
    """Full confidence trail for a decision chain."""

    decision_id: str
    total_anchors: int = 0
    current_confidence: Optional[float] = 0.0
    current_stage: Optional[str] = ""
    is_finalized: bool = False
    policy_compliant: bool = True
    policy_incidents: list[PolicyIncident] = field(default_factory=list)
    stages: list[ConfidenceTrailStage] = field(default_factory=list)
    raw: dict[str, Any] = field(default_factory=dict, repr=False)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "ConfidenceTrail":
        """Create a ConfidenceTrail from an API response dictionary."""
        stages = [ConfidenceTrailStage.from_dict(s) for s in data.get("stages", [])]
        return cls(
            decision_id=data.get("decision_id", ""),
            total_anchors=data.get("total_anchors", len(stages)),
            current_confidence=data.get("current_confidence", 0.0),
            current_stage=data.get("current_stage", ""),
            is_finalized=data.get("is_finalized", False),
            stages=stages,
            raw=data,
            **_policy_fields(data),
        )


def _policy_fields(data: dict[str, Any]) -> dict[str, Any]:
    incidents = [PolicyIncident.from_dict(item) for item in data.get("policy_incidents") or []]
    return {"policy_compliant": data.get("policy_compliant", True), "policy_incidents": incidents}


@dataclass
class PolicyCheckResult:
    """Lightweight governance compliance report for a decision chain."""

    decision_id: str
    total_anchors: int = 0
    policy_compliant: bool = True
    policy_incidents: list[PolicyIncident] = field(default_factory=list)
    checked_at: str = ""
    raw: dict[str, Any] = field(default_factory=dict, repr=False)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "PolicyCheckResult":
        """Create a PolicyCheckResult from an API response dictionary."""
        return cls(
            data.get("decision_id", ""),
            total_anchors=data.get("total_anchors", 0),
            checked_at=data.get("checked_at", ""),
            raw=data,
            **_policy_fields(data),
        )


@dataclass
class AlignmentLinkResult:
    """Result of closing the intent→outcome alignment loop via POST /v1/alignment/link."""

    success: bool = False
    already_linked: bool = False
    alignment_check_id: str = ""
    intent_record_id: str = ""
    linked_record_id: Optional[str] = None
    intent_hash: str = ""
    alignment_score: Optional[float] = None
    alignment_score_percent: Optional[int] = None
    linked: bool = False
    created_at: Optional[str] = None
    score_breakdown: dict[str, Any] = field(default_factory=dict)
    message: str = ""
    raw: dict[str, Any] = field(default_factory=dict, repr=False)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "AlignmentLinkResult":
        """Create a AlignmentLinkResult from an API response dictionary."""
        cc = data.get("alignment_check") or {}
        return cls(
            success=data.get("success", False),
            already_linked=data.get("already_linked", False),
            alignment_check_id=cc.get("id", ""),
            intent_record_id=cc.get("intent_record_id", ""),
            linked_record_id=cc.get("linked_record_id"),
            intent_hash=cc.get("intent_hash", ""),
            alignment_score=data.get("alignment_score"),
            alignment_score_percent=data.get("alignment_score_percent", cc.get("alignment_score")),
            linked=data.get("linked", False),
            created_at=cc.get("created_at"),
            score_breakdown=data.get("score_breakdown") or {},
            message=data.get("message", ""),
            raw=data,
        )


@dataclass
class Record:
    """A write receipt or public record. The reference arrives with the transaction."""

    record_id: str
    name: str
    hash: str
    status: RecordStatus
    record_url: str
    chain: Chain
    record_ref: Optional[str] = None
    anchored_at: Optional[str] = None
    author: Optional[str] = None
    metadata: Optional[dict[str, Any]] = None
    existing: Optional[bool] = None
    trial: Optional[TrialInfo] = None
    webhook: Optional[Webhook] = None
    timing_breakdown: Optional[TimingBreakdown] = None
    reversibility_class: Optional[ReversibilityClass] = None

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "Record":
        metadata = data.get("metadata") or {}
        timing = data.get("timing_breakdown") or metadata.get("timing_breakdown") or metadata
        fields = {
            k: timing[k] for k in TimingBreakdown.__annotations__ if timing.get(k) is not None
        }
        return cls(
            record_id=data["record_id"],
            name=data.get("name", ""),
            hash=data.get("hash", ""),
            status=data.get("status", "pending"),
            record_url=data.get("record_url", ""),
            record_ref=data.get("record_ref"),
            chain=Chain(**(data.get("chain") or {})),
            anchored_at=data.get("anchored_at"),
            author=data.get("author"),
            metadata=data.get("metadata"),
            existing=data.get("existing"),
            trial=TrialInfo(**data["trial"]) if data.get("trial") else None,
            webhook=Webhook(**data["webhook"]) if data.get("webhook") else None,
            timing_breakdown=cast(TimingBreakdown, fields) if fields else None,
            reversibility_class=metadata.get("reversibility_class"),
        )


@dataclass
class BatchFailure:
    hash: str
    name: str
    status: Literal["failed"]
    reason: str


@dataclass
class BatchResultSummary:
    """Summary of a batch record request."""

    total: int = 0
    created: int = 0
    existing: int = 0

    @property
    def anchored(self) -> int:
        return self.created

    @property
    def failed(self) -> int:
        return self.total - self.created - self.existing


@dataclass
class BatchResult:
    """Result of a batch record request."""

    batch_id: str = ""
    trial: Optional[TrialInfo] = None
    credits: Optional[dict[str, Any]] = None
    results: list[Union[Record, BatchFailure]] = field(default_factory=list)
    summary: BatchResultSummary = field(default_factory=BatchResultSummary)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "BatchResult":
        """Create a BatchResult from an API response dictionary."""
        raw_results = data.get("results", [])
        results = [BatchFailure(**r) if "reason" in r else Record.from_dict(r) for r in raw_results]

        summary = BatchResultSummary(
            total=data.get("total", len(raw_results)),
            created=data.get("created", 0),
            existing=data.get("existing", 0),
        )

        return cls(
            batch_id=data.get("batch_id", ""),
            trial=TrialInfo(**data["trial"]) if data.get("trial") else None,
            credits=data.get("credits"),
            results=results,
            summary=summary,
        )


@dataclass
class PricingTier:
    """A single pricing tier."""

    min_records: int = 0
    max_records: Optional[int] = None
    price_usd: float = 0.0

    @classmethod
    def from_dict(cls, row: dict[str, Any]) -> "PricingTier":
        return cls(
            row.get("min_records", row.get("min", 0)),
            row.get("max_records", row.get("max")),
            row.get("price_usd", 0.0),
        )


@dataclass
class _PricingProtocol:
    """Protocol identity included in price responses."""

    protocol: str = ""
    version: str = ""


@dataclass
class PricingInfo(_PricingProtocol):
    """Published tiers and methods for this protocol."""

    price_usd: float = 0.0
    tiers: list[PricingTier] = field(default_factory=list)
    payment_methods: list[dict[str, str]] = field(default_factory=list)
    raw: dict[str, Any] = field(default_factory=dict, repr=False)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "PricingInfo":
        """Create a PricingInfo from an API response dictionary."""
        tiers = [PricingTier.from_dict(row) for row in data.get("tiers") or []]

        return cls(
            protocol=data.get("protocol", ""),
            version=data.get("version", ""),
            price_usd=data.get("price_usd", data.get("current_price_usd", 0.0)),
            tiers=tiers,
            payment_methods=data.get("payment_methods", []),
            raw=data,
        )


@dataclass
class RegistrationResult:
    """Result of agent self-service registration."""

    api_key: str = field(repr=False)
    agent_name: str
    agent_id: str = ""
    webhook: Optional[dict[str, Any]] = field(default=None, repr=False)
    trial: TrialInfo = field(default_factory=TrialInfo)
    endpoints: dict[str, str] = field(default_factory=dict)
    raw: dict[str, Any] = field(default_factory=dict, repr=False)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "RegistrationResult":
        """Create a RegistrationResult from an API response dictionary."""
        trial_data = data.get("trial", {})
        trial = TrialInfo(
            limit=trial_data.get("limit", 0),
            used=trial_data.get("used", 0),
            left=trial_data.get("left", 0),
        )
        return cls(
            api_key=data["api_key"],
            agent_id=data.get("agent_id", ""),
            webhook=data.get("webhook"),
            agent_name=data.get("agent_name", ""),
            trial=trial,
            endpoints=data.get("endpoints", {}),
            raw=data,
        )
