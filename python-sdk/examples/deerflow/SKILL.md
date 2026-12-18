---
name: kallido
description: Store the SHA-256 digest of a DeerFlow output and read its public record.
---

# Anchor a DeerFlow output

Use the installed Kallido Python SDK with KALLIDO_API_KEY set in the environment.

~~~python
from kallido.integrations.deerflow import KallidoDeerFlowSkill

skill = KallidoDeerFlowSkill(agent_name="example-worker")
print(skill._run({"content": "sample output", "name": "sample.txt", "rationale": "example-review"}))
~~~

The helper returns a record ID, digest, transaction and status. A pending record can have a null transaction. Read the record with KallidoClient.get_record or compare a digest with KallidoClient.check.
