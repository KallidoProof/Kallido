"""Load optional framework integrations when their dependencies are installed."""

from importlib import import_module

_exports = {
    "langchain": ["KallidoCallbackHandler"],
    "crewai": ["KallidoAnchorTool", "KallidoCrewCallback", "KallidoTool", "KallidoCrewTool"],
    "autogen": ["KallidoAutoGenHooks", "register_kallido_hooks", "KallidoConversableAgent"],
    "openai_agents": ["KallidoRunHooks", "KallidoTracingProcessor"],
    "deerflow": ["KallidoDeerFlowSkill"],
    "llamaindex": ["KallidoCallbackHandler"],
}
__all__ = []
for _module, _names in _exports.items():
    try:
        _integration = import_module("." + _module, __name__)
    except ImportError:
        continue
    for _name in _names:
        if hasattr(_integration, _name):
            _alias = "KallidoLlamaIndexHandler" if _module == "llamaindex" else _name
            globals()[_alias] = getattr(_integration, _name)
            __all__.append(_alias)
