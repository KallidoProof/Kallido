"""Main client for the Kallido API."""

import hashlib
import math
import os
import re
from collections.abc import Sequence
from pathlib import Path
from typing import Any, Optional, Union, cast
from urllib.parse import quote

import requests

from .exceptions import KallidoError, ValidationError
from .models import (
    JURISDICTION_TYPES,
    AlignmentLinkResult,
    AnchorEntry,
    BatchFileEntry,
    BatchResult,
    ConfidenceTrail,
    ContextDrift,
    PathAnchorEntry,
    PolicyCheckResult,
    PricingInfo,
    Record,
    RegistrationResult,
    ReversibilityClass,
    TimingBreakdown,
    TrackRecord,
)
from .transport import decode_response
from .utils import hash_file

__version__ = "1.1.0"

DEFAULT_BASE_URL = "https://kallido.xyz"
DEFAULT_TIMEOUT = 30

_CANONICAL_HASH_RE = re.compile(r"^[0-9a-f]{64}$")


def _fingerprint_rationale(value: Any) -> str:
    """Normalize any ``rationale`` value into a privacy-safe SHA-256 fingerprint."""
    if isinstance(value, str) and _CANONICAL_HASH_RE.fullmatch(value):
        return value
    text = value if isinstance(value, str) else str(value)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _timing_fields(values: Optional[TimingBreakdown]) -> dict[str, Any]:
    if not values:
        return {}
    supported = {
        "instruction_received_at",
        "reasoning_started_at",
        "action_taken_at",
        "jurisdiction_type",
    }
    region = values.get("jurisdiction_type")
    if region is not None and region not in JURISDICTION_TYPES:
        raise ValueError(
            "timing['jurisdiction_type'] must be one of: " + ", ".join(JURISDICTION_TYPES)
        )
    return {key: value for key, value in values.items() if key in supported}


def _new_session(key: str) -> requests.Session:
    session = requests.Session()
    session.headers.update(
        {"Content-Type": "application/json", "User-Agent": "kallido-python/" + __version__}
    )
    if key:
        session.headers["Authorization"] = "Bearer " + key
    return session


class KallidoClient:
    """Client for interacting with the Kallido API."""

    def __init__(
        self,
        api_key: str = "",
        base_url: str = "",
        timeout: int = DEFAULT_TIMEOUT,
    ) -> None:
        self.api_key = api_key or os.getenv("KALLIDO_API_KEY", "")
        self.base_url = (base_url or os.getenv("KALLIDO_BASE_URL", "") or DEFAULT_BASE_URL).rstrip(
            "/"
        )
        self.timeout = timeout
        self._session = _new_session(self.api_key)

    def _request(
        self,
        method: str,
        path: str,
        json: Optional[dict[str, Any]] = None,
        params: Optional[dict[str, Any]] = None,
        auth_required: bool = True,
    ) -> dict[str, Any]:
        headers = None if auth_required else {"Authorization": ""}
        for attempt in range(2):
            try:
                response = self._session.request(
                    method,
                    self.base_url + path,
                    json=json,
                    params=params,
                    headers=headers,
                    timeout=self.timeout,
                )
                break
            except requests.RequestException as exc:
                if method != "GET" or attempt or not isinstance(exc, requests.ConnectionError):
                    raise KallidoError(f"Request failed: {exc}") from exc
        return decode_response(response)

    @classmethod
    def register(
        cls,
        agent_name: str,
        base_url: str = "",
        timeout: int = DEFAULT_TIMEOUT,
        *,
        webhook_url: Optional[str] = None,
    ) -> "KallidoClient":
        """Register a new agent and return a configured client."""
        temp = cls(api_key="", base_url=base_url, timeout=timeout)
        data = temp._request(
            "POST",
            "/v1/agents",
            json={
                "agent_name": agent_name,
                **({"webhook_url": webhook_url} if webhook_url else {}),
            },
            auth_required=False,
        )
        result = RegistrationResult.from_dict(data)
        new_client = cls(api_key=result.api_key, base_url=base_url, timeout=timeout)
        new_client.registration = result
        return new_client

    registration: Optional[RegistrationResult] = None

    def anchor_file(
        self,
        path: Union[str, Path],
        author: str,
        name: Optional[str] = None,
        *,
        actor: Optional[str] = None,
        action: Optional[str] = None,
        action_taken_at: Optional[str] = None,
        rationale: Optional[str] = None,
        metadata: Optional[dict[str, Any]] = None,
        webhook_url: Optional[str] = None,
    ) -> Record:
        """Anchor a file by path. The file is hashed locally (SHA-256)."""
        if not self.api_key:
            raise ValueError("api_key is required — call register() or pass an api_key")

        p = Path(path)
        hash = hash_file(p)
        resolved_name = name or p.name

        return self.anchor(
            hash=hash,
            name=resolved_name,
            author=author,
            actor=actor,
            action=action,
            action_taken_at=action_taken_at,
            rationale=rationale,
            metadata=metadata,
            webhook_url=webhook_url,
        )

    def anchor(
        self,
        hash: str,
        name: str,
        author: str,
        *,
        actor: Optional[str] = None,
        action: Optional[str] = None,
        action_taken_at: Optional[str] = None,
        rationale: Optional[str] = None,
        reversibility_class: Optional[ReversibilityClass] = None,
        metadata: Optional[dict[str, Any]] = None,
        webhook_url: Optional[str] = None,
    ) -> Record:
        """Anchor a file using a pre-computed SHA-256 hash."""
        if not self.api_key:
            raise ValueError("api_key is required — call register() or pass an api_key")

        record_metadata: dict[str, Any] = dict(metadata) if metadata else {}
        if actor is not None:
            record_metadata["actor"] = actor
        if action is not None:
            record_metadata["action"] = action
        if action_taken_at is not None:
            record_metadata["action_taken_at"] = action_taken_at
        if rationale is not None:
            record_metadata["rationale"] = _fingerprint_rationale(rationale)
        if reversibility_class is not None:
            record_metadata["reversibility_class"] = reversibility_class
        if "rationale" in record_metadata and record_metadata["rationale"] is not None:
            record_metadata["rationale"] = _fingerprint_rationale(record_metadata["rationale"])

        payload: dict[str, Any] = {
            "name": name,
            "hash": hash,
            "author": author,
        }
        if record_metadata:
            payload["metadata"] = record_metadata
        if webhook_url:
            payload["webhook_url"] = webhook_url
        data = self._request("POST", "/v1/records", json=payload)
        return Record.from_dict(data)

    def anchor_intent(self, hash: str, name: str, author: str, **options: Any) -> Record:
        """Write an intent that an outcome can reference."""
        metadata = {**(options.pop("metadata", None) or {}), "type": "alignment_check"}
        return self.anchor(hash, name, author, metadata=metadata, **options)

    VALID_THRESHOLD_STAGES = ("initial", "partial", "pre-commitment", "final")
    VALID_REVERSIBILITY_CLASSES = ("reversible", "costly", "irreversible")

    def anchor_forecast(
        self,
        hash: str,
        name: str,
        author: str,
        confidence_level: float,
        threshold_stage: str,
        decision_id: str,
        *,
        actor: Optional[str] = None,
        action: Optional[str] = None,
        action_taken_at: Optional[str] = None,
        rationale: Optional[str] = None,
        reversibility_class: Optional[ReversibilityClass] = None,
        timing: Optional[TimingBreakdown] = None,
        metadata: Optional[dict[str, Any]] = None,
        webhook_url: Optional[str] = None,
    ) -> Record:
        """Anchor a file hash with confidence-level anchoring."""
        if not self.api_key:
            raise ValueError("api_key is required — call register() or pass an api_key")
        if not isinstance(confidence_level, (int, float)) or not math.isfinite(confidence_level):
            raise ValueError(
                f"confidence_level must be a finite number between 0.0 and 1.0 — got {confidence_level!r}"
            )
        if not 0 <= confidence_level <= 1:
            raise ValueError("confidence_level must be between 0.0 and 1.0")
        if not decision_id or not decision_id.strip():
            raise ValueError("decision_id is required")
        for field, value, allowed in [
            ("threshold_stage", threshold_stage, self.VALID_THRESHOLD_STAGES),
            ("reversibility_class", reversibility_class, self.VALID_REVERSIBILITY_CLASSES),
        ]:
            if field == "reversibility_class" and value is None:
                continue
            if value not in allowed:
                raise ValueError(field + " must be one of: " + ", ".join(allowed))

        record_metadata = dict(metadata or {})
        record_metadata.update(
            confidence_level=confidence_level,
            threshold_stage=threshold_stage,
            decision_id=decision_id,
        )
        optional = dict(
            actor=actor,
            action=action,
            action_taken_at=action_taken_at,
            rationale=rationale,
            reversibility_class=reversibility_class,
        )
        record_metadata.update({k: v for k, v in optional.items() if v is not None})
        if record_metadata.get("rationale") is not None:
            record_metadata["rationale"] = _fingerprint_rationale(record_metadata["rationale"])
        record_metadata.update(_timing_fields(timing))

        payload: dict[str, Any] = {
            "name": name,
            "hash": hash,
            "author": author,
            "metadata": record_metadata,
        }
        if webhook_url:
            payload["webhook_url"] = webhook_url
        data = self._request("POST", "/v1/records", json=payload)
        return Record.from_dict(data)

    def get_confidence_trail(self, decision_id: str) -> ConfidenceTrail:
        """Retrieve the full confidence trail for a decision chain."""
        data = self._request(
            "GET",
            f"/v1/decisions/{quote(decision_id, safe='')}/trail",
            auth_required=False,
        )
        return ConfidenceTrail.from_dict(data)

    def get_policy_check(self, decision_id: str) -> PolicyCheckResult:
        """Check policy compliance for a decision chain without fetching the full trail."""
        if not decision_id or not decision_id.strip():
            raise ValueError("decision_id is required")
        data = self._request(
            "GET",
            "/v1/records/policy-check",
            params={"decision_id": decision_id},
            auth_required=False,
        )
        return PolicyCheckResult.from_dict(data)

    def get_context_drift(self, decision_id: str) -> ContextDrift:
        """Detect execution context drift across a decision chain."""
        data = self._request(
            "GET",
            f"/v1/decisions/{quote(decision_id, safe='')}/drift",
            auth_required=False,
        )
        return ContextDrift.from_dict(data)

    def anchor_batch(
        self,
        files: Sequence[BatchFileEntry],
        *,
        webhook_url: Optional[str] = None,
    ) -> BatchResult:
        """Anchor multiple files in a single API call (up to 40)."""
        if not self.api_key:
            raise ValueError("api_key is required — call register() or pass an api_key")

        if not 1 <= len(files) <= 40:
            raise ValueError(
                "Batch record supports a maximum of 40 files and requires at least one"
            )

        entries: list[dict[str, Any]] = []
        for f in files:
            if "path" in f:
                f_path = cast(PathAnchorEntry, f)
                p = Path(f_path["path"])
                fhash = hash_file(p)
                fname = f_path.get("name", p.name)
            elif "hash" in f:
                f_hash = cast(AnchorEntry, f)
                fhash = f_hash["hash"]
                fname = f_hash.get("name", "unknown")
            else:
                raise ValueError("Each file entry must contain either 'path' or 'hash'")

            entry: dict[str, Any] = {
                "name": fname,
                "hash": fhash,
            }
            entry_meta: dict[str, Any] = dict(f.get("metadata") or {})
            entry_meta.update(_timing_fields(f.get("timing")))
            if "rationale" in entry_meta and entry_meta["rationale"] is not None:
                entry_meta["rationale"] = _fingerprint_rationale(entry_meta["rationale"])
            if entry_meta:
                entry["metadata"] = entry_meta
            entries.append(entry)

        payload: dict[str, Any] = {"files": entries}
        if webhook_url:
            payload["webhook_url"] = webhook_url
        author = None
        for f in files:
            if f.get("author"):
                author = f.get("author")
                break
        if author:
            payload["author"] = author

        data = self._request("POST", "/v1/records/batch", json=payload)
        return BatchResult.from_dict(data)

    def get_record(self, record_id: str) -> Record:
        """Retrieve a record by its record ID."""
        data = self._request("GET", f"/v1/records/{quote(record_id, safe='')}", auth_required=False)
        return Record.from_dict(data)

    def check(self, hash: str) -> Record:
        """Look up a record by its SHA-256 file hash."""
        data = self._request(
            "GET", f"/v1/records/by-hash/{quote(hash, safe='')}", auth_required=False
        )
        return Record.from_dict(data)

    def link_alignment(self, intent_record_id: str, outcome_record_id: str) -> AlignmentLinkResult:
        """Close the intent→outcome alignment loop via ``POST /v1/alignment/link``."""
        if not intent_record_id or not intent_record_id.strip():
            raise ValidationError("intent_record_id is required")
        if not outcome_record_id or not outcome_record_id.strip():
            raise ValidationError("outcome_record_id is required")
        data = self._request(
            "POST",
            "/v1/alignment/link",
            json={"intent_record_id": intent_record_id, "outcome_record_id": outcome_record_id},
        )
        return AlignmentLinkResult.from_dict(data)

    def get_track_record(self, wallet: str) -> TrackRecord:
        """Read the public score, grade and component breakdown for a wallet."""
        data = self._request(
            "GET", f"/v1/track-record/{quote(wallet, safe='')}", auth_required=False
        )
        return cast(TrackRecord, data)

    def get_pricing(self) -> PricingInfo:
        """Retrieve current pricing information."""
        data = self._request("GET", "/v1/pricing", auth_required=False)
        return PricingInfo.from_dict(data)
