"""DeerFlow + Kallido: anchor agent outputs on the Solana blockchain."""

import json
from unittest.mock import MagicMock

from kallido.integrations.deerflow import KallidoDeerFlowSkill


def main():
    mock_client = MagicMock()
    mock_client.anchor.return_value = MagicMock(
        record_id="record-df-001",
        hash="abc123def456",
        status="final", chain=MagicMock(tx="0x" + "1" * 64, explorer_url=None),
    )

    skill = KallidoDeerFlowSkill(client=mock_client, agent_name="example-researcher")

    print("=== DeerFlow Kallido Skill Demo ===\n")

    print("1. Anchor plain text:")
    result = skill._run("The Q3 revenue report shows $4.2M, up 15% YoY.")
    parsed = json.loads(result)
    print(f"   record_id:  {parsed['record_id']}")
    print(f"   hash: {parsed['hash']}")
    print(f"   status:    {parsed['status']}")
    print(f"   verify:    https://kallido.xyz/record/{parsed['record_id']}")

    print("\n2. Anchor with custom metadata:")
    result = skill._run(json.dumps({
        "content": "Market analysis: AI sector growing 40% annually",
        "name": "market-analysis.json",
        "author": "market-analyst",
        "rationale": "Annual market review record",
    }))
    parsed = json.loads(result)
    print(f"   record_id:          {parsed['record_id']}")
    print(f"   tx:  {parsed['tx']}")
    print(f"   status:            {parsed['status']}")

    print("\n3. Record metadata (Decision Record framework):")
    call_kwargs = mock_client.anchor.call_args.kwargs
    meta = call_kwargs["metadata"]
    print(f"   actor:       {meta['actor']}")
    print(f"   action:      {meta['action'][:16]}...")
    print(f"   action_taken_at:      {meta['action_taken_at']}")
    print(f"   rationale:       {meta['rationale']}")
    print(f"   framework: {meta['framework']}")

    print(f"\nTotal records: {mock_client.anchor.call_count}")
    print()
    print("In production, replace mock_client with KallidoClient(api_key='kd_example_key')")


if __name__ == "__main__":
    main()
