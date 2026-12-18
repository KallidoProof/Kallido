import asyncio
import importlib.util
import sys
from datetime import datetime
from enum import Enum
from importlib import import_module
from types import SimpleNamespace as Obj
from uuid import uuid4

import pytest
from kallido.integrations import autogen, crewai, deerflow, openai_agents
from kallido.integrations.fetchai import UAgentsRecorder, kallido_handler, wrap_agent

from tests.http_mock import FILE, ROW, digest, event

ACTOR = "dispatcher"
AGENT = Obj(name=ACTOR)
TOOL = Obj(name="route")
INPUT = "private request"
OUTPUT = "private result"


@pytest.fixture
def llama(monkeypatch):
    # Exercise callbacks in isolation even without the optional runtime.
    class Kind(str, Enum):
        LLM = "llm"
        QUERY = "query"
        FUNCTION_CALL = "function_call"
        EMBEDDING = "embedding"

    class Base:
        def __init__(self, **options):
            self.options = options

    path = "kallido.integrations.llamaindex"
    if path in sys.modules:
        return sys.modules[path]
    for part, symbol in [
        ("base", Obj(BaseCallbackHandler=Base)),
        ("schema", Obj(CBEventType=Kind)),
    ]:
        monkeypatch.setitem(sys.modules, "llama_index.core.callbacks." + part, symbol)
    spec = importlib.util.find_spec(path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def check_event(body, actor, framework, kind):
    meta = body["metadata"]
    assert meta["actor"] == actor
    assert meta["action"] == body["hash"]
    assert meta["framework"] == framework
    assert meta["action_type"] == kind
    assert meta["rationale"] == digest(kind)
    assert datetime.fromisoformat(meta["action_taken_at"]).tzinfo
    assert "action_context" not in meta
    assert INPUT not in str(meta) and OUTPUT not in str(meta)
    return meta


def lang_event(handler, kind, output=OUTPUT):
    run = uuid4()
    source = {"llm": [INPUT], "tool": INPUT, "chain": {"request": INPUT}}[kind]
    getattr(handler, "on_" + kind + "_start")({"name": "route"}, source, run_id=run)
    result = {
        "llm": Obj(generations=[[Obj(text=output)]]),
        "tool": output,
        "chain": {"answer": output},
    }
    getattr(handler, "on_" + kind + "_end")(result[kind], run_id=run)


def llama_event(module, handler, kind, output=OUTPUT, label="route"):
    category = getattr(module.CBEventType, kind)
    key = "dispatch-7"
    assert handler.on_event_start(category, {"prompt": INPUT}, event_id=key) == key
    data = {"response": output, "tool": label, "function_call_response": output}
    handler.on_event_end(category, data, event_id=key)


def outcome(client, framework, llama, output):
    if framework == "fetchai":
        UAgentsRecorder(client=client).anchor_outgoing(output)
    elif framework == "autogen":
        autogen.KallidoAutoGenHooks(client=client).on_send(output)
    elif framework == "crewai":
        crewai.KallidoCrewCallback(client=client).on_task_complete(ACTOR, INPUT, output)
    elif framework == "deerflow":
        deerflow.KallidoDeerFlowSkill(client=client)._run(output)
    elif framework == "openai":
        hooks = openai_agents.KallidoRunHooks(client=client)
        asyncio.run(hooks.on_agent_end(None, AGENT, output))
    elif framework == "langchain":
        handler = import_module("kallido.integrations.langchain").KallidoCallbackHandler
        lang_event(handler(client=client), "tool", output)
    else:
        llama_event(llama, llama.KallidoCallbackHandler(client=client), "QUERY", output)


@pytest.mark.parametrize(
    "framework", ["fetchai", "autogen", "crewai", "deerflow", "openai", "langchain", "llamaindex"]
)
def test_action_between_intent_and_framework_outcome(api, framework, llama):
    if framework == "langchain":
        pytest.importorskip("langchain_core")
    api.reply(data=dict(ROW, record_id="plan")).reply()

    def act():
        assert len(api.requests) == 1
        assert api.body()["metadata"]["type"] == "alignment_check"
        return OUTPUT

    intent = api.client.anchor_intent(**FILE)
    assert intent.record_id == "plan"
    outcome(api.client, framework, llama, act())
    assert len(api.requests) == 2
    body = api.body()
    assert body["metadata"]["action"] == body["hash"] != FILE["hash"]
    assert OUTPUT not in str(body)


@pytest.mark.parametrize("kind", ["LLM", "QUERY", "FUNCTION_CALL", "EMBEDDING"])
@pytest.mark.parametrize("enabled", [False, True])
@pytest.mark.parametrize("label", ["route", "lookup"])
def test_llamaindex_fingerprints_start_output_and_tool(api, llama, kind, enabled, label):
    options = {} if enabled or kind == "EMBEDDING" else {"anchor_" + kind.lower(): False}
    handler = llama.KallidoCallbackHandler(client=api.client, agent_name=ACTOR, **options)
    tracked = enabled and kind != "EMBEDDING"
    if tracked:
        api.reply()
    llama_event(llama, handler, kind, label=label)
    if not tracked:
        assert not api.requests
        return
    body = api.body()
    action = "llm_call" if kind == "LLM" else kind.lower()
    meta = check_event(body, ACTOR, "llamaindex", action)
    assert meta["event_id"] == "dispatch-7"
    assert body["author"] == ACTOR
    fields = dict(event_type=kind.lower(), output=OUTPUT, start_hash=event({"prompt": INPUT}))
    if kind == "FUNCTION_CALL":
        fields.update(tool=label)
        assert "tool-" + label in body["name"]
        assert label not in str(meta)
    else:
        assert kind.lower() + "-llamaindex" in body["name"]
    assert body["hash"] == event(fields)


@pytest.mark.parametrize("kind", ["tool", "llm", "chain"])
@pytest.mark.parametrize("enabled", [True, False])
def test_langchain_callbacks(api, kind, enabled):
    pytest.importorskip("langchain_core")
    from kallido.integrations.langchain import KallidoCallbackHandler

    flags = {"tool": "anchor_tools", "llm": "anchor_llm", "chain": "anchor_chains"}
    options = {} if kind == "chain" and not enabled else {flags[kind]: enabled}
    handler = KallidoCallbackHandler(client=api.client, agent_name=ACTOR, **options)
    if enabled:
        api.reply()
    lang_event(handler, kind)
    if not enabled:
        assert not api.requests
        return
    info = {
        "tool": dict(tool="route", input_hash=event(INPUT), output=OUTPUT),
        "llm": dict(model="route", prompt_hash=event([INPUT]), output=OUTPUT),
        "chain": dict(chain="route", outputs={"answer": OUTPUT}),
    }
    body = api.body()
    assert body["hash"] == event(info[kind]) and body["author"] == ACTOR
    meta = check_event(
        body, ACTOR, "langchain", "chain_completion" if kind == "chain" else kind + "_call"
    )
    assert body["name"].startswith(kind + "-route-")
    assert "route" not in str(meta)


@pytest.mark.parametrize("framework", ["llamaindex", "langchain", "autogen", "openai", "fetchai"])
@pytest.mark.parametrize("automatic", [False, True])
def test_batch_lifecycle(api, llama, framework, automatic):
    options = dict(client=api.client, batch_mode=True)
    if framework == "langchain":
        pytest.importorskip("langchain_core")
        from kallido.integrations.langchain import KallidoCallbackHandler

        hook = KallidoCallbackHandler(**options)
        lang_event(hook, "llm")
        assert len(hook._pending) == 1
        lang_event(hook, "llm")
        hook.on_chain_end({}, run_id=uuid4(), parent_run_id=uuid4())

        def finish():
            hook.on_chain_end({}, run_id=uuid4())
    elif framework == "llamaindex":
        hook = llama.KallidoCallbackHandler(**options)
        for kind in ("LLM", "QUERY"):
            llama_event(llama, hook, kind)
        finish = hook.end_trace
    elif framework == "openai":
        hook = openai_agents.KallidoRunHooks(**options)
        asyncio.run(hook.on_tool_end(None, AGENT, TOOL, OUTPUT))
        if not automatic:
            asyncio.run(hook.on_tool_end(None, AGENT, TOOL, OUTPUT))

        def finish():
            asyncio.run(hook.on_agent_end(None, AGENT, OUTPUT))
    elif framework == "autogen":
        hook = autogen.KallidoAutoGenHooks(**options)
        hook.on_received(INPUT)
        hook.on_send(OUTPUT)
        finish = hook.flush
    else:
        hook = UAgentsRecorder(**options)
        assert hook.anchor_incoming(INPUT)["queued"]
        assert hook.anchor_outgoing(OUTPUT)["queued"]
        finish = hook.flush
    assert not api.requests
    assert len(hook._pending) == (1 if framework == "openai" and automatic else 2)
    api.batch(2)
    result = finish() if automatic else hook.flush()
    assert len(api.body()["files"]) == 2
    assert not hook._pending
    if framework == "langchain" and not automatic:
        assert [(item.record_id, item.hash) for item in result] == [
            ("row-0", ROW["hash"]),
            ("row-1", ROW["hash"]),
        ]
    if framework == "fetchai":
        assert len(result.results) == 2
    assert hook.flush() == ([] if framework == "langchain" else None)
    assert len(api.requests) == 1


@pytest.mark.parametrize("direction", ["sent", "received"])
@pytest.mark.parametrize("message", [INPUT, {"content": INPUT}, {"role": "agent"}, 42])
@pytest.mark.parametrize("enabled", [True, False])
def test_autogen_preserves_message_and_hashes_direction(api, direction, message, enabled):
    options = {} if enabled else {"anchor_" + direction: False}
    hooks = autogen.KallidoAutoGenHooks(client=api.client, agent_name=ACTOR, **options)
    if enabled:
        api.reply()
    result = (
        hooks.on_send(message, AGENT, False) if direction == "sent" else hooks.on_received(message)
    )
    assert result is message
    text = INPUT if isinstance(message, dict) and "content" in message else str(message)
    assert autogen._extract_text(message) == text
    if not enabled:
        assert not api.requests
        return
    body = api.body()
    check_event(body, ACTOR, "autogen", "message_" + direction)
    assert body["hash"] == event(dict(direction=direction, content=text))
    prefix = "recv" if direction == "received" else "sent"
    assert body["name"] == f"msg-{prefix}-{ACTOR}-{body['hash'][:8]}.json"
    assert body["author"] == ACTOR


@pytest.mark.parametrize("override", [None, "router"])
@pytest.mark.parametrize("positional", [False, True])
def test_autogen_registers_both_hooks_once(api, override, positional):
    callbacks = {}

    def register(hookable_method, hook):
        assert hookable_method not in callbacks
        callbacks[hookable_method] = hook

    agent = Obj(name=ACTOR, register_hook=register)
    if positional:
        hooks = autogen.register_kallido_hooks(agent, api.client, agent_name=override)
    else:
        hooks = autogen.register_kallido_hooks(agent, client=api.client, agent_name=override)
    assert hooks.agent_name == (override or ACTOR)
    api.reply().reply()
    for method in ["process_last_received_message", "process_message_before_send"]:
        assert callbacks[method](INPUT) == INPUT
    assert api.body(0)["hash"] != api.body(1)["hash"]
    assert api.body()["author"] == hooks.agent_name


@pytest.mark.parametrize("kind", ["tool", "agent"])
@pytest.mark.parametrize("enabled", [False, True])
@pytest.mark.parametrize("output", [OUTPUT, "alternate"])
def test_openai_run_hooks(api, kind, enabled, output):
    flag = "anchor_tools" if kind == "tool" else "anchor_agent"
    hook = openai_agents.KallidoRunHooks(client=api.client, **{flag: enabled})
    asyncio.run(hook.on_agent_start(None, AGENT))
    asyncio.run(hook.on_tool_start(None, AGENT, TOOL))
    asyncio.run(hook.on_handoff(None, AGENT, AGENT))
    assert not api.requests
    if enabled:
        api.reply()
    data = dict(agent=ACTOR, output=output)
    if kind == "tool":
        data.update(tool=TOOL.name)
        asyncio.run(hook.on_tool_end(None, AGENT, TOOL, output))
    else:
        asyncio.run(hook.on_agent_end(None, AGENT, output))
    if not enabled:
        assert not api.requests
        return
    body = api.body()
    assert body["author"] == ACTOR and body["hash"] == event(data)
    assert body["name"].startswith("tool-route" if kind == "tool" else "agent-" + ACTOR)
    check_event(body, ACTOR, "openai-agents", kind + "_end")


@pytest.mark.parametrize("kind", ["tool", "function", "agent", "ignored", None])
@pytest.mark.parametrize("enabled", [False, True])
@pytest.mark.parametrize("output", [None, "", 0, False, OUTPUT])
def test_openai_span_output_and_runtime_identity(api, kind, enabled, output):
    flag = "anchor_agent_spans" if kind == "agent" else "anchor_tool_spans"
    processor = openai_agents.KallidoTracingProcessor(
        client=api.client, agent_name="fallback", **{flag: enabled}
    )
    data = Obj(type=kind, output=output, result="alternate")
    if output is not None:
        data.name = ACTOR
    span = Obj(span_data=data) if kind else Obj()
    processor.on_span_start(span)
    processor.force_flush()
    processor.shutdown()
    assert not api.requests
    if not enabled or kind in ("ignored", None):
        processor.on_span_end(span)
        assert not api.requests
        return
    api.reply()
    processor.on_span_end(span)
    body = api.body()
    role = "agent" if kind == "agent" else "tool"
    actor = getattr(data, "name", "fallback")
    text = "alternate" if output is None and role == "tool" else str(output)
    assert body["hash"] == event({"span_kind": kind, role: actor, "output": text})
    assert body["author"] == actor and body["name"].startswith(f"span-{role}-{actor}")
    check_event(body, actor, "openai-agents", role + "_span_end")


@pytest.mark.parametrize("incoming", [True, False])
@pytest.mark.parametrize("initial", [True, False])
@pytest.mark.parametrize("setter", ["attribute", "method"])
@pytest.mark.parametrize("message", [INPUT, Obj(note=INPUT)])
def test_uagent_switches_and_delivery(api, incoming, initial, setter, message):
    name = "anchor_incoming" if incoming else "anchor_outgoing"
    recorder = UAgentsRecorder(client=api.client, agent_name=ACTOR, **{name: initial})
    address = {"sender": "hub"} if incoming else {"recipient": "hub"}
    extra = {} if incoming else {"confidence_level": 0.9}
    for i, active in enumerate([initial, not initial, initial, not initial]):
        if i and setter == "attribute":
            setattr(recorder, name, "on" if active else 0)
        elif i:
            getattr(recorder, "set_" + name)(active)
        send = getattr(recorder, name)
        assert bool(send) is active
        if active:
            api.reply()
        receipt = send(message, **address, **extra, decision_id="trip")
        if not active:
            assert receipt is None
            continue
        assert receipt == dict(
            record_id="route", hash=ROW["hash"], tx=ROW["chain"]["tx"], record_url=""
        )
        body = api.body()
        kind = "message_received" if incoming else "message_sent"
        meta = check_event(body, ACTOR, "fetchai-uagents", kind)
        assert meta["decision_id"] == "trip"
        assert dict(**address, **extra).items() <= meta.items()
        data = vars(message) if isinstance(message, Obj) else dict(content=message)
        key = "message" if incoming else "response"
        assert body["hash"] == event({**address, key: data})
        assert body["name"].startswith(("incoming-" if incoming else "outgoing-") + ACTOR)
    assert len(api.requests) == 2


@pytest.mark.parametrize("batch", [False, True])
def test_uagent_action_links_input_and_output(api, batch):
    recorder = UAgentsRecorder(client=api.client, batch_mode=batch, agent_name=ACTOR)
    if not batch:
        api.reply().reply()
    pair = recorder.anchor_action("lookup", INPUT, OUTPUT, confidence_level=0.85)
    if batch:
        assert not api.requests and len(recorder._pending) == 2
        api.batch(2)
        recorder.flush()
    for i, (role, data, kind) in enumerate(
        [("intent_record", INPUT, "decision"), ("outcome_record", OUTPUT, "output")]
    ):
        assert pair[role]["queued"] if batch else pair[role]["record_id"] == "route"
        body = api.body()["files"][i] if batch else api.body(i)
        assert body["hash"] == event(data) and "lookup" in body["name"]
        meta = check_event(body, ACTOR, "fetchai-uagents", kind)
        assert meta["decision_id"] == pair["decision_id"]
        assert meta["action_name"] == "lookup"
        if not i:
            assert meta["confidence_level"] == 0.85


@pytest.mark.parametrize("answer", [None, {"answer": 42}])
@pytest.mark.parametrize("custom", [True, False])
def test_uagent_handler_order_and_context_privacy(api, answer, custom):
    recorder = UAgentsRecorder(client=api.client, agent_name=ACTOR)
    args = (INPUT, OUTPUT) if custom else ()
    api.reply()
    if answer is not None:
        api.reply()

    @kallido_handler(recorder, *args)
    async def resolve(ctx, sender, msg):
        assert len(api.requests) == 1
        return answer

    assert resolve.__name__ == "resolve"
    assert asyncio.run(resolve(None, "hub", INPUT)) is answer
    first = check_event(api.body(0), ACTOR, "fetchai-uagents", "message_received")
    assert first["decision_id"]
    if answer is not None:
        last = check_event(api.body(1), ACTOR, "fetchai-uagents", "message_sent")
        assert first["decision_id"] == last["decision_id"]


@pytest.mark.parametrize(
    "agent,override,expected",
    [(AGENT, None, ACTOR), (Obj(), None, "uagent"), (AGENT, "hub", "hub")],
)
@pytest.mark.parametrize("incoming,outgoing,batch", [(False, True, True), (True, False, False)])
def test_wrap_agent_configuration(api, agent, override, expected, incoming, outgoing, batch):
    wrapped = wrap_agent(
        agent,
        client=api.client,
        agent_name=override,
        batch_mode=batch,
        anchor_incoming=incoming,
        anchor_outgoing=outgoing,
    )
    assert isinstance(wrapped, UAgentsRecorder)
    assert wrapped.agent_name == expected and wrapped.batch_mode is batch
    assert bool(wrapped.anchor_incoming) is incoming
    assert bool(wrapped.anchor_outgoing) is outgoing
