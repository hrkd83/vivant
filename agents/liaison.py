"""Resident Hayato. One SDK agent, distinct scoped sessions, no model secrets.

The server binds a request to an authorized model, directory and ledger view.
Every callback is local to that request. Media streams bypass these pipes.
"""
import asyncio
import json
import os
import sys
from collections import OrderedDict
from contextvars import ContextVar
from uuid import uuid4

from agent_framework import (
    Agent, AgentSession, BaseChatClient, ChatResponse, Content, FunctionInvocationLayer,
    InMemoryHistoryProvider, Message, __version__, tool,
)


def send(**data):
    print(json.dumps(data, ensure_ascii=True, separators=(",", ":")), flush=True)


def check(value):
    if not value:
        raise ValueError("invalid liaison message")


pending = {}
tasks = {}
sessions = OrderedDict()
active = ContextVar("active")


async def request(step, value=None):
    callback = active.get().get("callback")
    if callback:
        return await callback(step, value)
    key = active.get()["id"]
    check(key not in pending)
    future = pending[key] = asyncio.get_running_loop().create_future()
    try:
        send(type="step", id=key, step=step, value=value)
        return await future
    finally:
        pending.pop(key, None)


@tool
async def consult() -> str:
    """Convene the authorized specialists selected for this question only."""
    return json.dumps(await request("consult"), ensure_ascii=False)


@tool
async def recall() -> str:
    """Load the authorized conversation and current organization for a live call."""
    return json.dumps(await request("recall"), ensure_ascii=False)


def invoke(name):
    call = Content("function_call", name=name, arguments={}, call_id=str(uuid4()))
    return ChatResponse(messages=Message("assistant", [call]))


class LedgerHistory(InMemoryHistoryProvider):
    """Read the exact committed window for this request, including voice captions."""

    def __init__(self):
        super().__init__(load_messages=True, store_inputs=False, store_outputs=False)

    async def get_messages(self, session_id, **kwargs):
        check(active.get()["session"] == session_id)
        return [Message(m["role"], [m["text"]], additional_properties={"source": m["source"]})
                for m in active.get()["history"]]


class LiaisonClient(FunctionInvocationLayer, BaseChatClient):
    """Connect the SDK to VIVANT's existing scoped model and tool gateway."""

    def __init__(self):
        super().__init__(function_invocation_configuration={
            "max_iterations": 3, "max_function_calls": 1,
            "max_duration_seconds": None,
            "allow_concurrent_invocation": False, "terminate_on_unknown_calls": True,
            "include_detailed_errors": False,
        })

    async def _inner_get_response(self, *, messages, stream, options, session, **kwargs):
        run = active.get()
        mode = run["mode"]
        check(not stream and session.session_id == run["session"])
        if messages[-1].role == "tool":
            result, = messages[-1].contents
            check(result.type == "function_result" and not result.exception)
            if mode == "connect":
                answer = result.result
            else:
                answer = await request("answer", json.loads(result.result))
        elif mode == "connect":
            return invoke("recall")
        elif mode == "handoff":
            answer = await request("handoff", messages[-1].text)
        else:
            check(messages[-1].role == "user")
            turns = [{"role": m.role, "source": m.additional_properties["source"], "text": m.text}
                     for m in messages[:-1] if m.role in ("assistant", "user")]
            roles = await request("decide", {"question": messages[-1].text, "history": turns})
            if roles:
                return invoke("consult")
            answer = await request("answer")
        check(isinstance(answer, str) and answer)
        return ChatResponse(messages=Message("assistant", [answer]))


def trim():
    # Bound idle sessions. The ledger restores the authorized history on demand.
    busy = {key for key, _ in tasks.values()}
    for key in list(sessions):
        if len(sessions) <= 64:
            break
        if key not in busy:
            sessions.pop(key)


async def run(agent, job, session):
    key, mode = job["id"], job["mode"]
    try:
        active.set({"id": key, "mode": mode, "session": session.session_id, "history": job["history"]})
        # Only committed, scoped history is eligible. Never append a failed turn,
        # partial caption, or a private tool result to a subsequent prompt.
        messages = [Message("user", [job["question"]])]
        tools = [recall] if mode == "connect" else [] if mode == "handoff" else [consult]
        result = await agent.run(messages, session=session, tools=tools)
        check(result.text)
        send(type="result", id=key, session=session.session_id, value=result.text)
    except asyncio.CancelledError:
        pass
    except Exception:
        send(type="failed", id=key)
    finally:
        # The SDK can retain uncommitted tool settlements for recovery. Only the
        # host commits replies. Never replay a settlement in a subsequent turn.
        session.state.clear()
        tasks.pop(key, None)
        trim()


async def main():
    frame_bytes = int(sys.argv[1])
    init = json.loads(sys.stdin.buffer.readline(frame_bytes))
    check(init["type"] == "init")
    # The SQL ledger, including the forget epoch, owns conversation history.
    # Keep per-invocation SDK messages private even for concurrent channels.
    agent = Agent(client=LiaisonClient(), id=init["employee"], name="AIハヤト",
                  instructions=init["instructions"],
                  context_providers=[LedgerHistory()])
    binding = init.get("agent")
    if binding is not None:
        check(binding["name"] == "va-" + agent.id.replace("-", ""))
        check(type(binding["revision"]) is int and binding["revision"] > 0)
    send(type="ready", employee=agent.id, pid=os.getpid(), version=__version__,
         **({"agent": binding} if binding else {}))
    while True:
        line = await asyncio.to_thread(sys.stdin.buffer.readline, frame_bytes)
        if not line:
            break
        check(line.endswith(b"\n"))
        job = json.loads(line)
        kind, key = job["type"], job["id"]
        if kind == "run":
            check(key not in tasks)
            scope = job["scope"]
            session = sessions.pop(scope, None) or agent.create_session()
            if job["keep"]:
                sessions[scope] = session
            if any(other == scope for other, _ in tasks.values()):
                # Overlapping caption processing and live requests need private
                # scratch state, with the same conversation ID and SQL history.
                session = AgentSession(session_id=session.session_id)
            tasks[key] = (scope, asyncio.create_task(run(agent, job, session)))
            trim()
            send(type="started", id=key, session=session.session_id, count=len(sessions))
        elif kind == "reply":
            future = pending.get(key)
            if future and not future.done():
                future.set_result(job.get("value"))
        elif kind == "cancel":
            if key in tasks:
                tasks[key][1].cancel()
        elif kind == "forget":
            sessions.pop(key, None)
            for scope, task in list(tasks.values()):
                if scope == key:
                    task.cancel()
            send(type="forgotten", id=key, count=len(sessions))
        else:
            raise ValueError("invalid request")
    for _, task in list(tasks.values()):
        task.cancel()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception:
        sys.exit(1)
