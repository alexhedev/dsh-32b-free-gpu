# 免费 CPU Space 上的 8B 模型服务（构建时把权重组进镜像，冷启动不用重新下 5GB）
FROM ghcr.io/ggml-org/llama.cpp:server

USER root
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

ENV MODEL_URL=https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf
RUN mkdir -p /models && curl -L --retry 3 -o /models/model.gguf "$MODEL_URL" && ls -lh /models

ENV LLAMA_ARG_HOST=0.0.0.0 \
    LLAMA_ARG_PORT=7860 \
    LLAMA_ARG_CTX_SIZE=8192 \
    LLAMA_ARG_THREADS=2 \
    LLAMA_ARG_BATCH=256

EXPOSE 7860

CMD ["-m", "/models/model.gguf", "--api-key", "hf-free", "--jinja", "--metrics"]
