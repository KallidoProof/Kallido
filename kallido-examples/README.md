# Kallido integration examples

- [AutoGen](autogen/README.md) — Attach the message hook to capture exchanges between two example agents. Inspect the outbound metadata and flush buffered writes.
- [CrewAI](crewai/README.md) — Use the task and crew callbacks to record individual results and the final crew output.
- [DeerFlow](deerflow/README.md) — Feed a string or JSON content to the skill and inspect its returned record ID, digest and chain status.
- [Fetch.ai uAgents](fetchai/README.md) — Record a received message and its reply with a shared decision ID. The middleware also supports wrapping a handler.
- [LangChain](langchain/README.md) — Pass a callback handler to the chain, collect tool and model events and inspect the resulting batch.
- [LlamaIndex](llamaindex/README.md) — Register the callback handler for query events and flush the queued records at the end of a trace.
- [OpenAI Agents SDK](openai-agents/README.md) — Capture agent run events through hooks or attach a tracing processor for selected spans.
- [Forecast anchoring](forecast-anchoring/README.md) — Write a sequence of sample forecasts for one decision and read the ordered stages and confidence levels.
- [Vercel AI SDK](vercel/README.md) — Wrap generation or streaming calls with the middleware. The route example returns public record links with generated output.

Examples using a real service write records under your account. Set `KALLIDO_BASE_URL` and `KALLIDO_API_KEY` for that service. Public metadata is visible with the record.
