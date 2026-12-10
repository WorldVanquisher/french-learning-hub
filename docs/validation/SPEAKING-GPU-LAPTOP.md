# Speaking transcription on the laptop GPU (NIGHT-20261201)

The local Speaking transcription service (`tools/speaking`) now runs on a CUDA
GPU. It was deployed on the owner's Windows laptop (RTX 4070 Laptop, 8 GB),
next to the E5 encoder, and used by an FLH server on the NAS over a tunnel.
Branch point `98c089a`. Evidence: `SPEAKING-GPU-LAPTOP/`.

| | Result |
|---|---|
| Code | `--device cpu\|cuda`, `--dtype float32\|float16` for `serve`, `evaluate`, `probes` and `manifest`; the pair is part of `deployment_id` (`cpu-fp32`, `cuda-fp32`, `cuda-fp16`); on CUDA the manifest also hashes the CUDA and cuDNN builds, the GPU and its capability; TF32 is off; no CPU fallback |
| CPU unchanged | whisper-base on the frozen test split: **240 of 240** outputs identical between the old and new code, and identical to the stored `SPEAKING-MODEL-V1/evals/base-test.json` (WER 27.115%) |
| Candidate | `openai/whisper-large-v3-turbo` @ `41f01f3f…`, pinned in `pins.py` |
| Acceptance, policy v1 (`flh_speaking_acceptance_v1`) | **KEEP_BASELINE**: A1–A3 and A5–A7 pass, **A4 fails** (5 noise probes answer "..." instead of abstaining) |
| Policy v2 | `flh_speaking_transcribe_v2` = v1 plus "a window without a word is dropped" (§3b) |
| Acceptance, policy v2 | **PROMOTE_CANDIDATE** both ways: every criterion run on the CPU (A7 as worded: CPU real-time factor 0.4903 ≤ 0.5) and every criterion run on the GPU (A7 0.0112). The rule was not changed |
| Served | **whisper-large-v3-turbo**, `cuda-fp16`, policy v2: `whisper-large-v3-turbo@41f01f3fe87f/flh_speaking_transcribe_v2/cuda-fp16/9f3bfb801bc16cd7`. Rollback: whisper-base policy v1 `…/flh_speaking_transcribe_v1/cuda-fp16/a1bd772590906fe1` |
| WER (frozen test / ood, GPU) | turbo 5.69% / 6.77%; whisper-base 27.12% / 27.54% |
| Latency (10 s / 120 s take, GPU) | turbo 0.28 s / 1.32 s; whisper-base 0.23 s / 1.16 s; the laptop's CPU (4 cores): turbo 7.8 s / 43 s, whisper-base 0.68 s / 4.15 s |
| GPU memory | about 2.2 GiB for turbo (0.4 GiB for whisper-base) |
| FLH on the NAS | direct check, `e2e_flh.py` and `verify_local_provider.py` (remote mode) pass through an SSH reverse tunnel, for whisper-base (policy v1) and again for turbo (policy v2); tunnel down gives `provider_unavailable` in under 10 ms |

## 1. Environment

- **Laptop:** NVIDIA GeForce RTX 4070 Laptop GPU (8 GB, capability 8.9),
  driver 616.92, Windows 11. WSL `Ubuntu` 26.04 (NAT networking, localhost
  forwarding).
- **No Docker:** Docker Desktop 4.78.0 stops one second after start
  ("initializing Inference manager: … remove …\Docker\run\dockerInference: The
  file cannot be accessed by the system"), since 2026-11-18. Not repaired here.
- **Interpreter and packages:** the Dockerfile's base image
  `python:3.12-slim@sha256:6c4dd321…` was pulled by digest without Docker
  (index, linux/amd64 manifest, config and four layers, each SHA-256 checked)
  and unpacked; its CPython 3.12.13 runs on WSL unchanged. Two virtualenvs:
  `pip install --require-hashes --no-deps` of `requirements-gpu.lock` (torch
  2.15.0+cu132, CUDA 13.2, cuDNN 9.26) and of `requirements-cpu.lock` (with the
  Dockerfile's CPU index); `pip check` clean for both.
- **Same runtime as the image:** the unmodified 98c089a code in the CPU
  virtualenv gives `whisper-base@e37978b90ca9/flh_speaking_transcribe_v1/cpu-fp32/ac92e8688ef9e17b`,
  the identity `RUNBOOK.md` recorded for the CPU image.
- **Differences from the container:** no `--network none`, no memory or CPU
  limit (CPU runs were pinned to four cores with `taskset`), not UID 10001.
- **Data:** `fetch` + `prepare` rebuilt the frozen dataset; its manifest is
  `4b1c067e76ab…`, as in `SPEAKING-MODEL-V1.md` §13.
- **E5:** the encoder ran on the same GPU throughout (about 0.55 GiB).

## 2. Code

- `model.py`: `Transcriber(device, dtype)`; tensors on the device; one
  device-to-host copy per decoding step instead of one per item (same values).
  `runtime_tag()` accepts only `cpu/float32`, `cuda/float32`, `cuda/float16`.
- `deployment.py`: device, dtype and (CUDA) `cuda_runtime` are hashed; the
  identity names the runtime.
- `service.py`, `evaluate.py`, `probes.py`, `__main__.py`: the options are
  passed through; `evaluate` records `device`, `dtype` and
  `gpu_max_allocated_mb` (CPU float32 documents keep their old fields).
- `tests/test_audio_service.py`: 4 tests (tags, refusals before loading or
  binding, the runtime reaching the loader and the manifest).
- Scripts without Docker: `service_bench.py --python` (process mode, VmHWM,
  whole-GPU memory from `nvidia-smi`); `e2e_flh.py` and
  `verify_local_provider.py --service-url` (a service on another host, reached
  through a loopback relay the script opens and closes). `e2e_flh.py` now also
  accepts FLH's 200 replay for a take whose digest it already knows (the
  service-down step re-adds the same audio; FLH answers 200, not 201).

**Tests** (`scripts/run_tests.py --require-deps`, tokenizer fixture verified):

| Environment | Ran | Failed | Note |
|---|---:|---:|---|
| CPU virtualenv | 142 | 0 | |
| GPU virtualenv, CUDA visible | 142 | 2 | `test_train` resume equality: `train.py` uses CUDA when present, and on CUDA a resumed run is not byte-identical. Same 2 failures with the unmodified 98c089a tree |
| GPU virtualenv, `CUDA_VISIBLE_DEVICES=` | 142 | 0 | |

## 3. Model choice

Both models in `cuda-fp16`, `evaluate --batch 4`, the frozen splits; probes
with the frozen data and the 20 FLEURS English/Mandarin clips
(`FLH_SPEAKING_NON_FRENCH`).

| Model | Split | WER (95% speaker-cluster CI) | CER | Abstained | RTF (GPU) |
|---|---|---|---:|---:|---:|
| whisper-base | test (MLS, 240, 8 speakers) | **27.12%** (25.37–28.91) | 11.48% | 0 | 0.009 |
| whisper-base | ood (FLEURS, 289) | **27.54%** (25.03–30.19) | 12.45% | 0 | 0.010 |
| whisper-large-v3-turbo | test | **5.69%** (4.71–6.85) | 2.89% | 0 | 0.012 |
| whisper-large-v3-turbo | ood | **6.77%** (5.21–8.54) | 3.34% | 0 | 0.016 |

The tools give no interval for CER. whisper-base in float16 on the GPU has the
same test WER as on the CPU in float32 (27.115%); ood 27.535% against 27.52%.

Paired (`compare`): test −21.43 points (CI −22.81 to −20.08), 231 utterances
better, 7 worse, 8 of 8 speakers better; ood −20.77 (CI −22.84 to −18.61).

`accept` (`flh_speaking_acceptance_v1`):

| Criterion | Result |
|---|---|
| A1 in-domain gain | pass (−0.214, CI < 0) |
| A2 no OOD loss | pass (CI upper −0.186) |
| A3 no speaker loss | pass (worst speaker −0.182) |
| **A4 abstention** | **fail**: `clicks_5s`, `hiss_-50dBFS_5s`, `hum_50Hz_5s`, `noise_-10dBFS_10s`, `noise_-20dBFS_5s` now come back `transcribed` with the text "..." (warning `possibly_not_french`); no extra abstention on French |
| A5 readable output | pass (ood: 99.7% punctuated, 99.0% with an uppercase letter) |
| A6 not leakage | pass (all 240 test utterances are 8-gram-free; pretrained model) |
| A7 runtime | pass (0.0118), **measured on the GPU**: the docstring says CPU. On this laptop's CPU, turbo answers a 120 s take in 43 s (RTF 0.36) |

**Verdict (policy v1): KEEP_BASELINE.** whisper-base was served first; see
§3b for policy v2.

Why A4 fails: on those probes turbo reports P(no-speech) = 0.0 and an average
log-probability above −1.0, so Whisper's own silence rule never fires, and
its language guess (English, P(French) about 0.05) stays below the 0.6 needed
for `not_french`. A post-hoc look at the stored outputs (not an acceptance
run): a rule "no letter after normalization → `no_speech`" would turn exactly
those 5 probes into abstentions and touch none of the 529 French test and ood
utterances, for either model. Changing the policy is a separate decision; it
would need its own run of both models under the new identity.

Also observed: on MLS test, 97.5% of turbo's outputs carry no punctuation and
97.1% no capital letter (FLEURS: 99.7% punctuated). A5 looks at ood only.

## 3b. Policy v2 and the re-evaluation

`flh_speaking_transcribe_v2` (`model.DECODING`, part of every identity): a
window whose text has no letter or digit after `flh_fr_asr_norm_v1`
normalization (`model.no_words`) is dropped with the warning
`no_words_removed`; if nothing is left, the result is `no_speech`. Unit test
`Rules.test_a_window_without_words_is_not_a_transcript`. Tests: CPU 143/143,
GPU with CUDA hidden 143/143, GPU with CUDA visible 141/143 (the two training
tests of §2). `flh_speaking_acceptance_v1` (`compare.py`) is unchanged.

Both models were evaluated again in full (evaluate test and ood, probes,
compare, accept) under v2, on the GPU (cuda-fp16) and on the CPU (cpu-fp32,
`--threads 4`, `--batch 4`; the CPU virtualenv is the CPU image's runtime).
The turbo CPU test run, which feeds A7, ran alone.

| Runtime | Model | test WER (95% CI) | test CER | ood WER (95% CI) | ood CER | test RTF |
|---|---|---|---:|---|---:|---:|
| GPU | whisper-base | 27.12% (25.37–28.91) | 11.48% | 27.54% (25.03–30.19) | 12.45% | 0.0076 |
| GPU | turbo | 5.69% (4.71–6.85) | 2.89% | 6.77% (5.21–8.54) | 3.34% | 0.0112 |
| CPU | whisper-base | 27.12% (25.39–28.92) | 11.48% | 27.52% (24.99–30.16) | 12.44% | 0.0484 |
| CPU | turbo | 5.68% (4.72–6.80) | 2.89% | 6.86% (5.31–8.60) | 3.41% | **0.4903** |

| Criterion | GPU (as deployed) | CPU (A7 as worded) |
|---|---|---|
| A1 in-domain gain | pass (−0.214, CI −0.228 to −0.201) | pass (−0.214, CI −0.228 to −0.201) |
| A2 no OOD loss | pass (CI upper −0.186) | pass (CI upper −0.185) |
| A3 no speaker loss | pass (worst −0.182) | pass (worst −0.182) |
| A4 abstention | pass (none lost, no extra on French) | pass |
| A5 readable output | pass | pass |
| A6 not leakage | pass | pass |
| A7 runtime | pass (0.0112) | pass (0.4903) |
| **Verdict** | **PROMOTE_CANDIDATE** | **PROMOTE_CANDIDATE** |

The CPU margin on A7 is 0.0097, on this laptop's CPU (4 threads, not pinned).
whisper-base runs about 2.4 times slower on the NAS CPU than here (RTF 0.115
against 0.048 on the same test split), so turbo would most likely fail A7 on
the NAS CPU; that was not measured.

What v2 changed (GPU runs, v1 against v2, `evals-v2-gpu/v1-vs-v2.json`):
- whisper-base: test 240/240 and ood 289/289 raw outputs identical, served
  results identical, all 48 probes identical. On the CPU too, test 240/240
  identical.
- turbo: raw outputs identical; served results identical on all 529 French
  utterances; exactly the 5 probes predicted (`clicks_5s`, `hiss_-50dBFS_5s`,
  `hum_50Hz_5s`, `noise_-10dBFS_10s`, `noise_-20dBFS_5s`) went from
  `transcribed` "..." to `no_speech` (`no_words_removed`, `possibly_not_french`).
- `rescore` of the v1 documents with the v2 code equals the v2 runs, item for
  item.

## 4. Service

`service_bench.py` process mode, the same WAVs (10/30/60/120 s of frozen test
audio), three runs each, sequential; E5 loaded on the same GPU. GPU memory is
the whole GPU's used memory (other programs included), sampled every 0.5 s.

| Model | Runtime | Ready | 10 s | 30 s | 60 s | 120 s | Peak RSS | GPU memory delta |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| whisper-base | cuda-fp16 | 10.2 s | 0.23 s | 0.69 s | 0.89 s | 1.16 s | 1.9 GiB | 418 MiB |
| whisper-large-v3-turbo | cuda-fp16 | 8.8 s | 0.28 s | 0.38 s | 0.92 s | 1.32 s | 2.4 GiB | 2,215 MiB |
| whisper-base | cpu-fp32, 4 cores | 5.1 s | 0.68 s | 1.45 s | 2.97 s | 4.15 s | 1.1 GiB | — |
| whisper-large-v3-turbo | cpu-fp32, 4 cores | 17.4 s | 7.84 s | 8.26 s | 26.8 s | 43.0 s | 5.0 GiB | — |

Medians of three; every repeat gave identical text (policy v1 code; v2 only
changes what happens after the model, so the latencies stand). Idle with E5,
Windows desktop included: whisper-base deployed 2,924 MiB, turbo deployed
4,413 MiB of 8,188 MiB.

## 5. FLH on the NAS

FLH built from `98c089a` (`go build ./cmd/server`, go1.26.5, offline module
cache) in a temporary directory on the NAS, temporary database, loopback
only. The service was reached through `ssh -N -R 127.0.0.1:18766:127.0.0.1:8766`
started from the laptop (only NAS processes can reach it).

| Check | Result |
|---|---|
| Startup log | `speaking transcription: local deployment whisper-base@…/cuda-fp16/a1bd772590906fe1, timeout 1m0s, request deadline 1m30s` |
| Provider name (API) | `local:whisper-base@e37978b90ca9/flh_speaking_transcribe_v1/cuda-fp16/a1bd772590906fe1:speaking_transcription_v1` |
| 16.5 s webm take | 201 `completed` in 0.50–0.61 s through the tunnel; WER 21.3% (as in `SPEAKING-MODEL-V1.md` on CPU) |
| Same Idempotency-Key | 200 replayed, same text, no new service request |
| Silent take | 502 `invalid_output` (no usable transcript) |
| Tunnel closed | 502 `provider_unavailable` in 8 ms; take and transcripts kept |
| `verify_local_provider.py --service-url` | identity consistent (offline = served = stored); confirmation and versions survive an FLH restart; feedback stub beside; replay; second click 409 `request_in_progress`; client gone → stored; browser formats (webm, m4a, mp3, wav) 201; ogg and invalid inputs refused before the service; 43 s WAV just under 8 MiB 201 in 4.4 s; relay closed → `provider_unavailable`, reopened → 201 |
| Not run remotely | readiness while loading, other weights, 1 s service deadline, container diff and logs, cgroup memory (need control of the service); the service log on the laptop was checked instead: no transcript words, no `Bearer` |
| GPU too fast for one scenario | with FLH's timeout at 2 s, the ~100 s clip still finished in 1.4 s, so "FLH timeout shorter than inference" did not time out |

The same three checks ran again after turbo (policy v2) replaced whisper-base
on the same port, through a new tunnel and a freshly built FLH: provider name
`local:whisper-large-v3-turbo@41f01f3fe87f/flh_speaking_transcribe_v2/cuda-fp16/9f3bfb801bc16cd7:speaking_transcription_v1`;
the 16.5 s take 201 in 0.59–0.62 s with WER 0.0 against its reference; browser
formats 201 (WER 2.7–5.4%); ~100 s clip 1.6 s; replay, 409 on a second click,
silence and refused inputs as above; tunnel down 502 `provider_unavailable` in
6 ms. `e2e_flh.py` and `verify_local_provider.py` exit 0
(`service/e2e-nas-remote-turbo.json`, `service/verify-nas-remote-turbo.json`).

## 6. Limits

- One GPU measured. Another GPU, CUDA/cuDNN build or library version gives
  another identity.
- The deployment is a WSL process, not a container; it does not restart by
  itself, and nothing autostarts.
- `docs/WINDOWS_EMBEDDING_OPERATIONS.md` gives `EMBEDDING_BASE_URL=http://100.118.109.6:8765/v1`;
  from the NAS that address now answers Tailscale's 404, and only the laptop's
  MagicDNS name reaches the Serve forward (Serve matches the Host header).

## 7. Reproduce

```sh
# WSL; V=virtualenv from the pinned base image's python3.12; S=sources; D=data-v1
python3 -B -m flh_speaking fetch --dest $S --what whisper-base whisper-large-v3-turbo mls fleurs
$VCPU/bin/python -B -m flh_speaking prepare --sources $S --out $D                # manifest 4b1c067e…
$VCPU/bin/python -B -m flh_speaking prepare-non-french --sources $S --out $NF
for m in BASE TURBO; do for s in test ood; do
  $VGPU/bin/python -B -m flh_speaking evaluate --model $m --data $D --split $s --out $O/$m/$s.json --batch 4 --device cuda --dtype float16
done; FLH_SPEAKING_NON_FRENCH=$NF $VGPU/bin/python -B -m flh_speaking probes --model $m --data $D --out $O/$m/probes.json --device cuda --dtype float16; done
$VGPU/bin/python -B -m flh_speaking accept --base $O/BASE --cand $O/TURBO --data $D --out acceptance.json
python3 -I scripts/service_bench.py --sources $S --data $D --model-subdir openai/whisper-base/e37978b90ca9030d5170a5c07aadb050351a65bb \
    --out gpu-base.json --python $VGPU/bin/python --device cuda --dtype float16
python3 -I scripts/e2e_flh.py --repo . --work W --sources - --data - --model-subdir - --server-bin BIN --provider local \
    --service-url http://127.0.0.1:18766 --audio-dir AUDIO --transcription-timeout 60 --http-write-timeout 75
python3 -I -B scripts/verify_local_provider.py run --repo . --work W2 --sources - --server-bin BIN --model-subdir - \
    --service-url http://127.0.0.1:18766
```

`evals/acceptance.json`: its `inputs` paths were rewritten to the file names
in this folder; nothing else was changed in any evidence file.
