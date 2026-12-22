"""Temporary, on this work branch only, never merged: one side of the before and after test for the
professor links (Dan's yes, 2026-12-22). Asks every message in QUESTIONS with the v4 Brain found on
PYTHONPATH, built as production builds it, reading the campus copy in BRAIN_DATA_DIR. The Brain's
own in-memory ledger refuses every call once the spend could pass CAP_USD.

Prints counts only: no question or answer text ever reaches the job log.
"""

import asyncio
import contextvars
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

from rockygpt_brain import engine as brain  # noqa: E402
from rockygpt_brain.config import Settings  # noqa: E402
from rockygpt_brain.engine import ChatEngine  # noqa: E402
from rockygpt_brain.ledger import CAMPUS_TZ, MemoryLedger  # noqa: E402
from rockygpt_brain.llm import OpenAIClient  # noqa: E402
from rockygpt_brain.store import CampusStore  # noqa: E402

RAW: contextvars.ContextVar[list[str]] = contextvars.ContextVar("raw")
_publish = brain.publish


def _publish_and_keep(raw, *rest):
    """What the model returned, before the Brain prints it. Kept to explain a refusal."""
    RAW.get().append(raw)
    return _publish(raw, *rest)


brain.publish = _publish_and_keep
AT_ONCE = int(os.environ.get("AT_ONCE") or 3)
SEED = int(os.environ.get("SEED") or 1222)
# Trouble between here and OpenAI, not a behavior of the Brain. Asked again, at most twice.
RETRY = {
    "provider_rate_limited",
    "provider_transport",
    "provider_timeout",
    "provider_error",
    "incomplete_stream",
    "provider_invalid_response",
}


async def main() -> None:
    settings = Settings.from_env()
    store = CampusStore(settings.data_dir, expected_embed_model=settings.active_embed_model)
    ledger = MemoryLedger(int(float(os.environ["CAP_USD"]) * 1_000_000_000))
    llm = OpenAIClient(api_key=settings.openai_api_key, base_url=settings.openai_base_url)
    engine = ChatEngine(settings, store, ledger, llm, embed_llm=llm)
    print(
        f"{SIDE}: release {store.release_version} code {STAGE.get('versions', {}).get(SIDE)} ready {store.ready()} vectors "
        f"{store.has_vectors} model {settings.active_model} embed {settings.active_embed_model}"
    )

    # Both sides ask in the same shuffled order at the same time of day.
    jobs = [
        (q["id"], n, q["question"])
        for q in STAGE["questions"]
        for n in range(1, int(q.get("tries") or 1) + 1)
    ]
    random.Random(SEED).shuffle(jobs)
    rows: list[dict] = []
    gate = asyncio.Semaphore(AT_ONCE)

    async def one(qid: str, n: int, text: str) -> None:
        async with gate:
            for attempt in range(3):
                started = time.monotonic()
                RAW.set([])
                try:
                    reply = await engine.answer(
                        [{"role": "user", "content": text}],
                        request_id=f"{SIDE}-{qid}-{n}-{attempt}",
                    )
                    row = {
                        "answer": reply.answer,
                        "status": reply.status,
                        "citations": reply.citations,
                        "trace": reply.trace,
                    }
                except Exception as exc:  # Kept in the sealed file, counted in the log.
                    error = f"crash {type(exc).__name__}: {exc}"
                    row = {"answer": "", "status": "crash", "citations": []}
                    row["trace"] = {"error": error}
                if row["trace"].get("error") not in RETRY:
                    break
                await asyncio.sleep(4 * (attempt + 1))
            seconds = round(time.monotonic() - started, 1)
            rows.append(
                {"id": qid, "try": n, "sec": seconds, "attempts": attempt + 1, "raw": RAW.get()}
                | row
            )

    await asyncio.gather(*(one(*job) for job in jobs))
    await llm.close()
    balance = await ledger.balance(datetime.now(CAMPUS_TZ))
    spent = (balance["settled_nusd"] + balance["uncertain_nusd"]) / 1e9
    Path(os.environ["OUT"]).write_text(
        json.dumps(
            {"side": SIDE, "release": store.release_version, "spent_usd": spent, "rows": rows}
        )
    )
    errors = Counter(str(r["trace"]["error"])[:24] for r in rows if r["trace"].get("error"))
    print(
        f"{SIDE}: answers {len(rows)} of {len(jobs)}, spent ${spent:.4f}, errors {dict(errors)}, "
        f"asked again {sum(r['attempts'] > 1 for r in rows)}, "
        f"median {sorted(r['sec'] for r in rows)[len(rows) // 2]} s"
    )


asyncio.run(main())
