"""Inspect the batch emitted when a LlamaIndex trace closes."""
from unittest.mock import Mock
from llama_index.core.callbacks.schema import CBEventType
from kallido.integrations.llamaindex import KallidoCallbackHandler


def main():
    transport = Mock()
    transport.anchor_batch.return_value.results = []
    recorder = KallidoCallbackHandler(client=transport, agent_name="catalog", batch_mode=True)
    recorder.start_trace("catalog-search")
    for kind, request, answer in [
        (CBEventType.QUERY, {"query_str": "shipping"}, "Delivery takes two days."),
        (CBEventType.LLM, {"messages": ["When will this arrive?"]}, "In two days."),
    ]:
        event = recorder.on_event_start(kind, request, event_id=kind.value + "-01")
        recorder.on_event_end(kind, {"response": answer}, event_id=event)
    recorder.end_trace("catalog-search")
    for entry in transport.anchor_batch.call_args.args[0]:
        print(entry["metadata"]["action_type"], entry["hash"])


if __name__ == "__main__":
    main()
