import json
from unittest.mock import Mock

from kallido import Record
from kallido.integrations.deerflow import KallidoDeerFlowSkill


def main():
    client = Mock()
    client.anchor.side_effect = lambda **row: Record.from_dict(dict(row, record_id=row["name"]))
    skill = KallidoDeerFlowSkill(client=client)
    for item in ["North", json.dumps(dict(name="eta.txt", content="Noon", author="driver"))]:
        receipt = json.loads(skill._run(item))
        print(receipt["record_id"], receipt["hash"], receipt["status"])
    print(f"Demo captured {client.anchor.call_count} records")


if __name__ == "__main__":
    main()
