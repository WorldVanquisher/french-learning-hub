#!/usr/bin/env python3
"""Stand-in for the local transcription service (R6-EXT-012): the real
``flh_speaking.service`` HTTP server and audio decoding, with a stub in place
of the Whisper model, so nothing is downloaded and no weights are needed.

  python3 -B scripts/standin_service.py [--deployment ID] [--delay SECONDS] [--text TEXT]

It binds 127.0.0.1 on a free port, loads the stub, and prints one JSON line
``{"event": "ready", "url": "http://127.0.0.1:PORT/v1", "deployment_id": ...}``
on stdout once /readyz is 200. Stop it with SIGTERM or Ctrl-C.

Everything up to the model is the production code path: multipart parsing,
field checks (``model`` must equal the deployment id), limits, the decoder
(NumPy and PyAV are required), the queue, the deadline and the JSON answer
with its ``flh`` block. Only ``transcribe`` returns a fixed text after an
optional delay, so a client's timeout can be exercised.

Used by the Go chain test ``TestLocalChainAgainstPythonStandIn``
(internal/speaking): FLH_SPEAKING_STANDIN_URL and
FLH_SPEAKING_STANDIN_DEPLOYMENT point it here.
"""

from __future__ import annotations

import argparse
import json
import signal
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

DEFAULT_DEPLOYMENT = "standin@0000000000/flh_speaking_transcribe_v1/cpu-fp32/0000000000000000"


class StubTranscriber:
    """Answers like model.Transcriber without a model."""

    def __init__(self, text: str, delay: float):
        self.text, self.delay = text, delay

    def raw(self, batch):  # warm-up probe: one plausible window per input
        return [{"text": "", "no_speech_prob": 0.01, "avg_logprob": -0.3, "p_fr": 0.95, "top_language": "fr",
                 "p_top_language": 0.95, "compression_ratio": 1.2, "hit_token_limit": False} for _ in batch]

    def transcribe(self, samples, deadline=None, quality=None):
        from flh_speaking import audio, model
        end = time.monotonic() + self.delay
        while time.monotonic() < end:
            if deadline is not None and time.monotonic() > deadline:
                raise TimeoutError()
            time.sleep(0.05)
        return model.Result("transcribed", self.text, [], [], {"fr": 1.0}, audio.quality(samples), self.delay)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--deployment", default=DEFAULT_DEPLOYMENT)
    ap.add_argument("--delay", type=float, default=0.0, help="seconds the stub waits before answering")
    ap.add_argument("--text", default="Bonjour, je suis une doublure.")
    args = ap.parse_args(argv)
    try:
        from flh_speaking import deployment, service
    except ImportError as exc:  # numpy / av missing
        print(json.dumps({"event": "unavailable", "reason": f"needs numpy and av ({type(exc).__name__})"}), flush=True)
        return 3
    stub = StubTranscriber(args.text, args.delay)
    limits = dict(deployment.LIMITS)
    srv, state = service.make_server("unused", "127.0.0.1", 0, loader=lambda d, t: stub,
                                     manifest_fn=lambda d: {"deployment_id": args.deployment, "standin": True}, limits=limits)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    state.load()
    if state.status != "ready":
        print(json.dumps({"event": "failed", "status": state.status, "reason": state.reason}), flush=True)
        return 1
    port = srv.server_address[1]
    print(json.dumps({"event": "ready", "url": f"http://127.0.0.1:{port}/v1", "deployment_id": args.deployment}), flush=True)
    stop = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    try:
        stop.wait()
    except KeyboardInterrupt:
        pass
    finally:
        srv.shutdown()
        srv.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
