"""Exercise AutoGen send and receive hooks without connecting to a model."""
from collections import defaultdict
from unittest.mock import Mock
from kallido.integrations.autogen import register_kallido_hooks


class Mailbox:
    def __init__(self, name, client):
        self.name = name
        self.callbacks = defaultdict(list)
        register_kallido_hooks(self, client=client, agent_name=name)

    def register_hook(self, hookable_method, hook):
        self.callbacks[hookable_method].append(hook)

    def apply(self, phase, text):
        for callback in self.callbacks[phase]:
            text = callback(text)
        return text


def main():
    client = Mock()
    planner, reviewer = [Mailbox(role, client) for role in ("planner", "reviewer")]
    for sender, recipient, text in [
        (planner, reviewer, "Check the inventory before ordering."),
        (reviewer, planner, "We have twelve units available."),
    ]:
        sent = sender.apply("process_message_before_send", text)
        received = recipient.apply("process_last_received_message", sent)
        assert received == text
    for call in client.anchor.call_args_list:
        meta = call.kwargs["metadata"]
        print(meta["actor"], meta["action_type"], call.kwargs["hash"])


if __name__ == "__main__":
    main()
