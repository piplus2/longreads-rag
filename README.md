# Long-Read Sequencing Literature RAG

A Retrieval-Augmented Generation system for querying the long-read sequencing scientific literature.
Fetches papers from PubMed, PMC, and Europe PMC, builds a ChromaDB vector index, and answers natural
language questions grounded in the literature with source citations.

![screenshot](assets/screenshot.png)

## Architecture

```
PubMed / PMC / Europe PMC
         │
         ▼
src/fetch.py        ← fetch abstracts + full text via Entrez & Europe PMC APIs
         │
         ▼  data/raw/papers.json
src/index.py        ← chunk → embed (BAAI/bge-small-en-v1.5) → ChromaDB collection
         │           ← MLflow tracks embedding model, chunk size, corpus stats
         ▼  data/chromadb/
src/rag.py          ← retrieve top-k chunks → build prompt → LLM answer
         │
         ▼
app/main.py         ← FastAPI: POST /ask  GET /health /stats /queue  /admin/*
         │           ← MLflow tracks every query + latency
         ▼
frontend/           ← React/Vite UI (light/dark themes, demo mode, admin page)
```

## Requirements

- Python 3.11+
- [Ollama](https://ollama.com) with `llama3.1:8b` for the API (the CLI can also use Claude or OpenAI, see
  [LLM backends](#llm-backends))
- Node.js 20.19+ (or 22.12+), only to run or build the frontend
- Optional: an NVIDIA GPU for faster embedding (`--device cuda`)

## Quickstart

```bash
# 1. Install into a virtual environment
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt

# 2. Set your email for NCBI (required by their API policy)
export ENTREZ_EMAIL="your@email.com"

# 3. Pull the local model the API uses (or set ANTHROPIC_API_KEY / OPENAI_API_KEY for the CLI)
ollama pull llama3.1:8b

# 4. Fetch papers (~3000 abstracts, +full text where available)
python -m src.fetch --fetch_full

# Optionally include Europe PMC papers (adds ~1000 more)
python -m src.fetch --fetch_full --include_europe_pmc

# 5. Build the ChromaDB index (tracked in MLflow) using the selected device "cpu" or "cuda"
python -m src.index --device cuda

# Re-index from scratch (drops and recreates the collection)
python -m src.index --reset --device cuda

# 6. Try a query from the CLI
python -m src.rag --llm ollama --query "What are the main error modes of Oxford Nanopore sequencing?"

# 7. Start the API (from the repo root)
uvicorn app.main:app --reload       # http://localhost:8000, docs at /docs

# 8. Start the frontend (separate terminal)
cd frontend && npm install && npm run dev
# Open http://localhost:5173

# 9. View MLflow experiments (MLflow 3.x needs the opt-in to read ./mlruns)
MLFLOW_ALLOW_FILE_STORE=true mlflow ui
# Open http://localhost:5000
```

## LLM backends

The RAG pipeline supports three backends. The API always uses Ollama (`get_rag()` in `app/main.py`); the
`src.rag` CLI picks one with `--llm` and defaults to `anthropic`.

| Backend          | Flag              | Requirement                                                     |
| ---------------- | ----------------- | --------------------------------------------------------------- |
| Ollama           | `--llm ollama`    | `ollama pull llama3.1:8b`; `OLLAMA_HOST` if not on localhost    |
| Anthropic Claude | `--llm anthropic` | `ANTHROPIC_API_KEY` + uncomment `anthropic` in requirements.txt |
| OpenAI           | `--llm openai`    | `OPENAI_API_KEY` + uncomment `openai` in requirements.txt       |

```bash
# Use Ollama (local, free)
ollama pull llama3.1:8b
python -m src.rag --query "..." --llm ollama

# Use Claude
python -m src.rag --query "..." --llm anthropic

# Use OpenAI
python -m src.rag --query "..." --llm openai
```

## API

| Endpoint      | Description                                                      |
| ------------- | ---------------------------------------------------------------- |
| `POST /ask`   | `{query, top_k}` (top_k 1–20, default 5) → answer with sources   |
| `GET /health` | `{status, index_ready}`                                          |
| `GET /stats`  | Number of vectors in the index                                   |
| `GET /queue`  | Queries waiting and in progress                                  |
| `/admin/*`    | Admin stats and corpus updates, see [Admin mode](#admin-mode)    |

Interactive docs are at `http://localhost:8000/docs`.

### Example

```bash
curl -X POST http://localhost:8000/ask \
  -H "Content-Type: application/json" \
  -d '{"query": "How does PacBio HiFi compare to Nanopore for structural variant detection?", "top_k": 5}'
```

Response:
```json
{
  "query": "How does PacBio HiFi compare to Nanopore...",
  "answer": "Based on the literature, PacBio HiFi shows higher base accuracy (~99.9%) [1][2] while Nanopore offers...",
  "latency_ms": 1240.3,
  "sources": [
    {
      "pmid": "38291847",
      "title": "Benchmarking long-read sequencing for structural variant detection",
      "year": "2024",
      "authors": "Li H, Feng X, Chu C",
      "score": 0.8821,
      "has_full": true
    }
  ]
}
```

## Frontend

A React/Vite single-page app at `frontend/` connects to the FastAPI backend.

- Light ("lab notebook") and dark ("darkroom") themes: follows the system setting until you pick one in the header
- Keyboard-first: Enter submits, Shift+Enter adds a line
- Demo mode: toggle in the header to preview with mock data (no API required)
- Source cards with cosine similarity score bars, and example queries to start from
- Admin page at `#admin` (see below)

```bash
cd frontend
npm install
npm run dev   # http://localhost:5173, talks to the API at http://localhost:8000
```

Two build-time variables change where the app expects things: `VITE_API_URL` (the API, default
`http://localhost:8000`) and `VITE_BASE` (the URL path the app is served from, default `/`). See
[Deploying behind a reverse proxy](#deploying-behind-a-reverse-proxy).

## Admin mode

The frontend has an admin page (header → **admin**, or `http://localhost:5173/#admin`) that shows
index, corpus and query stats and can fetch new papers into the index without a full rebuild.

The admin account lives in a TOML file that only you can read. Create it with mode 600 before writing the
password into it:

```bash
mkdir -p ~/.config/longreads-rag
install -m 600 /dev/null ~/.config/longreads-rag/admin.toml   # empty file, mode 600
cat > ~/.config/longreads-rag/admin.toml <<'TOML'
username = "admin"
password = "choose-a-long-password"
TOML
uvicorn app.main:app --reload
```

The server looks for `~/.config/longreads-rag/admin.toml` (`~` is the home of the user running the API). To keep
it elsewhere, set `ADMIN_SECRETS_FILE=/path/to/admin.toml`. Admin mode stays off (503) while the file is missing,
invalid, or readable by anyone but its owner, and the server log says which and how to fix it. The file is read
on every admin request, so a new password applies without a restart and signs out existing sessions.

Sign in on the admin page with that username and password. The browser keeps only a session token,
which expires after 12 hours (`ADMIN_SESSION_HOURS`), on sign-out, or when the server restarts.
**Fetch & index new papers** then:

1. searches PubMed for papers *added* in the look-back window (default: since the last admin update, or 30 days),
2. skips PMIDs already in `data/raw/papers.json` and fetches the rest (optionally with PMC full text and Europe PMC),
3. appends them to `papers.json`, embeds only their chunks into ChromaDB and logs the run to MLflow.

Chunk IDs match what `python -m src.index` would produce, so a later full re-index doesn't create duplicates.
The update uses `BAAI/bge-small-en-v1.5` with chunk size 2000 and overlap 150 (the `src.index` defaults). If you
built the index with other values, set `EMBED_MODEL`, `CHUNK_SIZE` and `CHUNK_OVERLAP` to match.

| Endpoint             | Description                                 |
| -------------------- | ------------------------------------------- |
| `POST /admin/login`  | `{username, password}` → session token      |
| `POST /admin/logout` | End the current session                     |
| `GET /admin/stats`   | Index, corpus and query (MLflow) stats      |
| `POST /admin/update` | Start an update job (409 if one is running) |
| `GET /admin/update`  | Status and log of the current or last job   |

All admin endpoints except login need the header `Authorization: Bearer <token>`.
Sessions are kept in server memory, so run the API with a single worker (the uvicorn default).

## Deploying behind a reverse proxy

Serve the built frontend and the API from one domain, with nginx forwarding `/api/` to the API. The browser then
talks to a single origin, so CORS doesn't come into it.

```bash
# Frontend: VITE_API_URL is read at build time
cd frontend && VITE_API_URL=/api npm run build      # output in frontend/dist

# API: --chdir so app.main and data/ are found; one worker (admin sessions and
# update jobs are kept in memory, per process)
.venv/bin/gunicorn --chdir /path/to/longreads-rag --workers 1 \
  --worker-class uvicorn.workers.UvicornWorker --bind 127.0.0.1:9001 --timeout 120 app.main:app
```

```nginx
server {
    listen 80;
    server_name rag.example.org;

    root /path/to/longreads-rag/frontend/dist;
    index index.html;

    location /api/ {
        proxy_pass http://127.0.0.1:9001/;   # trailing slash strips the /api prefix
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 180s;             # local LLM answers can take longer than nginx's 60 s default
    }
}
```

To serve the app under a path such as `https://host/rag-app/` (for example next to other sites on one server),
set `VITE_BASE` as well when building, and point the API URL at the matching path:

```bash
cd frontend && VITE_BASE=/rag-app/ VITE_API_URL=/rag-app/api npm run build
```

```nginx
location /rag-app/api/ {
    proxy_pass http://127.0.0.1:9001/;       # trailing slash strips the /rag-app/api prefix
    proxy_set_header Host $host;
    proxy_read_timeout 180s;
}

location /rag-app/ {
    alias /path/to/longreads-rag/frontend/dist/;   # trailing slash required with alias
    try_files $uri $uri/ /rag-app/index.html;
}
```

Without `VITE_BASE` the page loads its scripts from `/assets/…` at the site root and stays blank under a subpath.
Both variables can also go in `frontend/.env.production.local` instead of the command line.

- nginx must be able to read `frontend/dist`; a home directory with mode `750` gives a 403.
- Use HTTPS (e.g. certbot) before exposing the admin page: the password is sent at sign-in.
- If the frontend is served from a different origin than the API, set `CORS_ORIGINS` on the API to that origin
  (comma-separated for several). The default, `http://localhost:5173`, is the Vite dev server.

## Docker

```bash
docker build -t longread-rag .

# Mount your data directory so the index persists
docker run -p 8000:8000 \
  --network host \
  -v $(pwd)/data:/app/data \
  -e OLLAMA_HOST=http://172.17.0.1:11434 \
  -v ~/.config/longreads-rag/admin.toml:/run/secrets/admin.toml:ro \
  --env-file .env \
  longread-rag
```

The admin secrets file (see [Admin mode](#admin-mode)) is mounted read-only at `/run/secrets/admin.toml`, where
the image expects it; it keeps its mode 600 inside the container. `.env` holds the NCBI contact and stays out of
the image (it is in `.dockerignore`):

```bash
ENTREZ_EMAIL=your@email.com
# Optional: ADMIN_SESSION_HOURS (default 12)
```

The image also sets `EMBED_MODEL`, `CHUNK_SIZE` and `CHUNK_OVERLAP` to the `src.index` defaults; override them
with `-e` if your index was built differently.

## Experiment tracking

Every indexing run and every query is logged to MLflow:

| Run type | Logged params                       | Logged metrics                                              |
| -------- | ----------------------------------- | ----------------------------------------------------------- |
| Indexing | model, chunk_size, overlap, backend | n_papers, n_full_text, n_chunks, new_chunks, total_in_index |
| Query    | query text, top_k                   | latency_ms, n_sources                                       |

```bash
MLFLOW_ALLOW_FILE_STORE=true mlflow ui   # http://localhost:5000
```

MLflow 3.x has put the `./mlruns` file store in maintenance mode. The API and `src.index` opt in to it
automatically; to move to SQLite instead, run `mlflow migrate-filestore` and set
`MLFLOW_TRACKING_URI=sqlite:///mlflow.db`.

## Corpus sources

| Source          | Coverage                    | Flag                   |
| --------------- | --------------------------- | ---------------------- |
| PubMed (Entrez) | ~3,000 abstracts            | default                |
| PubMed Central  | full text where open-access | `--fetch_full`         |
| Europe PMC      | ~1,000 additional papers    | `--include_europe_pmc` |

`python -m src.fetch` rewrites `data/raw/papers.json` from scratch, dropping papers added from the admin page unless
the new search finds them too. Chunk IDs depend on each paper's position in that file, so after a fresh fetch
rebuild the index with `python -m src.index --reset`. To add new papers to an existing corpus, use the admin page.

## Project structure

```
longreads-rag/
├── src/
│   ├── fetch.py            # PubMed/PMC/Europe PMC data collection
│   ├── index.py            # Chunking, embedding, ChromaDB
│   └── rag.py              # Retrieval + generation pipeline
├── app/
│   ├── main.py             # FastAPI endpoints
│   └── admin.py            # Admin sign-in, stats + incremental corpus update
├── frontend/
│   ├── index.html          # Applies the saved theme before first paint
│   ├── vite.config.js      # VITE_BASE (URL subpath)
│   └── src/
│       ├── App.jsx         # Main UI
│       ├── Admin.jsx       # Admin page
│       ├── theme.js        # Light/dark theme hook
│       └── index.css       # Theme colours and shared styles
├── data/                   # gitignored
│   ├── raw/                # papers.json, update_state.json
│   └── chromadb/           # ChromaDB collection
├── Dockerfile
├── requirements.txt
└── README.md
```

## Author

Paolo Inglese
