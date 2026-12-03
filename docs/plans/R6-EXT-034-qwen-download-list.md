# R6-EXT-034: Qwen3.5-4B files the owner downloads (pinned, with checksums)

Owner of this note: the extraction lane, R6-20261122. **Nothing was downloaded by the lane.**
- Model: `Qwen/Qwen3.5-4B` at revision `851bf6e806efd8d0a36b00ddf55e13ccb7b8cd0a`, as pinned in
  `tools/extraction/flh_extraction/matrix.py` and `scripts/check_model_assets.py`.
- Source of the list: the Hugging Face file-tree API for that revision (metadata only), fetched
  2026-11-22. A copy is in the extraction handoff, `evidence/ext034/hf-tree-851bf6e8.json`.

| File | Bytes | SHA-256 (pinned) | Needed for |
|---|---|---|---|
| `tokenizer.json` | 12,807,982 | `5f9e4d4901a92b997e463c1f46055088b6cca5ca61a6522d1b9f64c4bb81cb42` (equals the API's LFS oid) | token lengths |
| `tokenizer_config.json` | 16,710 | `316230d6a809701f4db5ea8f8fc862bc3a6f3229c937c174e674ff3ca0a64ac8` | token lengths |
| `chat_template.jinja` | 7,756 | `a4aee8afcf2e0711942cf848899be66016f8d14a889ff9ede07bca099c28f715` | token lengths |
| `config.json` | 3,161 | `ddc63e1c717afa86c865bb5e01313d89d72bb53b97ad4a8a03ba8510c0621670` | token lengths |
| `vocab.json` | 6,722,759 | `ce99b4cb2983d118806ce0a8b777a35b093e2000a503ebde25853284c9dfa003` | optional |
| `merges.txt` | 3,353,259 | `a9d356d7bdf1ef4949e3e748e95b8e10ad9d4e2e838eddc38a0a7b6b94d1db8d` | optional |
| `model.safetensors.index.json` | 76,196 | `cf3f798ee02ba45f9622aa8892a47369ab667d0afbf154ee7c2212de42e6302d` | weights |
| `model.safetensors-00001-of-00002.safetensors` | 5,329,398,688 | `26a93f066e1916adb13453dae5a0c707c0fbc71299ed98779571a907b8e74c61` (API LFS oid) | weights |
| `model.safetensors-00002-of-00002.safetensors` | 3,990,429,408 | `cb544bd9bfae93dc59b0f22b292f5933573854a7f9b97835c67060d7d910e188` (API LFS oid) | weights |

- The first seven hashes are `tools/extraction/configs/qwen3.5-4b-851bf6e8.sha256`.
- The two shard hashes are new in `configs/qwen3.5-4b-851bf6e8-weights.sha256`. The checker still
  checks shards by presence and size only; this file is for the owner's `sha256sum -c`.
- Weights total about 9.3 GB.

Owner commands (run from the repository root; network; nothing is billed):

```sh
D=~/models/qwen3.5-4b-851bf6e8
# tokenizer and config only (about 23 MB):
hf download Qwen/Qwen3.5-4B tokenizer.json tokenizer_config.json chat_template.jinja config.json vocab.json merges.txt \
    model.safetensors.index.json --revision 851bf6e806efd8d0a36b00ddf55e13ccb7b8cd0a --local-dir "$D"
(cd "$D" && sha256sum --ignore-missing -c "$OLDPWD/tools/extraction/configs/qwen3.5-4b-851bf6e8.sha256")
# weights (about 9.3 GB), only when a local baseline is wanted:
hf download Qwen/Qwen3.5-4B model.safetensors-00001-of-00002.safetensors model.safetensors-00002-of-00002.safetensors \
    --revision 851bf6e806efd8d0a36b00ddf55e13ccb7b8cd0a --local-dir "$D"
(cd "$D" && sha256sum -c "$OLDPWD/tools/extraction/configs/qwen3.5-4b-851bf6e8-weights.sha256")
python3 -B tools/extraction/scripts/check_model_assets.py --sums tools/extraction/configs/qwen3.5-4b-851bf6e8.sha256 \
    --dir "$D" --index "$D/model.safetensors.index.json" --out OUT/qwen-assets.json
```
