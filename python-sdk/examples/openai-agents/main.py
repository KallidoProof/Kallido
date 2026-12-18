import asyncio
from types import SimpleNamespace
from unittest.mock import Mock

from kallido.integrations.openai_agents import KallidoRunHooks, KallidoTracingProcessor


async def main():
    client = Mock()
    agent = SimpleNamespace(name="dispatcher")
    hooks = KallidoRunHooks(client=client)
    await hooks.on_agent_start(None, agent)
    for tool, result in [("route", "North"), ("eta", "Noon")]:
        await hooks.on_tool_end(None, agent, SimpleNamespace(name=tool), result)
    await hooks.on_agent_end(None, agent, "Ready")

    processor = KallidoTracingProcessor(client=client)
    for kind in ("function", "agent", "generation"):
        span = SimpleNamespace(type=kind, name="dispatch", output="Ready")
        processor.on_span_end(SimpleNamespace(span_data=span))
    print(f"Demo run and trace produced {client.anchor.call_count} records")


if __name__ == "__main__":
    asyncio.run(main())
