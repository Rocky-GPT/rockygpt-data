"""Temporary, on this work branch only, never merged: the paid half of the checker fix test (Dan's yes,
2026-12-22). Asks every message in QUESTIONS with the v4 Brain found on PYTHONPATH, built as production
builds it, reading the campus copy in BRAIN_DATA_DIR, and keeps every AI step. The two versions of the
checker then print the same AI replies later, for free. The clock is set to NOW for every question. The
Brain's own in-memory ledger refuses every call once the spend could pass CAP_USD.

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

from rockygpt_brain import engine, store
from rockygpt_brain.config import Settings
from rockygpt_brain.ledger import CAMPUS_TZ, MemoryLedger
from rockygpt_brain.llm import OpenAIClient, StreamDone

STAGE = json.loads(Path(os.environ["QUESTIONS"]).read_text())
NOW = datetime.fromisoformat(STAGE["now"]).replace(tzinfo=CAMPUS_TZ)
AT_ONCE = int(os.environ.get("AT_ONCE") or 6)
STEPS: contextvars.ContextVar[list[dict]] = contextvars.ContextVar("steps")
VECTORS: dict[str, dict] = {}
# Trouble between here and OpenAI, not a behavior of the Brain. Asked again, at most twice.
RETRY = {
    "provider_rate_limited",
    "provider_transport",
    "provider_timeout",
    "provider_error",
    "incomplete_stream",
    "provider_invalid_response",
}


class SetClock(datetime):
    @classmethod
    def now(cls, tz=None):
        return NOW.astimezone(tz) if tz else NOW.replace(tzinfo=None)


engine.datetime = store.datetime = SetClock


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
    ledger = MemoryLedger(int(float(os.environ["CAP_USD"]) * 1_000_000_000))
    llm = KeepingClient(api_key=settings.openai_api_key, base_url=settings.openai_base_url)
    chat = engine.ChatEngine(settings, campus, ledger, llm, embed_llm=llm)
    print(
        f"run: release {campus.release_version} code {STAGE['version']} ready {campus.ready()} "
        f"vectors {campus.has_vectors} model {settings.active_model} clock {NOW.isoformat()}"
    )
    jobs = [(q["id"], n, q["question"]) for q in STAGE["questions"] for n in range(1, q["tries"] + 1)]
    random.Random(1222).shuffle(jobs)
    rows: list[dict] = []
    gate = asyncio.Semaphore(AT_ONCE)

    async def one(qid: str, n: int, text: str) -> None:
        async with gate:
            for attempt in range(3):
                started = time.monotonic()
                STEPS.set([])
                try:
                    reply = await chat.answer(
                        [{"role": "user", "content": text}], request_id=f"{qid}-{n}-{attempt}"
                    )
                    row = {"answer": reply.answer, "status": reply.status, "trace": reply.trace}
                except Exception as exc:  # Kept in the sealed file, counted in the log.
                    error = f"crash {type(exc).__name__}: {exc}"
                    row = {"answer": "", "status": "crash", "trace": {"error": error}}
                if row["trace"].get("error") not in RETRY:
                    break
                await asyncio.sleep(4 * (attempt + 1))
            seconds = round(time.monotonic() - started, 1)
            rows.append({"id": qid, "try": n, "sec": seconds, "steps": STEPS.get()} | row)

    await asyncio.gather(*(one(*job) for job in jobs))
    await llm.close()
    balance = await ledger.balance(NOW)
    spent = (balance["settled_nusd"] + balance["uncertain_nusd"]) / 1e9
    out = {"now": STAGE["now"], "spent_usd": spent, "rows": rows, "vectors": VECTORS}
    Path(os.environ["OUT"]).write_text(json.dumps(out))
    errors = Counter(str(r["trace"]["error"])[:24] for r in rows if r["trace"].get("error"))
    print(
        f"run: answers {len(rows)} of {len(jobs)}, spent ${spent:.4f}, errors {dict(errors)}, "
        f"median {sorted(r['sec'] for r in rows)[len(rows) // 2]} s"
    )


asyncio.run(main())
