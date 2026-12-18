"""Group two LangChain runs into one local batch."""
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4
from kallido.integrations.langchain import KallidoCallbackHandler


def main():
    client = Mock()
    client.anchor_batch.return_value.results = []
    callback = KallidoCallbackHandler(client=client, batch_mode=True)
    for prompt, answer in [("What is in stock?", "Twelve units"), ("Reserve three.", "Nine remain")]:
        run = uuid4()
        callback.on_llm_start({"name": "inventory"}, [prompt], run_id=run)
        result = SimpleNamespace(generations=[[SimpleNamespace(text=answer)]])
        callback.on_llm_end(result, run_id=run)
    callback.flush()
    entries = client.anchor_batch.call_args.args[0]
    for item in entries:
        print(item["name"], item["metadata"]["actor"], item["hash"])


if __name__ == "__main__":
    main()
