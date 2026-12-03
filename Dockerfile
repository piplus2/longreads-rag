FROM python:3.11-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

# Embedding and chunking settings for admin corpus updates; they must match
# how the index was built (see README "Admin mode").
ENV EMBED_MODEL=BAAI/bge-small-en-v1.5 \
    CHUNK_SIZE=2000 \
    CHUNK_OVERLAP=150

# Pre-download embedding model at build time so startup is fast
RUN python -c "from sentence_transformers import SentenceTransformer; SentenceTransformer('${EMBED_MODEL}')"

# Mount data/chromadb at runtime: -v ./data:/app/data
# Ollama host: override with -e OLLAMA_HOST=http://host.docker.internal:11434
ENV OLLAMA_HOST=http://host.docker.internal:11434

# Admin page: reads its account from a TOML secrets file (mode 600), mounted at
# run time with  -v ~/.config/longreads-rag/admin.toml:/run/secrets/admin.toml:ro
# Pass ENTREZ_EMAIL (the contact NCBI asks for when fetching papers) with -e or
# --env-file. Never put secrets here or COPY them in: the image would keep them.
ENV ADMIN_SECRETS_FILE=/run/secrets/admin.toml \
    ADMIN_SESSION_HOURS=12

EXPOSE 8000

# Keep a single worker: admin sessions are held in memory.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
