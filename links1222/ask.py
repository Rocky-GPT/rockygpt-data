"""Temporary, on this work branch only, never merged: one side of the complex questions test (Dan's ask,
2026-12-22). Asks every message in QUESTIONS with the v4 Brain found on PYTHONPATH, built as production
builds it, reading the campus copy in BRAIN_DATA_DIR. It keeps every step: what the AI asked for, what
each tool gave back, what the AI wrote, and what was printed. The clock is set to NOW for every question.
The Brain's own in-memory ledger refuses every call once the spend could pass CAP_USD.

Prints counts only: no question or answer text ever reaches the job log.
"""

import asyncio
import base64
import contextvars
import dataclasses
import hashlib
import json
import os
import random
import time
from collections import Counter
from datetime import datetime
from pathlib import Path

SIDE = os.environ["SIDE"]
STAGE = json.loads(Path(os.environ["QUESTIONS"]).read_text())
# A stage may bring this side's code, so each stage says exactly which version answered.
for name, text in STAGE.get("code", {}).get(SIDE, {}).items():
    (Path(os.environ["PYTHONPATH"]) / "rockygpt_brain" / Path(name).name).write_text(text)

# Both sides may read the same campus copy. Then only one copy is sent.
if not (Path(os.environ["BRAIN_DATA_DIR"]) / "active.json").exists():
    os.environ["BRAIN_DATA_DIR"] = os.environ["BRAIN_DATA_DIR"].replace("rel-new", "rel-old")

from rockygpt_brain import engine, store, tools  # noqa: E402
from rockygpt_brain.config import Settings  # noqa: E402
from rockygpt_brain.ledger import CAMPUS_TZ, MemoryLedger  # noqa: E402
from rockygpt_brain.llm import OpenAIClient, StreamDone  # noqa: E402

if SIDE not in STAGE.get("sides", [SIDE]):
    raise SystemExit(0)
NOW = datetime.fromisoformat(STAGE["now"]).replace(tzinfo=CAMPUS_TZ)
AT_ONCE = int(os.environ.get("AT_ONCE") or 5)
STEPS: contextvars.ContextVar[list[dict]] = contextvars.ContextVar("steps")
VECTORS: dict[str, dict] = {}
TOOL_OUTPUTS: dict[str, str] = {}
# Trouble between here and OpenAI, not a behavior of the Brain. Asked again, at most twice.
RETRY = {
    "provider_rate_limited",
    "provider_transport",
    "provider_timeout",
    "provider_error",
    "incomplete_stream",
    "provider_invalid_response",
}


FAILED_TURN = "The previous request failed. No answer was delivered."


def with_history(shown: list[tuple[str, str]], text: str) -> list[dict[str, str]]:
    """The messages the student site sends (buildChatRequest in rockygpt-ui): the earlier chat, old
    answers clipped to 4,000 characters, the newest kept whole, and 24,000 characters in total."""
    history = []
    for n, (question, answer) in enumerate(shown):
        limit = 16_000 if n == len(shown) - 1 else 4_000
        marker = "… [rest of this earlier answer not sent]"
        if len(answer) > limit:
            answer = answer[: limit - len(marker)].rstrip() + marker
        history += [{"role": "user", "content": question}, {"role": "assistant", "content": answer}]
    budget, kept = 24_000 - len(text), []
    for message in reversed(history):
        budget -= len(message["content"])
        if budget < 0:
            break
        kept.insert(0, message)
    if kept and kept[0]["role"] != "user":
        kept.pop(0)
    return [*kept, {"role": "user", "content": text}]


class SetClock(datetime):
    @classmethod
    def now(cls, tz=None):
        return NOW.astimezone(tz) if tz else NOW.replace(tzinfo=None)


engine.datetime = store.datetime = SetClock
_execute_many = tools.ToolExecutor.execute_many


async def _execute_and_keep(self, calls):
    """What each tool gave the AI. The same output is stored once."""
    outs = await _execute_many(self, calls)
    keys = [hashlib.sha256(out.encode()).hexdigest()[:16] for out in outs]
    TOOL_OUTPUTS.update(zip(keys, outs, strict=True))
    STEPS.get().append({"tools": [[*c, k] for c, k in zip(calls, keys, strict=True)]})
    return outs


tools.ToolExecutor.execute_many = _execute_and_keep


def fingerprint(kw: dict) -> str:
    sent = {k: kw.get(k) for k in ("instructions", "input_items", "tools", "model", "tool_choice")}
    return hashlib.sha256(json.dumps(sent, sort_keys=True).encode()).hexdigest()


class KeepingClient(OpenAIClient):
    async def stream_chat(self, **kw):
        sent = fingerprint(kw)
        async for event in super().stream_chat(**kw):
            if isinstance(event, StreamDone):
                STEPS.get().append({"sent": sent, "got": dataclasses.asdict(event)})
            yield event

    async def embed(self, text, **kw):
        vector, tokens = await super().embed(text, **kw)
        data = base64.b64encode(vector.astype("<f4").tobytes()).decode()
        VECTORS[text] = {"f4": data, "tokens": tokens}
        return vector, tokens


async def main() -> None:
    settings = Settings.from_env()
    campus = store.CampusStore(settings.data_dir, expected_embed_model=settings.active_embed_model)
    cap = STAGE.get("caps", {}).get(SIDE, os.environ["CAP_USD"])
    ledger = MemoryLedger(int(float(cap) * 1_000_000_000))
    llm = KeepingClient(api_key=settings.openai_api_key, base_url=settings.openai_base_url)
    chat = engine.ChatEngine(settings, campus, ledger, llm, embed_llm=llm)
    print(
        f"{SIDE}: release {campus.release_version} code {STAGE['versions'][SIDE]} ready "
        f"{campus.ready()} vectors {campus.has_vectors} model {settings.active_model} "
        f"clock {NOW.isoformat()}"
    )
    # Both sides ask in the same shuffled order at the same time of day.
    mine = [q for q in STAGE["questions"] if SIDE in q.get("sides", [SIDE])]
    jobs = [(q["id"], n, q.get("turns") or [q["question"]]) for q in mine for n in range(1, q["tries"] + 1)]
    random.Random(1222).shuffle(jobs)
    rows: list[dict] = []
    gate = asyncio.Semaphore(AT_ONCE)

    async def one(qid: str, n: int, turns: list[str]) -> None:
        shown: list[tuple[str, str]] = []
        for number, text in enumerate(turns, 1):
            name = f"{qid}.{number}" if len(turns) > 1 else qid
            row = await ask(name, n, with_history(shown, text))
            failed = row["trace"].get("error") and not row["answer"]
            shown.append((text, FAILED_TURN if failed else row["answer"]))

    async def ask(qid: str, n: int, messages: list[dict[str, str]]) -> dict:
        async with gate:
            for attempt in range(3):
                started = time.monotonic()
                STEPS.set([])
                try:
                    reply = await chat.answer(messages, request_id=f"{qid}-{n}-{attempt}")
                    row = {
                        "answer": reply.answer,
                        "status": reply.status,
                        "citations": reply.citations,
                        "trace": reply.trace,
                    }
                except Exception as exc:  # Kept in the sealed file, counted in the log.
                    error = f"crash {type(exc).__name__}: {exc}"
                    row = {"answer": "", "status": "crash", "trace": {"error": error}}
                if row["trace"].get("error") not in RETRY:
                    break
                await asyncio.sleep(4 * (attempt + 1))
            seconds = round(time.monotonic() - started, 1)
            sent = len(messages)
            row |= {"id": qid, "try": n, "sec": seconds, "steps": STEPS.get(), "messages": sent}
            rows.append(row)
            return row

    await asyncio.gather(*(one(*job) for job in jobs))
    await llm.close()
    balance = await ledger.balance(NOW)
    spent = (balance["settled_nusd"] + balance["uncertain_nusd"]) / 1e9
    out = {"now": STAGE["now"], "side": SIDE, "spent_usd": spent, "rows": rows}
    out |= {"vectors": VECTORS, "tool_outputs": TOOL_OUTPUTS}
    Path(os.environ["OUT"]).write_text(json.dumps(out))
    errors = Counter(str(r["trace"]["error"])[:24] for r in rows if r["trace"].get("error"))
    print(
        f"{SIDE}: answers {len(rows)} of {sum(len(j[2]) for j in jobs)}, spent ${spent:.4f}, errors {dict(errors)}, "
        f"median {sorted(r['sec'] for r in rows)[len(rows) // 2]} s"
    )


asyncio.run(main())
