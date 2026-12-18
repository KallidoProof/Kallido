from unittest.mock import Mock

from kallido import BatchResult, Record
from kallido.integrations.fetchai import UAgentsRecorder


def main():
    client = Mock()
    client.anchor_batch.side_effect = lambda items: BatchResult(
        results=[Record.from_dict(dict(item, record_id=item["name"])) for item in items]
    )
    recorder = UAgentsRecorder(client=client, batch_mode=True)
    recorder.anchor_incoming = False
    recorder.anchor_incoming("ignore")
    recorder.anchor_incoming = True
    recorder.anchor_incoming("Next stop?", sender="hub", decision_id="trip")
    recorder.anchor_outgoing("Station", recipient="hub", decision_id="trip")
    saved = recorder.flush()
    print(f"Demo trip links {len(saved.results)} messages")


if __name__ == "__main__":
    main()
