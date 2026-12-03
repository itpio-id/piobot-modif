#!/usr/bin/env python3
"""Dijalankan atur-otak.sh DI DALAM container Hermes (user hermes). Aman diulang.

- /opt/data/.env: KIE_API_KEY (dari stdin kalau diisi) dan KIE_ANTHROPIC_AUTH="Bearer <kunci>".
- /opt/data/config.yaml: blok bertanda `hermes-office provider kie` dan `hermes-office model_routes`
  (dibuang lalu ditulis ulang, jadi tidak dobel).
Tidak pernah mencetak kunci.
"""
import os
import re
import sys

ENV = "/opt/data/.env"
CONFIG = "/opt/data/config.yaml"

PROVIDER_BLOCK = """\
  # >>> hermes-office provider kie
  kie:
    base_url: "https://api.kie.ai/anthropic"
    api_mode: anthropic_messages
    key_env: "KIE_ANTHROPIC_AUTH"
    request_timeout_seconds: 600
  # <<< hermes-office provider kie
"""

ROUTES_BLOCK = """\
      # >>> hermes-office model_routes (deploy/ec2/hermes3d/atur-otak.sh)
      model_routes:
        pio-opus:
          # Claude Opus 5.5 via KIE, lewat 9Router (node "KIE Claude", prefix kieclaude)
          model: kieclaude/claude-opus-5-5
          provider: 9router
          base_url: http://9router:20128/v1
        pio-deepseek:
          model: oc/deepseek-v4.1-flash-free
          provider: 9router
          base_url: http://9router:20128/v1
        pio-gemini:
          model: gemini/gemini-3.5-flash-lite
          provider: 9router
          base_url: http://9router:20128/v1
        pio-gpt:
          # GPT-6.2 Sol lewat login ChatGPT Owner (OAuth openai-codex, tanpa API key)
          model: gpt-6.2-sol
          provider: openai-codex
      # <<< hermes-office model_routes
"""


def write_atomic(path, text):
    tmp = path + ".tmp-atur-otak"
    with open(tmp, "w", encoding="utf-8") as fh:
        fh.write(text)
    os.chmod(tmp, os.stat(path).st_mode & 0o777)
    os.replace(tmp, path)


def fix_env(new_key):
    with open(ENV, encoding="utf-8") as fh:
        lines = fh.read().splitlines()
    current = next((l.split("=", 1)[1].strip().strip("\"'") for l in lines if l.startswith("KIE_API_KEY=")), "")
    key = new_key or current
    if not re.fullmatch(r"[A-Za-z0-9_-]{16,}", key or ""):
        sys.exit("KIE_API_KEY belum ada / tidak valid. Jalankan: KIE_API_KEY=... sudo -E bash atur-otak.sh")
    lines = [l for l in lines if not l.startswith(("KIE_API_KEY=", "KIE_ANTHROPIC_AUTH="))]
    lines += [f"KIE_API_KEY={key}", f'KIE_ANTHROPIC_AUTH="Bearer {key}"']
    write_atomic(ENV, "\n".join(lines) + "\n")


def drop_block(lines, marker):
    out, skip = [], False
    for line in lines:
        if f">>> {marker}" in line:
            skip = True
            continue
        if skip and f"<<< {marker}" in line:
            skip = False
            continue
        if not skip:
            out.append(line)
    return out


def find(lines, pattern, start=0):
    for i in range(start, len(lines)):
        if re.match(pattern, lines[i]):
            return i
    sys.exit(f"Tidak ketemu baris {pattern!r} di {CONFIG}; config Hermes berubah, cek manual.")


def fix_config():
    with open(CONFIG, encoding="utf-8") as fh:
        lines = fh.read().splitlines(keepends=True)
    lines = drop_block(lines, "hermes-office provider kie")
    lines = drop_block(lines, "hermes-office model_routes")
    i = find(lines, r"^providers:\s*$")
    lines[i + 1:i + 1] = [PROVIDER_BLOCK]
    p = find(lines, r"^platforms:\s*$")
    a = find(lines, r"^  api_server:\s*$", p)
    e = find(lines, r"^    extra:\s*$", a) + 1
    if e < len(lines) and re.match(r"^      host:", lines[e]):
        e += 1
    lines[e:e] = [ROUTES_BLOCK]
    write_atomic(CONFIG, "".join(lines))


if __name__ == "__main__":
    fix_env(sys.stdin.read().strip())
    fix_config()
    print("config Hermes: provider kie + model_routes pio-opus / pio-deepseek / pio-gemini / pio-gpt terpasang")
