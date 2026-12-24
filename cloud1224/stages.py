"""Temporary, on this work branch only, never merged. One stage of the test of RockyGPT v4 on this machine.

usage: python stages.py <folder of the opened stage> <work folder>

`stage.json` in the opened stage says what to do. The work folder holds the bot's code, a copy of the campus facts and
the test kit; all of it came locked, because this repository is public.
  start   programs that run beside the test, for example the bot itself on 127.0.0.1, and the address that says "ready"
  run     the test programs, one after the other
  send    files that go back, locked to the key of the work thread
Prints only which step ended how and after how many seconds: no question, no answer, no page."""

import json
import os
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

here, work = Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve()
stage = json.loads((here / "stage.json").read_text())
if (here / "over").is_dir():  # Newer files than those of the first box, for example a repaired reader.
    shutil.copytree(here / "over", work, dirs_exist_ok=True)
out = here / "out"
out.mkdir()


def surroundings(step: dict) -> dict[str, str]:
    paths = ":".join(str(work / "repo" / p) for p in ("services/brain/src", "pipeline/data/src", "infra"))
    return {**os.environ, "PYTHONPATH": f"{paths}:{work / 'kit'}", **stage.get("env", {}), **step.get("env", {})}


def ready(address: str) -> bool:
    for _ in range(90):
        try:
            with urllib.request.urlopen(address, timeout=5) as answer:
                return answer.status == 200
        except OSError:
            time.sleep(1)
    return False


beside = []
fine = True
try:
    for n, step in enumerate(stage.get("start", []), 1):
        log = (out / f"beside-{n}.txt").open("w")
        beside.append(subprocess.Popen(step["cmd"], cwd=work, env=surroundings(step), stdout=log, stderr=log))
        fine = fine and ready(step["ready"])
        print(f"program {n} beside the test: {'ready' if fine else 'NOT ready'}", flush=True)
    for n, step in enumerate(stage.get("run", []) if fine else [], 1):
        began = time.monotonic()
        with (out / f"step-{n}.txt").open("w") as log:
            try:
                code = subprocess.run(
                    step["cmd"], cwd=work, env=surroundings(step), stdout=log, stderr=log, check=False,
                    timeout=60 * step.get("minutes", 20),
                ).returncode
            except subprocess.TimeoutExpired:
                code = -1
        print(f"step {n}: exit {code} after {time.monotonic() - began:.0f} s", flush=True)
        if code and not step.get("go_on"):
            break
finally:
    for program in beside:
        program.terminate()
    for program in beside:
        try:
            program.wait(20)
        except subprocess.TimeoutExpired:
            program.kill()
for name in stage.get("send", []):
    came = work / name
    if came.is_dir():
        shutil.copytree(came, out / name)
    elif came.exists():
        (out / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(came, out / name)
