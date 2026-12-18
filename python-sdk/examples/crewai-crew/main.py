from unittest.mock import Mock

from kallido import Record
from kallido.integrations.crewai import KallidoCrewCallback


def main():
    client = Mock()
    client.anchor.side_effect = [
        Record.from_dict({"record_id": label}) for label in ("map", "eta", "delivery")
    ]
    crew = KallidoCrewCallback(client=client, crew_name="dispatch")
    route = crew.on_task_complete("planner", "Choose route", "North")
    eta = crew.on_task_complete("driver", "Estimate arrival", "Noon")
    summary = crew.on_crew_complete("dispatch", "Deliver parcel", [route, eta])
    print(f"Demo {summary['record_id']} links {summary['tasks_anchored']} tasks")


if __name__ == "__main__":
    main()
