"""A Foundry invocations_ws worker. One isolated SDK session per assignment.

The protocol contains no credentials. The server authenticates each invocation
upstream; only the per-request VIVANT gateway can execute its tool callbacks.
"""
import asyncio
import os
import re
from uuid import UUID

from azure.ai.agentserver.invocations import InvocationAgentServerHost
from starlette.websockets import WebSocket, WebSocketDisconnect
from runtime import create_specialist, run_task
from liaison import (Agent, AgentSession, LedgerHistory, LiaisonClient, Message,
                     active, check, consult, recall, __version__)

# Do not enable the SDK's console trace exporter: an Agent Framework span
# may otherwise contain messages, tool output or the system instructions.
app = InvocationAgentServerHost(configure_observability=None, access_log=None, log_level="WARNING")
local = os.getenv("VIVANT_HOSTED_LOCAL") == "1"
specialist_role = os.getenv("VIVANT_SPECIALIST_ROLE")
worker = {key: os.getenv("VIVANT_WORKER_" + key.upper()) for key in ("scope", "kind", "role")}
if all(value is None for value in worker.values()):
    worker = None
else:
    check(not specialist_role and all(worker.values()))
if local:
    check(not any(key.startswith("FOUNDRY_") for key in os.environ))
else:
    employee = str(UUID(os.environ["VIVANT_EMPLOYEE_ID"]))
    revision = int(os.environ["VIVANT_DEFINITION_REVISION"])
    check(revision > 0)


async def run_specialist(ws, init, sid):
    check(init["maximum"] == 4 and type(init["requireDraft"]) is bool)
    posting = init.get("worker")
    check(local or posting == worker)
    if posting is not None:
        check(set(posting) == {"scope", "kind", "role"})
        check(posting["role"] == init["role"] and init["role"].strip())
        scope = posting["scope"]
        if posting["kind"] == "trial":
            check(scope == "trial" and init["agent"]["revision"] == 1)
            check(re.fullmatch(r"trial-[1-9][0-9]{0,3}", init["role"]))
        else:
            check(posting["kind"] == "worker" and scope.strip() and scope not in ("platform", "trial"))
    else:
        check(init["role"] in ("業務デザイナー", "組織デザイナー", "接続設計担当", "分析担当",
                               "ファクトチェッカー", "独立レビュー担当",
                               "CEO", "CAIO", "CTO", "CFO", "CRO"))
        check(local or init["role"] == specialist_role)

    async def request(message):
        await ws.send_json(message)
        response = await ws.receive_json()
        check(response["type"] == "action")
        return response

    agent, memory, ready = create_specialist(init, request)
    await ws.send_json({**ready, "sessionId": sid})
    # A nonterminal frame remains replayable across socket rotations.
    # Reuse this employee's SDK history only within this assignment.
    while True:
        payload = await ws.receive_json()
        check(payload["type"] == "task" and isinstance(payload["task"], dict))
        more = payload.get("more", False)
        check(type(more) is bool)
        result = await run_task(agent, memory, payload["task"])
        if more:
            result["type"] = "step_result"
        await ws.send_json(result)
        if not more:
            return


async def execute(ws, init, sid):
    specialist = init.get("type") == "init"
    employee_id = init["id" if specialist else "employee"]
    binding = init["agent"]
    if specialist:
        return await run_specialist(ws, init, sid)
    await ws.send_json({"type": "ready", "employee": employee_id, "agent": binding,
                        "session": sid, "version": __version__})
    job = await ws.receive_json()
    mode = job["mode"]
    check(mode in ("connect", "text", "voice", "handoff"))
    agent = Agent(client=LiaisonClient(), id=employee_id, name="AIハヤト",
                  instructions=job["instructions"], context_providers=[LedgerHistory()])

    async def step(name, value):
        await ws.send_json({"type": "step", "step": name, "value": value})
        reply = await ws.receive_json()
        check(reply["type"] == "reply")
        return reply.get("value")

    token = active.set({"callback": step, "mode": mode, "session": sid,
                        "history": job["history"]})
    try:
        tools = [recall] if mode == "connect" else [] if mode == "handoff" else [consult]
        response = await agent.run([Message("user", [job["question"]])],
                                   session=AgentSession(session_id=sid), tools=tools)
        check(response.text)
        await ws.send_json({"type": "result", "session": sid, "value": response.text})
    finally:
        active.reset(token)


# The SDK task and its current unanswered request survive a WebSocket rotation.
# The maps and frames are private to this worker and never persisted to disk.
# There is no way to start a fresh task from a partially completed transcript.
sessions = {}


class Turn:
    def __init__(self, init, sid):
        self.sid = sid
        self.init = init
        self.generation = self.seq = 0
        self.packet = self.expiry = None
        self.ready = asyncio.Event()
        self.replies = asyncio.Queue(maxsize=1)
        self.worker = asyncio.create_task(self.run())

    async def run(self):
        try:
            await execute(self, self.init, self.sid)
        except Exception:
            # Wake the socket and signal failure without transmitting an
            # exception, request, tool argument or SDK log to the caller.
            self.packet = None
            self.ready.set()

    async def send_json(self, frame):
        check(self.packet is None)
        self.seq += 1
        self.packet = {**frame, "seq": self.seq}
        self.ready.set()

    async def receive_json(self):
        return await self.replies.get()

    def attach(self, generation, seen):
        check(generation > self.generation and self.seq - 1 <= seen <= self.seq)
        self.generation = generation
        if self.expiry:
            self.expiry.cancel()
            self.expiry = None

    def dispose(self):
        if self.expiry:
            self.expiry.cancel()
        if sessions.get(self.sid) is self:
            del sessions[self.sid]
        self.worker.cancel()
        self.ready.set()

    def detach(self):
        # Only an orphaned, disconnected task is collected. No timer exists
        # while a socket is attached, even during a long model call.
        self.expiry = asyncio.get_running_loop().call_later(120, self.dispose)

    async def serve(self, ws, generation):
        while True:
            await self.ready.wait()
            check(self.generation == generation and self.packet is not None)
            await ws.send_json(self.packet)
            # A completed result is retained until the API releases it.
            # A reconnect can retrieve it if it got lost before delivery.
            reply = await ws.receive_json()
            check(self.generation == generation)
            if reply == {"type": "release", "resume": self.init["resume"]}:
                return
            check(self.packet["type"] != "result")
            check(type(reply.get("seq")) is int and reply["seq"] == self.seq)
            self.ready.clear()
            self.packet = None
            self.replies.put_nowait(reply)


@app.ws_handler
async def engage(ws: WebSocket):
    owner = None
    dropped = False
    try:
        init = await ws.receive_json()
        specialist = init.get("type") == "init"
        check(local or specialist == bool(specialist_role or worker))
        employee_id = str(UUID(init["id" if specialist else "employee"]))
        binding = init["agent"]
        check(binding["name"] == "va-" + employee_id.replace("-", ""))
        check(local or (employee == employee_id and revision == binding["revision"]))
        sid = str(UUID(init["session"]))
        check((os.getenv("FOUNDRY_AGENT_SESSION_ID") or
               ws.query_params.get("agent_session_id")) == sid)
        if not local:
            check(os.getenv("FOUNDRY_AGENT_VERSION", init["version"]) == init["version"])
            check(os.getenv("FOUNDRY_AGENT_NAME", binding["name"]) == binding["name"])
        check(str(UUID(init["resume"])) == init["resume"])
        generation, seen = init.pop("generation"), init.pop("seen")
        check(type(generation) is int and generation > 0 and type(seen) is int and seen >= 0)
        turn = sessions.get(sid)
        if turn is None:
            check(seen == 0)
            turn = sessions[sid] = Turn(init, sid)
        check(turn.init == init)
        turn.attach(generation, seen)
        owner = turn
        await turn.serve(ws, generation)
    except (WebSocketDisconnect, OSError):
        # A proxy may normalize the WebSocket close code to 1000.
        dropped = True
    except Exception:
        try:
            await ws.close(code=1011)
        except Exception:
            pass
    finally:
        if owner and owner.generation == generation:
            if dropped:
                owner.detach()
            else:
                owner.dispose()


if __name__ == "__main__":
    app.run(port=8088)
