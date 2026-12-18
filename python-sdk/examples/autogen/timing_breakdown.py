from examples.timing import demonstrate

if __name__ == "__main__":
    demonstrate(
        "autogen",
        [
            ("driver", "instruction_following", "North"),
            ("reviewer", "autonomous_inference", "Confirmed"),
        ],
    )
