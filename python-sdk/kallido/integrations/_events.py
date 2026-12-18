"""Build framework event records from hashes and public identifiers."""

import hashlib
import json
from datetime import datetime, timezone
from typing import Any

from ..models import AnchorEntry


def digest_event(value: Any) -> str:
    return hashlib.sha256(
        json.dumps(value, default=str, sort_keys=True).encode("utf-8")
    ).hexdigest()


def event_entry(
    framework: str, actor: str, action_type: str, digest: str, name: str, **links: str
) -> AnchorEntry:
    public = dict(
        framework=framework,
        actor=actor,
        rationale=action_type,
        action_type=action_type,
        action=digest,
        action_taken_at=datetime.now(timezone.utc).isoformat(),
    )
    public.update({key: value for key, value in links.items() if value})
    return {"name": name, "hash": digest, "metadata": public, "author": actor}


def optional_symbol(symbol: str, *modules: str) -> Any:
    from importlib import import_module

    for path in modules:
        try:
            return getattr(import_module(path), symbol)
        except (ImportError, AttributeError):
            continue
    raise ImportError(f"Install {modules[0].split('.')[0].replace('_', '-')}-core to use {symbol}")


def dispatch(client: Any, batch: bool, pending: list[AnchorEntry], entry: AnchorEntry) -> None:
    if batch:
        pending.append(entry)
    else:
        client.anchor(**entry)


def drain(client: Any, pending: list[AnchorEntry]) -> list[Any]:
    results = []
    while pending:
        batch = pending[:40]
        response = client.anchor_batch(batch)
        del pending[: len(batch)]
        results.extend(response.results)
    return results
