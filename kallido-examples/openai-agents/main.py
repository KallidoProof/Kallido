"""OpenAI Agents SDK + Kallido: anchor tool executions and agent completions."""

import asyncio
from types import SimpleNamespace
from unittest.mock import MagicMock

from kallido.integrations.openai_agents import KallidoRunHooks, KallidoTracingProcessor


def make_mock_client():
    client = MagicMock()
    client.anchor.return_value = MagicMock(
        record_id="record-oa-001",
        hash="abc123def456",
        status="final", chain=MagicMock(tx="0x" + "1" * 64, explorer_url=None),
    )
    return client


def make_span(span_type: str, name: str, output: str = ""):
    data = SimpleNamespace(type=span_type, name=name, output=output)
    return SimpleNamespace(span_data=data)


async def demo_run_hooks():
    """Demo: KallidoRunHooks anchoring tool and agent lifecycle events."""
    print("=== RunHooks Demo ===\n")

    mock_client = make_mock_client()
    hooks = KallidoRunHooks(
        client=mock_client,
        agent_name="example-fallback",
        anchor_tools=True,
        anchor_agent=True,
    )

    agent = SimpleNamespace(name="example-researcher")
    web_search = SimpleNamespace(name="web_search")
    summarize = SimpleNamespace(name="summarize")
    ctx = MagicMock()

    print("Tool 1: web_search")
    await hooks.on_tool_end(ctx, agent, web_search, "Q3 revenue: $4.2M, +15% YoY")
    print("  -> anchored")

    print("Tool 2: summarize")
    await hooks.on_tool_end(ctx, agent, summarize, "Strong Q3 driven by AI product growth.")
    print("  -> anchored")

    print("Agent completion")
    await hooks.on_agent_end(ctx, agent, "Final report delivered.")
    print("  -> anchored")

    print(f"\nTotal anchor calls: {mock_client.anchor.call_count}")
    print("\nSample metadata (tool 1):")
    first_call = mock_client.anchor.call_args_list[0]
    meta = first_call.kwargs["metadata"]
    print(f"  actor:    {meta['actor']}")
    print(f"  action_taken_at:   {meta['action_taken_at']}")
    print(f"  rationale:    {meta['rationale']}")
    print(f"  framework: {meta['framework']}")


def demo_tracing_processor():
    """Demo: KallidoTracingProcessor anchoring spans by type."""
    print("\n=== TracingProcessor Demo ===\n")

    mock_client = make_mock_client()
    processor = KallidoTracingProcessor(
        client=mock_client,
        agent_name="example-fallback",
        anchor_tool_spans=True,
        anchor_agent_spans=True,
    )

    print("Span type='function' (local tool call — real SDK type):")
    span1 = make_span("function", "web_search", "Q3 revenue: $4.2M")
    processor.on_span_end(span1)
    print("  -> anchored with actor=web_search")

    print("\nSpan type='tool' (also accepted for compatibility):")
    span2 = make_span("tool", "calculator", "42")
    processor.on_span_end(span2)
    print("  -> anchored with actor=calculator")

    print("\nSpan type='agent' (agent lifecycle):")
    span3 = make_span("agent", "example-researcher", "Report complete.")
    processor.on_span_end(span3)
    print("  -> anchored with actor=research-agent")

    print("\nSpan type='unknown' (filtered out):")
    span4 = make_span("unknown", "other", "data")
    processor.on_span_end(span4)
    print("  -> skipped (not anchored)")

    print(f"\nTotal anchor calls: {mock_client.anchor.call_count}")

    print("\nactor attribution per record:")
    for i, call in enumerate(mock_client.anchor.call_args_list, 1):
        meta = call.kwargs["metadata"]
        print(f"  {i}. actor={meta['actor']}  action={meta['action_type']}")


def main():
    asyncio.run(demo_run_hooks())
    demo_tracing_processor()
    print()
    print("In production, replace mock_client with KallidoClient(api_key='kd_example_key')")
    print("and use real Agent, Runner, and add_trace_processor from openai-agents.")


if __name__ == "__main__":
    main()
