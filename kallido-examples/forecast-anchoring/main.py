"""Anchor three stages of a fictional weather forecast."""

from uuid import uuid4

from kallido import KallidoClient, hash_bytes


def main():
    client = KallidoClient()
    decision = f"example-forecast-{uuid4().hex}"
    for stage, confidence in [("initial", 0.51), ("pre-commitment", 0.74), ("final", 0.82)]:
        digest = hash_bytes(f"{decision}:rain:{stage}:{confidence}".encode())
        row = client.anchor_forecast(
            digest, f"{stage}.txt", "example-forecaster", confidence, stage, decision,
            actor="example-forecaster", action="forecast-rain", rationale="sample-reading",
        )
        print(row.record_id, row.status, row.record_url)
    trail = client.get_confidence_trail(decision)
    for entry in trail.stages:
        print(entry.threshold_stage, entry.confidence_level, entry.record_id)


if __name__ == "__main__":
    main()
