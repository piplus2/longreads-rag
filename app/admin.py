"""
admin.py
--------
Admin endpoints: index / corpus / query stats, and an incremental corpus update
(fetch new papers from PubMed and optionally Europe PMC, then embed only those).

Sign in with the account in the admin secrets file, a TOML file with
    username = "admin"
    password = "choose-a-long-password"
at the path in ADMIN_SECRETS_FILE (default ~/.config/longreads-rag/admin.toml).
The file must be readable by its owner only (chmod 600). If it is missing,
invalid or readable by others, admin mode is disabled (503) and the server log
says why. The file is read on every admin request, so edits apply without a
restart. POST /admin/login returns a session token; every other route needs the
header  Authorization: Bearer <token>. Sessions live in memory: they end on
logout, after ADMIN_SESSION_HOURS (default 12), when the username or password
in the file changes, or when the server restarts.

Endpoints:
    POST /admin/login      — {username, password} -> {token, username, expires_at}
    POST /admin/logout     — end the current session
    GET  /admin/stats      — index, corpus and query stats
    POST /admin/update     — start an update job (409 if one is already running)
    GET  /admin/update     — status and log of the current or last job
"""

import asyncio
import hashlib
import json
import logging
import math
import os
import re
import secrets
import stat
import statistics
import threading
import tomllib
import uuid
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Literal

import chromadb
from fastapi import APIRouter, Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field

from src import fetch, index

logger = logging.getLogger(__name__)

PAPERS_PATH = fetch.RAW_DIR / "papers.json"
STATE_PATH = fetch.RAW_DIR / "update_state.json"
QUERY_EXPERIMENT = "longread_rag_queries"

# Must match the settings the index was built with (src.index CLI defaults).
EMBED_MODEL = os.getenv("EMBED_MODEL", "BAAI/bge-small-en-v1.5")
CHUNK_SIZE = int(os.getenv("CHUNK_SIZE", "2000"))
CHUNK_OVERLAP = int(os.getenv("CHUNK_OVERLAP", "150"))

DEFAULT_LOOKBACK_DAYS = 30  # used when there is no previous update on record
MAX_LOG_LINES = 300


# ── Auth ──────────────────────────────────────────────────────────────────────


SESSION_TTL = timedelta(hours=float(os.getenv("ADMIN_SESSION_HOURS", "12")))
LOGIN_FAILURE_DELAY_S = 1.0  # slows down password guessing

_sessions: dict[str, dict] = {}  # token -> {"username", "expires_at", "account"}
_sessions_lock = threading.Lock()
_bearer = HTTPBearer(auto_error=False)


DEFAULT_SECRETS_FILE = "~/.config/longreads-rag/admin.toml"
_ADMIN_DISABLED = "Admin mode is disabled: the admin secrets file is missing or invalid. See the server log."
_last_problem: str | None = None  # log each configuration problem once, not on every request


def _secrets_path() -> Path:
    return Path(os.getenv("ADMIN_SECRETS_FILE") or DEFAULT_SECRETS_FILE).expanduser()


def _disabled(problem: str) -> HTTPException:
    global _last_problem
    if problem != _last_problem:
        logger.error(f"Admin mode disabled: {problem}")
        _last_problem = problem
    return HTTPException(503, _ADMIN_DISABLED)


def _admin_account() -> tuple[str, str]:
    """Username and password from the secrets file, or 503 if it can't be used."""
    global _last_problem
    path = _secrets_path()
    try:
        with open(path, "rb") as f:
            # fstat on the open file, so the permissions checked are those of the file read.
            mode = os.fstat(f.fileno()).st_mode
            if not stat.S_ISREG(mode):
                raise _disabled(f"{path} is not a regular file")
            if mode & 0o077:
                raise _disabled(
                    f"{path} is accessible to other users (mode {stat.S_IMODE(mode):o}); run: chmod 600 {path}"
                )
            data = tomllib.load(f)
    except FileNotFoundError:
        raise _disabled(f"no admin secrets file at {path} (set ADMIN_SECRETS_FILE to use another path)")
    except tomllib.TOMLDecodeError as e:
        raise _disabled(f"{path} is not valid TOML: {e}")
    except OSError as e:
        raise _disabled(f"cannot read {path}: {e}")

    username, password = data.get("username"), data.get("password")
    if not isinstance(username, str) or not username or not isinstance(password, str) or not password:
        raise _disabled(f'{path} must set both username = "..." and password = "..." as non-empty strings')
    if _last_problem is not None:
        logger.info(f"Admin mode enabled with the secrets file {path}")
        _last_problem = None
    return username, password


def _account_id(username: str, password: str) -> bytes:
    """Fingerprint of the account, so sessions end when the username or password changes."""
    return hashlib.sha256(f"{username}\0{password}".encode()).digest()


def _same(a: str, b: str) -> bool:
    return secrets.compare_digest(a.encode(), b.encode())


def require_admin(credentials: HTTPAuthorizationCredentials | None = Depends(_bearer)) -> dict:
    account = _account_id(*_admin_account())  # 503 if admin mode is off, even for a token issued earlier
    unauthorized = HTTPException(401, "Not signed in or session expired", headers={"WWW-Authenticate": "Bearer"})
    if credentials is None:
        raise unauthorized
    with _sessions_lock:
        session = _sessions.get(credentials.credentials)
        if (
            session is None
            or session["expires_at"] <= datetime.now(timezone.utc)
            or not secrets.compare_digest(session["account"], account)
        ):
            _sessions.pop(credentials.credentials, None)
            raise unauthorized
    return {"username": session["username"], "expires_at": session["expires_at"], "token": credentials.credentials}


class LoginRequest(BaseModel):
    username: str = Field(..., max_length=200)
    password: str = Field(..., max_length=200)


public_router = APIRouter(prefix="/admin", tags=["admin"])
protected_router = APIRouter(prefix="/admin", tags=["admin"], dependencies=[Depends(require_admin)])


@public_router.post("/login")
async def login(req: LoginRequest):
    username, password = _admin_account()
    # Check both fields every time, so the response time doesn't reveal which one was wrong.
    valid = _same(req.username, username) & _same(req.password, password)
    if not valid:
        logger.warning(f"Failed admin login for user {req.username!r}")
        await asyncio.sleep(LOGIN_FAILURE_DELAY_S)
        raise HTTPException(401, "Wrong username or password")

    now = datetime.now(timezone.utc)
    token = secrets.token_urlsafe(32)
    with _sessions_lock:
        for t in [t for t, s in _sessions.items() if s["expires_at"] <= now]:
            del _sessions[t]
        _sessions[token] = {
            "username": username,
            "expires_at": now + SESSION_TTL,
            "account": _account_id(username, password),
        }
    logger.info(f"Admin {username!r} signed in")
    return {"token": token, "username": username, "expires_at": (now + SESSION_TTL).isoformat()}


@protected_router.post("/logout", status_code=204)
def logout(session: dict = Depends(require_admin)) -> None:
    with _sessions_lock:
        _sessions.pop(session["token"], None)


# ── Helpers ───────────────────────────────────────────────────────────────────


def _load_json(path, default):
    if not path.exists():
        return default
    with open(path) as f:
        return json.load(f)


def _save_json_atomic(data, path) -> None:
    """Write to a temp file first so a crash never leaves a half-written file."""
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w") as f:
        json.dump(data, f, indent=2)
    os.replace(tmp, path)


def _iso(ts: float | None) -> str | None:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat() if ts else None


def _year(value) -> str:
    """PubMed years can be "2023" or a MedlineDate like "2023 Jan-Feb"."""
    match = re.search(r"\d{4}", str(value or ""))
    return match.group(0) if match else "unknown"


# ── Stats ─────────────────────────────────────────────────────────────────────

# Reading every chunk's metadata is slow on a large index, so the summary is
# cached until the chunk count changes.
_index_stats_cache: dict = {"count": None, "stats": None}
_index_stats_lock = threading.Lock()


def _index_stats() -> dict:
    try:
        client = chromadb.PersistentClient(path=str(index.CHROMA_DIR))
        collection = client.get_collection(index.COLLECTION_NAME)
    except Exception:
        return {"ready": False, "n_chunks": 0, "n_papers": 0, "n_full_text": 0, "by_source": {}, "by_year": {}}

    with _index_stats_lock:
        count = collection.count()
        if _index_stats_cache["count"] == count:
            return _index_stats_cache["stats"]

        papers: dict[str, dict] = {}
        page = 5000
        for offset in range(0, count, page):
            batch = collection.get(include=["metadatas"], limit=page, offset=offset)
            for meta in batch["metadatas"]:
                papers.setdefault(meta["pmid"], meta)

        stats = {
            "ready": True,
            "n_chunks": count,
            "n_papers": len(papers),
            # has_full is stored as a bool, but tolerate the string form too
            "n_full_text": sum(1 for m in papers.values() if str(m.get("has_full")) == "True"),
            "by_source": dict(Counter(m.get("source", "unknown") for m in papers.values()).most_common()),
            "by_year": dict(sorted(Counter(_year(m.get("year")) for m in papers.values()).items())),
        }
        _index_stats_cache.update(count=count, stats=stats)
        return stats


def _corpus_stats() -> dict:
    if not PAPERS_PATH.exists():
        return {"n_papers": 0, "path": str(PAPERS_PATH), "modified_at": None, "size_bytes": 0}
    st = PAPERS_PATH.stat()
    return {
        "n_papers": len(_load_json(PAPERS_PATH, [])),
        "path": str(PAPERS_PATH),
        "modified_at": _iso(st.st_mtime),
        "size_bytes": st.st_size,
    }


def _query_stats(max_runs: int = 1000) -> dict:
    """Summarise the most recent /ask runs logged to MLflow."""
    try:
        import mlflow

        runs = mlflow.search_runs(
            experiment_names=[QUERY_EXPERIMENT],
            max_results=max_runs,
            order_by=["attributes.start_time DESC"],
        )
    except Exception as e:
        logger.warning(f"Could not read query runs from MLflow: {e}")
        return {"available": False}

    if runs.empty or "metrics.latency_ms" not in runs:
        return {"available": True, "n_queries": 0, "n_last_24h": 0, "recent": []}

    latencies = [float(x) for x in runs["metrics.latency_ms"].dropna()]
    starts = [t.to_pydatetime() for t in runs["start_time"]]
    cutoff = datetime.now(timezone.utc) - timedelta(hours=24)
    queries = runs["params.query"] if "params.query" in runs else [None] * len(runs)

    return {
        "available": True,
        "n_queries": len(runs),
        "capped": len(runs) >= max_runs,
        "n_last_24h": sum(1 for t in starts if t >= cutoff),
        "median_latency_ms": round(statistics.median(latencies), 1) if latencies else None,
        # nearest-rank percentile: the smallest latency >= 95% of all latencies
        "p95_latency_ms": round(sorted(latencies)[math.ceil(0.95 * len(latencies)) - 1], 1) if latencies else None,
        "recent": [
            {"query": q, "latency_ms": None if lat != lat else round(float(lat), 1), "time": t.isoformat()}
            for q, lat, t in list(zip(queries, runs["metrics.latency_ms"], starts))[:10]
        ],
    }


@protected_router.get("/stats")
def admin_stats():
    return {
        "index": _index_stats(),
        "corpus": _corpus_stats(),
        "last_update": _load_json(STATE_PATH, None),
        "queries": _query_stats(),
        "settings": {"embed_model": EMBED_MODEL, "chunk_size": CHUNK_SIZE, "chunk_overlap": CHUNK_OVERLAP},
    }


# ── Update job ────────────────────────────────────────────────────────────────


class UpdateRequest(BaseModel):
    days_back: int | None = Field(
        None, ge=1, le=3650, description="Look back this many days. Default: since the last update, or 30 days."
    )
    max_results: int = Field(500, ge=1, le=5000)
    fetch_full: bool = True
    include_europe_pmc: bool = False
    device: Literal["cpu", "cuda"] = "cpu"


_job: dict | None = None
_job_lock = threading.Lock()


class _JobLogHandler(logging.Handler):
    """Copies fetch/index log lines into the job so the UI can show progress."""

    def __init__(self, job: dict):
        super().__init__(level=logging.INFO)
        self.job = job

    def emit(self, record: logging.LogRecord) -> None:
        line = f"{datetime.now():%H:%M:%S} {record.levelname:<7} {record.getMessage()}"
        self.job["log"] = (self.job["log"] + [line])[-MAX_LOG_LINES:]


def _lookback_start(req: UpdateRequest) -> date:
    today = date.today()
    if req.days_back:
        return today - timedelta(days=req.days_back)
    state = _load_json(STATE_PATH, None)
    if state and state.get("finished_at"):
        # One day of overlap; papers we already have are skipped anyway.
        return datetime.fromisoformat(state["finished_at"]).date() - timedelta(days=1)
    return today - timedelta(days=DEFAULT_LOOKBACK_DAYS)


def _fetch_new_papers(job: dict, req: UpdateRequest, since: date, known_ids: set[str]) -> list[dict]:
    today = date.today()

    job["phase"] = "Searching PubMed"
    # edat = date the record was added to PubMed, so this finds papers new to PubMed.
    pmids = fetch.search_pubmed(
        fetch.PUBMED_QUERY,
        req.max_results,
        datetype="edat",
        mindate=f"{since:%Y/%m/%d}",
        maxdate=f"{today:%Y/%m/%d}",
    ) or []
    new_pmids = [p for p in pmids if p not in known_ids]
    job["result"]["n_found"] = len(pmids)
    logger.info(f"{len(new_pmids)} of {len(pmids)} PubMed hits are not in the corpus yet")

    new_papers: list[dict] = []
    if new_pmids:
        job["phase"] = "Fetching abstracts"
        new_papers = fetch.fetch_abstracts(new_pmids)
        if req.fetch_full:
            job["phase"] = "Fetching full text"
            new_papers = fetch.fetch_full_text(new_papers)

    if req.include_europe_pmc:
        job["phase"] = "Fetching Europe PMC"
        epmc = fetch.fetch_europe_pmc(
            query=f"({fetch.EUROPE_PMC_QUERY}) AND FIRST_PDATE:[{since:%Y-%m-%d} TO {today:%Y-%m-%d}]",
            max_results=req.max_results,
        )
        seen = known_ids | {p["pmid"] for p in new_papers}
        for paper in epmc:
            if paper["pmid"] not in seen:
                new_papers.append(paper)
                seen.add(paper["pmid"])

    return new_papers


def _index_new_papers(job: dict, req: UpdateRequest, all_papers: list[dict], new_ids: set[str]) -> int:
    job["phase"] = "Embedding and indexing"
    # Chunk the whole corpus so chunk IDs match a full `python -m src.index` run,
    # then embed only the chunks that belong to the new papers.
    texts, metadatas = index.build_chunks(all_papers, CHUNK_SIZE, CHUNK_OVERLAP)
    ids = index.chunk_ids(metadatas)
    keep = [i for i, meta in enumerate(metadatas) if meta["pmid"] in new_ids]

    collection = index.get_collection(EMBED_MODEL, reset=False, device=req.device)
    added = index.upsert_chunks(
        collection,
        [texts[i] for i in keep],
        [metadatas[i] for i in keep],
        ids=[ids[i] for i in keep],
    )
    job["result"]["total_chunks"] = collection.count()
    return added


def _log_to_mlflow(job: dict) -> None:
    """Log the update as an indexing run. Uses MlflowClient so it can't clash with /ask runs."""
    try:
        from mlflow.tracking import MlflowClient

        client = MlflowClient()
        experiment = client.get_experiment_by_name(index.MLFLOW_EXPERIMENT)
        exp_id = experiment.experiment_id if experiment else client.create_experiment(index.MLFLOW_EXPERIMENT)
        run = client.create_run(exp_id, tags={"mlflow.runName": f"admin-update-{job['id']}"})
        params = {**job["params"], "model_name": EMBED_MODEL, "chunk_size": CHUNK_SIZE,
                  "chunk_overlap": CHUNK_OVERLAP, "backend": "chromadb", "trigger": "admin"}
        for key, value in params.items():
            client.log_param(run.info.run_id, key, value)
        for key, value in job["result"].items():
            if value is not None:
                client.log_metric(run.info.run_id, key, value)
        client.set_terminated(run.info.run_id)
    except Exception as e:
        logger.warning(f"Could not log update to MLflow: {e}")


def _run_update(job: dict, req: UpdateRequest) -> None:
    handler = _JobLogHandler(job)
    watched = [logging.getLogger(name) for name in ("src.fetch", "src.index", __name__)]
    for log in watched:
        log.addHandler(handler)

    try:
        job["status"] = "running"
        if not os.getenv("ENTREZ_EMAIL"):
            logger.warning("ENTREZ_EMAIL is not set; NCBI asks for a contact email on every request")

        since = _lookback_start(req)
        job["params"]["since"] = since.isoformat()
        logger.info(f"Looking for papers added since {since}")

        papers = _load_json(PAPERS_PATH, [])
        new_papers = _fetch_new_papers(job, req, since, {p["pmid"] for p in papers})
        job["result"]["n_new_papers"] = len(new_papers)

        if new_papers:
            job["phase"] = "Saving corpus"
            papers.extend(new_papers)  # append, so existing chunk IDs stay the same
            _save_json_atomic(papers, PAPERS_PATH)
            logger.info(f"Corpus now has {len(papers)} papers")

            job["result"]["n_chunks_added"] = _index_new_papers(job, req, papers, {p["pmid"] for p in new_papers})
        else:
            logger.info("No new papers found; index unchanged")

        job["status"] = "succeeded"
        job["phase"] = "Done"
    except Exception as e:
        logger.exception("Update failed")
        job["status"] = "failed"
        job["error"] = str(e)
    finally:
        job["finished_at"] = datetime.now(timezone.utc).isoformat()
        if job["status"] == "succeeded":
            _save_json_atomic(
                {key: job[key] for key in ("id", "started_at", "finished_at", "params", "result")}, STATE_PATH
            )
            _log_to_mlflow(job)
        for log in watched:
            log.removeHandler(handler)


@protected_router.post("/update", status_code=202)
def start_update(req: UpdateRequest):
    global _job
    with _job_lock:
        if _job and _job["status"] in ("queued", "running"):
            raise HTTPException(409, "An update is already running")
        _job = {
            "id": uuid.uuid4().hex[:8],
            "status": "queued",
            "phase": "Starting",
            "started_at": datetime.now(timezone.utc).isoformat(),
            "finished_at": None,
            # All keys exist up front: the job thread only updates values, so
            # GET /admin/update can serialise the dict while the job runs.
            "params": {**req.model_dump(), "since": None},
            "result": {"n_found": 0, "n_new_papers": 0, "n_chunks_added": 0, "total_chunks": None},
            "error": None,
            "log": [],
        }
        threading.Thread(target=_run_update, args=(_job, req), daemon=True, name="admin-update").start()
        return _job


@protected_router.get("/update")
def update_status():
    return {"job": _job}


# app.main includes this one router; protected_router keeps auth on every route but login.
router = APIRouter()
router.include_router(public_router)
router.include_router(protected_router)
