---
title: Free 8B OpenAI API
emoji: 🦙
colorFrom: indigo
colorTo: green
sdk: docker
app_port: 7860
pinned: false
---

# 免费云服务器上跑的 8B 模型（OpenAI 兼容）

Hugging Face 免费 CPU Space（2 vCPU / 16 GB）里常驻 `Qwen3-8B-Q4_K_M`，
用 llama.cpp 起 OpenAI 兼容接口，永不休眠、不用开机、不要信用卡。

## 用

- `POST https://<user>-<space>.hf.space/v1/chat/completions`
- `Authorization: Bearer hf-free`
- `model: qwen3-8b`

DSH 里：base_url `https://<user>-<space>.hf.space/v1`，key `hf-free`，model `qwen3-8b`。

## 改

- 换更大模型：改 Dockerfile 里的 `MODEL_URL`（16 GB 内存上限，8B Q4 约 5 GB，14B Q4 约 9 GB 也能塞）
- 换 key：改 `--api-key`
