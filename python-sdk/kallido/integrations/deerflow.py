"""DeerFlow native skill integration for Kallido record."""

import json
from datetime import datetime, timezone
from typing import Any, Optional

from ..client import KallidoClient
from ._events import digest_event as _hash_data


def _parse_content(value: Any) -> dict[str, Any]:
    if isinstance(value, dict):
        return value
    if isinstance(value, str):
        try:
            obj = json.loads(value)
            if isinstance(obj, dict):
                return obj
        except json.JSONDecodeError:
            pass
    return {"content": str(value)}


class KallidoDeerFlowSkill:
    """DeerFlow skill that anchors content on the blockchain."""

    name: str = "kallido_anchor"
    description: str = (
        "Anchor a piece of content on the Solana blockchain for "
        "record-of-existence and accountability. Input: plain text or "
        "JSON with 'content', optional 'name', 'author', 'rationale'."
    )

    def __init__(
        self,
        api_key: str = "",
        client: Optional[KallidoClient] = None,
        agent_name: str = "deerflow-agent",
    ) -> None:
        self.client = client or KallidoClient(api_key=api_key)
        self.agent_name = agent_name

    def _run(self, input_text: Any) -> str:
        """Anchor the input content and return a JSON result."""
        data = _parse_content(input_text)
        content = data.get("content", input_text)
        name = data.get("name", "deerflow-output.json")
        author = data.get("author", self.agent_name)
        rationale = data.get("rationale", "skill_record")

        content_hash = _hash_data(content)

        record = self.client.anchor(
            hash=content_hash,
            name=name,
            author=author,
            rationale=rationale,
            metadata={
                "actor": author,
                "action": content_hash,
                "action_taken_at": datetime.now(timezone.utc).isoformat(),
                "action_type": "skill_record",
                "framework": "deerflow",
            },
        )

        return json.dumps(
            {
                "record_id": record.record_id,
                "hash": record.hash,
                "tx": record.chain.tx,
                "status": record.status,
            }
        )
