from examples.timing import demonstrate

if __name__ == "__main__":
    demonstrate(
        "crewai-crew",
        [
            ("planner", "instruction_following", "North"),
            ("driver", "instruction_following", "Noon"),
        ],
    )
