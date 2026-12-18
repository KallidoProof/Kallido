from unittest.mock import Mock

from kallido.integrations.autogen import register_kallido_hooks


def main():
    client = Mock()
    agents = []
    for name in ("dispatch", "courier"):
        agent = Mock()
        hooks = register_kallido_hooks(agent, client, agent_name=name, batch_mode=True)
        agents.append(hooks)
    for sender, receiver, text in [(0, 1, "Use gate A"), (1, 0, "Arrived")]:
        agents[receiver].on_received(agents[sender].on_send(text))
    for hooks in agents:
        hooks.flush()
    print(f"Demo conversation saved in {client.anchor_batch.call_count} batches")


if __name__ == "__main__":
    main()
