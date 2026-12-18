# Running the examples

Run from the Python SDK directory, for example `python -m examples.autogen.main` or
`python -m examples.crewai-crew.timing_breakdown`. Replace the folder and module names
to try a different framework. The timing demos use a local client by default.
Pass a configured client to `demonstrate` to submit the same fields to the API.

`python -m examples.compliance_observability` prints a policy summary and structured events.
`python -m examples.langchain_async_chain` runs two jobs concurrently. The LangChain and
LlamaIndex examples require their respective optional framework dependencies.
No demo needs an API key in its default mode.
