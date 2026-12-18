from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

from kallido import BatchResult, Record
from kallido.integrations.langchain import KallidoCallbackHandler


def main(client=None):
    if client is None:
        client = Mock()
        rows = [Record.from_dict({"record_id": name}) for name in ("route", "eta")]
        client.anchor_batch.return_value = BatchResult(results=rows)
        client.get_record.side_effect = rows
    handler = KallidoCallbackHandler(client=client, batch_mode=True)
    for prompt, answer in [("Direction?", "North"), ("Arrival?", "Noon")]:
        run = uuid4()
        handler.on_llm_start({"name": "dispatcher"}, [prompt], run_id=run)
        reply = SimpleNamespace(generations=[[SimpleNamespace(text=answer)]])
        handler.on_llm_end(reply, run_id=run)
    receipts = handler.flush()
    checked = [client.get_record(row.record_id) for row in receipts]
    print(f"Read back {len(checked)} records")
    return [row.record_id for row in checked]


if __name__ == "__main__":
    main()
