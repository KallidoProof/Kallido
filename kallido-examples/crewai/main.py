"""Record a crew review and verify the resulting records."""
from kallido import KallidoClient, KallidoError
from kallido.integrations.crewai import KallidoAnchorTool, KallidoCrewCallback


def main():
    client = KallidoClient.register("crewai-demo")
    crew = KallidoCrewCallback(client=client, crew_name="warehouse")
    outputs = {}
    for role, task, result in [
        ("counter", "Count units", "Twelve units"),
        ("planner", "Check demand", "Three reservations"),
        ("reviewer", "Calculate available stock", "Nine available"),
    ]:
        entry = crew.on_task_complete(role, task, result)
        outputs[role] = result
        print(role, client.get_record(entry["record_id"]).status)
    report = crew.on_crew_complete("warehouse", "Check inventory", outputs)
    print("Crew record", report["record_id"], report["tasks_anchored"])
    print(KallidoAnchorTool(client=client)._run("Release the approved inventory report."))


if __name__ == "__main__":
    try:
        main()
    except KallidoError as error:
        raise SystemExit(f"{error.code}: {error} (retry delay: {error.retry_after})")
