"""Record an example conversation with a local stand-in for the SDK."""

from unittest.mock import Mock
from uuid import uuid4

from kallido import Chain, KallidoClient, Record
from kallido.integrations.fetchai import UAgentsRecorder


def sample_record(hash, name, author, **options):
    record_id = str(uuid4())
    return Record(record_id, name, hash, "pending", f"https://example.invalid/record/{record_id}",
                  Chain("solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", "Solana Devnet", status="pending", cluster="devnet"), author=author)


def main():
    client = Mock(spec=KallidoClient)
    client.anchor.side_effect = sample_record
    handler = UAgentsRecorder(client=client, agent_name="example-responder")
    decision = "example-availability"
    print(handler.anchor_incoming("Check availability", sender="example-peer", decision_id=decision))
    print(handler.anchor_outgoing("Available", recipient="example-peer", decision_id=decision))
    print(handler.anchor_action("reserve", {"item": "sample"}, {"reserved": True}))


if __name__ == "__main__":
    main()
