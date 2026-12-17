---
name: crossfadio-personal-dj-context
description: >-
  Build and upload Personal DJ Context summaries from local LifeMesh bundles into Crossfadio.
  Use when the user wants to generate, inspect, sync, or upload LifeMesh personal context for
  Crossfadio AI DJ (e.g., "同步 LifeMesh 上下文到 Crossfadio", "更新 AI DJ 上下文",
  "build personal DJ context").
---

# Crossfadio Personal DJ Context

Build a sanitized Personal DJ Context summary from local LifeMesh and optionally upload it to Crossfadio.

## Boundary & Privacy Rules

- Crossfadio does not read LifeMesh directly; both scripts run locally.
- **Two-step explicit upload gate**: always run generation first, report the summary-level output to the user, and run the upload script only after explicit user confirmation.
- **Token handling**: read the Bridge Token only from `CROSSFADIO_PERSONAL_DJ_CONTEXT_TOKEN` in the local shell environment. Never ask the user to paste tokens into chat, and never pass `--token` on the CLI in interactive runs.
- **Data minimization**: never upload, print, or echo raw LifeMesh bundle JSON, raw slice content, full diary text, account data, addresses, or health details. Do not `cat` or paste the full generated JSON into chat (`source.sliceRefs[].citationLabel` may include local note paths).

## Script Paths

Resolve paths relative to this `SKILL.md` directory (`<skill_dir>`) so commands work from any workspace:

- Builder: [build_personal_dj_context.py](./scripts/build_personal_dj_context.py)
- Uploader: [upload_personal_dj_context.py](./scripts/upload_personal_dj_context.py)

## Workflow

### 1. Generate Payload

Run the builder with `<skill_dir>` resolved to the directory containing this file:

```bash
python3 <skill_dir>/scripts/build_personal_dj_context.py \
  --out /tmp/personal-dj-context.json
```

Defaults: `lifemesh bundle "<default DJ task>" --source all --sensitivity-cap Private --max-slices 12` (see [default-task.txt](./templates/default-task.txt)).

Supported flags:

- `--task "<text>"` / `--task-file <path>`: override the LifeMesh bundle task (`--task` takes precedence over `--task-file`).
- `--source <selector>`: LifeMesh source selector (default: `all`).
- `--max-slices <n>`: max slices requested from LifeMesh (default: `12`).
- `--sensitivity-cap <level>`: sensitivity cap (default: `Private`).
- `--lifemesh-bin <path>`: path to the `lifemesh` CLI (defaults to `LIFEMESH_BIN`, sibling `../life-mesh/bin/lifemesh`, or `lifemesh` on `PATH`).
- `--bundle-file <path>`: read an existing LifeMesh bundle JSON instead of calling `lifemesh` (for tests or inspection).
- `--include-unverified`: pass through unverified LifeMesh content (off by default).

Example with task override:

```bash
python3 <skill_dir>/scripts/build_personal_dj_context.py \
  --task "为今晚的 coding session 生成 AI DJ 上下文" \
  --max-slices 8 \
  --sensitivity-cap Private \
  --out /tmp/personal-dj-context.json
```

### 2. Review & Confirm

Share only the builder's summary-level output (`path`, `bundleId`, `sliceCount`, `summary`, and retention semantics) with the user, and ask whether to upload.

### 3. Upload Payload (After Confirmation)

Upload relies on `CROSSFADIO_PERSONAL_DJ_CONTEXT_TOKEN` already exported in the user's shell. `CROSSFADIO_BASE_URL` defaults to `http://127.0.0.1:4318` (override via env var or `--base-url`; optional `--timeout` in seconds, default `20.0`).

Local development (uses default `http://127.0.0.1:4318`):

```bash
python3 <skill_dir>/scripts/upload_personal_dj_context.py \
  --file /tmp/personal-dj-context.json
```

Remote or custom Crossfadio target:

```bash
CROSSFADIO_BASE_URL="https://crossfadio.example" \
python3 <skill_dir>/scripts/upload_personal_dj_context.py \
  --file /tmp/personal-dj-context.json
```

## Troubleshooting

- **`lifemesh` not found (exit code `127`)**: ask the user to set `LIFEMESH_BIN`, pass `--lifemesh-bin <path>`, or ensure `lifemesh` is on `PATH`.
- **Missing Bridge Token (exit code `2`)**: instruct the user to create a Bridge Token in Crossfadio Settings and run `export CROSSFADIO_PERSONAL_DJ_CONTEXT_TOKEN="..."` in their local shell (never paste it into chat).
- **HTTP errors (`400` / `401` / `403` / `413`) or connection refused**: verify `CROSSFADIO_BASE_URL`, confirm Crossfadio is running and the token is valid/unrevoked, and check payload size (limit 16 KiB).

## Output Rules

The scripts print only path/status, `bundleId` / `contextId`, slice count, retention semantics, and summary-level fields. They do not print raw LifeMesh slice content or the full uploaded payload.
