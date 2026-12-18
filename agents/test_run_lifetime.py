"""Offline checks. Run with the hosted SDK installed: python -B -m unittest discover -s agents."""
import asyncio
import os
import unittest
from unittest.mock import patch
from uuid import uuid4

import liaison
import runtime

with patch.dict(os.environ, VIVANT_HOSTED_LOCAL="1"):
    import hosted


class Socket:
    """Stand in for the Vivant API, with no network or external model."""

    def __init__(self, specialist=False, previous=None, seen=None):
        self.frames = asyncio.Queue()
        self.sent = []
        self.waiting = asyncio.Event()
        if previous:
            self.init = {**previous.init, "generation": previous.init["generation"] + 1,
                         "seen": previous.sent[-1]["seq"] if seen is None else seen}
        else:
            sid, employee = str(uuid4()), uuid4()
            self.init = {"session": sid, "agent": {"name": "va-" + employee.hex, "revision": 1},
                         "generation": 1, "seen": 0, "resume": str(uuid4())}
            if specialist:
                self.init.update(type="init", id=str(employee), role="分析担当", maximum=4, requireDraft=True)
                job = {"type": "task", "task": {"要件": "テスト"}}
            else:
                self.init.update(employee=str(employee))
                job = {"mode": "text", "question": "テスト", "history": [], "instructions": "テスト"}
            self.frames.put_nowait({**job, "seq": 1})
        self.query_params = {"agent_session_id": self.init["session"]}
        self.first = True

    async def send_json(self, message):
        self.sent.append(message)

    async def receive_json(self):
        if self.first:
            self.first = False
            return self.init.copy()
        if self.frames.empty():
            self.waiting.set()
        frame = await self.frames.get()
        if type(frame) is int:
            raise hosted.WebSocketDisconnect(code=frame)
        return frame

    async def close(self, code):
        self.sent.append({"type": "close", "code": code})


class LifetimeTests(unittest.IsolatedAsyncioTestCase):
    async def test_quality_posts_run_in_separate_bound_sessions(self):
        async def run(role, name):
            ws = Socket(specialist=True)
            ws.init.update(role=role, name=name, requireDraft=False)
            ws.frames.put_nowait({"seq": 2, "type": "action", "ticket": 1,
                                  "result": {"action": "finish", "value": role}})
            ws.frames.put_nowait({"type": "release", "resume": ws.init["resume"]})
            await asyncio.wait_for(hosted.engage(ws), 5)
            self.assertEqual([p["type"] for p in ws.sent], ["ready", "turn", "result"])
            ready, turn, result = ws.sent
            self.assertEqual(ready["agentId"], ws.init["id"])
            self.assertEqual(ready["agent"], ws.init["agent"])
            self.assertEqual(ready["sessionId"], ws.init["session"])
            self.assertEqual(turn["input"]["memory"], [])
            self.assertEqual(result["value"], role)
            self.assertNotIn(ws.init["session"], hosted.sessions)
            return ready

        first, second = await asyncio.gather(
            run("ファクトチェッカー", "AIシオリ"), run("独立レビュー担当", "AIリツ"))
        self.assertNotEqual(first["agentId"], second["agentId"])
        self.assertNotEqual(first["sessionId"], second["sessionId"])

    def test_call_limits_are_independent_of_elapsed_time(self):
        for client, turns, calls in ((runtime.VivantClient(4, True), 4, 3),
                                     (liaison.LiaisonClient(), 3, 1)):
            policy = client.function_invocation_configuration
            self.assertIsNone(policy["max_duration_seconds"])
            self.assertEqual(policy["max_iterations"], turns)
            self.assertEqual(policy["max_function_calls"], calls)

    async def test_slow_turn_survives_rotation_and_final_result_loss(self):
        # Move the SDK's clock through multiple half-hour WebSocket rotations.
        loop = asyncio.get_running_loop()
        loop.set_debug(False)
        now = loop.time()
        for specialist in (True, False):
            with patch.object(loop, "time", lambda: now), patch("agent_framework._tools.perf_counter", lambda: now):
                ws = Socket(specialist)
                sid = ws.init["session"]
                work = asyncio.create_task(hosted.engage(ws))
                await asyncio.wait_for(ws.waiting.wait(), 5)
                task = hosted.sessions[sid].worker
                self.assertEqual(len(ws.sent), 2)
                if specialist:
                    actions = [{"action": "search", "query": "テスト"},
                               {"action": "propose", "value": "完了"}, {"action": "accept"}]
                    replies = [{"type": "action", "ticket": i, "result": action}
                               for i, action in enumerate(actions, 1)]
                else:
                    replies = [{"type": "reply", "value": v}
                               for v in (["分析担当"], ["検討済み"], "完了")]
                for i, reply in enumerate(replies, 2):
                    now += 1801
                    self.assertFalse(work.done())
                    ws.frames.put_nowait(1001)
                    await asyncio.wait_for(work, 5)
                    self.assertIs(hosted.sessions[sid].worker, task)
                    ws = Socket(previous=ws)
                    ws.frames.put_nowait({**reply, "seq": i})
                    work = asyncio.create_task(hosted.engage(ws))
                    await asyncio.wait_for(ws.waiting.wait(), 5)
                    self.assertEqual([p["seq"] for p in ws.sent], [i, i + 1])
                self.assertEqual(ws.sent[-1]["type"], "result")
                self.assertEqual(ws.sent[-1]["value"], "完了")
                if specialist:
                    self.assertEqual(ws.sent[-1]["tools"], ["search", "validate"])
                ws.frames.put_nowait(1006)
                await asyncio.wait_for(work, 5)
                # Result was generated but never reached the API.
                final = Socket(previous=ws, seen=4)
                final.frames.put_nowait({"type": "release", "resume": ws.init["resume"]})
                await hosted.engage(final)
                self.assertEqual(final.sent, [ws.sent[-1]])
                self.assertNotIn(sid, hosted.sessions)

    async def test_foreign_or_expired_resume_never_restarts_the_worker(self):
        ws = Socket()
        ws.frames.put_nowait(1001)
        await hosted.engage(ws)
        sid = ws.init["session"]
        turn = hosted.sessions[sid]
        for change in ({"resume": str(uuid4())}, {"generation": 1}, {"seen": 4}):
            bad = Socket(previous=ws)
            bad.init.update(change)
            await hosted.engage(bad)
            self.assertEqual(bad.sent, [{"type": "close", "code": 1011}])
            self.assertIs(hosted.sessions[sid], turn)
        turn.dispose()
        retry = Socket(previous=ws)
        await hosted.engage(retry)
        self.assertEqual(retry.sent, [{"type": "close", "code": 1011}])
        self.assertNotIn(sid, hosted.sessions)

    async def test_release_or_cancellation_ends_wait_without_result(self):
        for specialist in (False, True):
            for cancel in (False, True):
                ws = Socket(specialist)
                work = asyncio.create_task(hosted.engage(ws))
                await asyncio.wait_for(ws.waiting.wait(), 5)
                if cancel:
                    work.cancel()
                    with self.assertRaises(asyncio.CancelledError):
                        await asyncio.wait_for(work, 5)
                else:
                    ws.frames.put_nowait({"type": "release", "resume": ws.init["resume"]})
                    await asyncio.wait_for(work, 5)
                self.assertEqual(len(ws.sent), 2)
                self.assertNotIn("result", [f["type"] for f in ws.sent])
                self.assertNotIn(ws.init["session"], hosted.sessions)
