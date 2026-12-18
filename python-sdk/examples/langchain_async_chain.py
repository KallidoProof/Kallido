import asyncio
import json
from unittest.mock import Mock

from kallido import Record
from kallido.integrations.crewai import KallidoAnchorTool
from langchain_core.runnables import RunnableLambda


async def main():
    client = Mock()
    client.anchor.side_effect = [Record.from_dict({"record_id": key}) for key in ("route", "eta")]
    tool = KallidoAnchorTool(client=client)
    chain = RunnableLambda(str.upper) | RunnableLambda(tool._run) | RunnableLambda(json.loads)
    receipts = await chain.abatch(["north", "noon"])
    print(f"Async demo collected {len(receipts)} receipts")


if __name__ == "__main__":
    asyncio.run(main())
