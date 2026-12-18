from unittest.mock import Mock

from kallido import BatchResult
from kallido.integrations.llamaindex import CBEventType, KallidoCallbackHandler


def main():
    client = Mock()
    client.anchor_batch.return_value = BatchResult()
    handler = KallidoCallbackHandler(client=client, batch_mode=True)
    handler.start_trace("dispatch")
    for kind in (CBEventType.QUERY, CBEventType.LLM):
        key = handler.on_event_start(kind, {"prompt": "Next stop?"}, event_id=kind.value)
        handler.on_event_end(kind, {"response": "Station"}, event_id=key)
    handler.end_trace("dispatch")
    print(f"Demo trace submitted {len(client.anchor_batch.call_args.args[0])} events")


if __name__ == "__main__":
    main()
