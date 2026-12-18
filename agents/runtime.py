"""One local Microsoft Agent Framework agent per process.

No model credentials or service URLs enter this process. The chat client speaks
the host's validated TurnAction dialect over its inherited private pipes. The
SDK runs the function loop and provides the conversation history for this seat.
"""

import asyncio
import json
import os
import sys
import unicodedata
from typing import Any
from uuid import uuid4

from agent_framework import (
    Agent,
    AgentSession,
    BaseChatClient,
    ChatResponse,
    Content,
    FunctionInvocationLayer,
    Message,
    __version__,
    tool,
)


def require(condition: Any) -> None:
    if not condition:
        raise ValueError("invalid agent turn")


def encode(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def text(value: Any) -> str:
    return value if isinstance(value, str) else encode(value)


def send(**event: Any) -> None:
    print(encode(event), flush=True)


def receive(kind: str) -> dict:
    line = sys.stdin.buffer.readline(int(sys.argv[1]))
    if not line:
        raise EOFError
    require(line.endswith(b"\n"))
    message = json.loads(line)
    require(isinstance(message, dict) and message.get("type") == kind)
    return message


def check_value(value: Any) -> None:
    require(isinstance(value, (str, dict, list)) and value)
    body = text(value)
    require(body.strip() and "\0" not in body)


def excerpt(body: str) -> str:
    return body if len(body) <= 1250 else body[:625] + "…" + body[-625:]


def lookup(values: list, query: str) -> str:
    needle = unicodedata.normalize("NFKC", query.strip()).casefold()
    found = []
    for value in values:
        if not value:
            continue
        segment = unicodedata.normalize("NFKC", text(value))
        index = segment.casefold().find(needle)
        if index >= 0:
            found.append(segment[max(0, index - 120):index + 360])
    return ("\n".join(found) or "該当箇所なし")[:670]


def task_tools(session: AgentSession, task: dict) -> list:
    """The SDK binds only the tools available for this particular assignment."""
    work = session.state["work"]

    @tool
    def propose(encoded: str) -> str:
        """Store one draft for review by this agent on a subsequent model turn."""
        require("draft" not in work)
        value = json.loads(encoded)
        check_value(value)
        work["draft"] = value
        work["tools"].append("validate")
        return "検証用の案を受け取りました。"

    @tool
    def revise(issue: str) -> str:
        """Return a correction request to the same agent."""
        require(not work.get("revised"))
        work["revised"] = True
        return issue[:280]

    @tool
    def search(query: str) -> str:
        """Find a passage within this assignment's supplied data."""
        work["tools"].append("search")
        return "search / " + lookup(sources, query)

    @tool
    def inspect(query: str) -> str:
        """Inspect the handoff and this agent's prior final answers."""
        work["tools"].append("inspect")
        return "inspect / " + lookup(handoffs + work["history"], query)

    sources = [task.get(k) for k in ("今回の入力", "参照資料", "要件", "業務")]
    handoffs = [task.get(k) for k in ("前工程", "工程案")]
    tools = [propose, revise]
    if any(sources):
        tools.append(search)
    if any(handoffs) or session.state.get("completed"):
        tools.append(inspect)
    return tools


async def local_request(message: dict) -> dict:
    send(**message)
    return receive("action")


class VivantClient(FunctionInvocationLayer, BaseChatClient):
    """Map structured model replies to native framework function calls."""

    def __init__(self, maximum: int, strict: bool, request=local_request):
        super().__init__(function_invocation_configuration={
            "max_iterations": maximum,
            "max_function_calls": maximum - 1,
            # Keep the call budget even when one model turn takes a long time.
            # The owner can close the pipe or WebSocket to cancel this run.
            "max_duration_seconds": None,
            "terminate_on_unknown_calls": True,
            "allow_concurrent_invocation": False,
            "include_detailed_errors": False,
        })
        self.maximum = maximum
        self.strict = strict
        self.ticket = 0
        self.request = request

    async def _inner_get_response(self, *, messages, stream, options, session, **kwargs):
        require(not stream)
        work = session.state["work"]
        # Only use this run's function results. Previous answers come from the
        # SDK's in-memory chat history, never from another role or a global list.
        start = max(i for i, m in enumerate(messages) if m.role == "user")
        history = [text(json.loads(m.text)) for m in messages[:start]
                   if m.role == "assistant" and m.text][-2:]
        work["history"] = history
        results = [c for m in messages[start + 1:] if m.role == "tool" for c in m.contents]
        require(all(c.type == "function_result" and not c.exception for c in results))
        turn = len(results) + 1
        remaining = self.maximum - turn
        require(remaining >= 0)
        reviewing = "draft" in work
        registered = {t.name for t in options.get("tools", [])}
        available = [name for name in ("search", "inspect")
                     if name in registered and remaining >= (1 if reviewing else 2)]
        # The host supplies the original order to its model adapter. Neither
        # raw SDK messages nor identity / process metadata leave this boundary.
        self.ticket += 1
        reply = await self.request(dict(type="turn", ticket=self.ticket, tools=work["tools"], input={
            "turn": turn, "remaining": remaining, "tools": available,
            "observations": [c.result for c in results if c.call_id != work.get("draft_call")],
            "memory": [excerpt(s) for s in history],
            **({"draft": work["draft"]} if reviewing else {}),
        }))
        require(reply["ticket"] == self.ticket)
        result = reply["result"]
        action = result["action"]
        call_id = str(uuid4())
        if action in ("accept", "finish"):
            if action == "accept":
                require(reviewing)
                value = work["draft"]
            else:
                require(reviewing or not self.strict)
                value = result["value"]
                check_value(value)
                work["tools"].append("validate")
            work["submitted"] = True
            return ChatResponse(messages=Message("assistant", [encode(value)]))

        require(remaining > 0 and action in registered)
        if action == "propose":
            require(not reviewing)
            work["draft_call"] = call_id
            arguments = {"encoded": encode(result["value"])}
        elif action == "revise":
            require(not work.get("revised") and isinstance(result["issue"], str))
            arguments = {"issue": result["issue"]}
        else:
            require(action in available)
            query = result["query"]
            require(isinstance(query, str) and len(query) <= 128 and (action == "inspect" or query.strip()))
            arguments = {"query": query}
        call = Content("function_call", name=action, arguments=arguments, call_id=call_id)
        return ChatResponse(messages=Message("assistant", [call]))


def create_specialist(init: dict, request=local_request):
    agent = Agent(
        client=VivantClient(init["maximum"], init["requireDraft"], request),
        id=init["id"],
        name=init.get("name") or init["role"],
        description="Vivantの担当。今回割り当てられた工程と受け取った資料に限って作業する。",
    )
    session = agent.create_session()
    binding = init.get("agent")
    if binding is not None:
        require(binding["name"] == "va-" + agent.id.replace("-", ""))
        require(type(binding["revision"]) is int and binding["revision"] > 0)
    ready = dict(type="ready", agentId=agent.id, version=__version__, pid=os.getpid(),
                 sessionId=session.session_id, **({"agent": binding} if binding else {}))
    return agent, session, ready


async def run_task(agent: Agent, session: AgentSession, task: dict) -> dict:
    session.state["work"] = {"tools": []}
    response = await agent.run(encode(task), session=session, tools=task_tools(session, task))
    work = session.state.pop("work")
    require(work.get("submitted"))
    session.state["completed"] = True
    return dict(type="result", value=json.loads(response.text), tools=work["tools"])


async def main() -> None:
    agent, session, ready = create_specialist(receive("init"))
    send(**ready)
    while True:
        task = receive("task")["task"]
        send(**await run_task(agent, session, task))


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except EOFError:
        pass
    except Exception:
        # Never expose a tool argument, document or SDK stack trace over IPC.
        send(type="failed")
        sys.exit(1)
