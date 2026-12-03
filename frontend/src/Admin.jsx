import { useCallback, useEffect, useRef, useState } from "react";

// Admin page: index / corpus / query stats, and a form that fetches new papers
// and adds them to the ChromaDB index. Talks to the /admin/* API routes.
// Signing in (account from the admin secrets file on the server) returns a session
// token; only that token is kept in the browser, never the password.

const SESSION_KEY = "longread_rag_admin_session";
const POLL_MS = 2000;

// Theme colours (defined in index.css for light and dark).
const C = {
  surface: "var(--surface)",
  surface2: "var(--surface-2)",
  sunken: "var(--surface-sunken)",
  border: "var(--border)",
  text: "var(--text)",
  textMuted: "var(--text-muted)",
  textFaint: "var(--text-faint)",
  label: "var(--text-label)",
  accent: "var(--accent)", // marks: bars, buttons
  accentText: "var(--accent-text)", // accent for small text
  good: "var(--good)",
  bad: "var(--bad)",
  badSoft: "var(--bad-soft)",
  badBorder: "var(--bad-border)",
};
const MONO = "var(--font-mono)";
const SANS = "var(--font-sans)";

// Returns the stored session, or null if there is none or it has expired.
function loadSession() {
  try {
    const session = JSON.parse(localStorage.getItem(SESSION_KEY));
    if (session && new Date(session.expires_at) > new Date()) return session;
  } catch {
    // unreadable entry: treat as signed out
  }
  localStorage.removeItem(SESSION_KEY);
  return null;
}

async function adminFetch(apiUrl, token, path, options = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${apiUrl}${path}`, { ...options, headers });
  if (res.status === 204) return null;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.detail || `API error ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return body;
}

const codeStyle = {
  background: "var(--code-bg)",
  color: "var(--code-text)",
  padding: "1px 6px",
  borderRadius: 4,
  fontFamily: MONO,
  fontSize: "0.9em",
};

const fmt = (n) => (n == null ? "—" : Number(n).toLocaleString());

function timeAgo(iso) {
  if (!iso) return "never";
  const seconds = (Date.now() - new Date(iso).getTime()) / 1000;
  if (seconds < 60) return "just now";
  const units = [
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ];
  for (const [name, size] of units) {
    const n = Math.floor(seconds / size);
    if (n >= 1) return `${n} ${name}${n === 1 ? "" : "s"} ago`;
  }
  return "just now";
}

// ── Building blocks ──────────────────────────────────────────────────────────

function Panel({ title, action, children }) {
  return (
    <section
      style={{
        background: C.surface,
        border: `1px solid ${C.border}`,
        borderRadius: 10,
        padding: "18px 20px",
        marginBottom: 20,
        boxShadow: "var(--shadow)",
      }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: 14,
        }}>
        <h2
          style={{
            margin: 0,
            fontSize: 11,
            fontWeight: 500,
            color: C.accentText,
            fontFamily: MONO,
            letterSpacing: "0.08em",
          }}>
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function StatTile({ label, value, sub }) {
  return (
    <div
      style={{
        background: C.surface2,
        border: `1px solid ${C.border}`,
        borderRadius: 8,
        padding: "12px 14px",
        minWidth: 0,
      }}>
      <div style={{ fontSize: 11, color: C.label, fontFamily: MONO }}>
        {label}
      </div>
      <div
        style={{
          fontSize: 24,
          fontWeight: 500,
          color: C.text,
          margin: "4px 0 2px",
          fontVariantNumeric: "tabular-nums",
        }}>
        {value}
      </div>
      {sub && <div style={{ fontSize: 12, color: C.textFaint }}>{sub}</div>}
    </div>
  );
}

function TileRow({ children }) {
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
        gap: 10,
      }}>
      {children}
    </div>
  );
}

function Button({ children, primary, ...props }) {
  return (
    <button
      className={primary ? "submit-btn" : "admin-btn"}
      {...props}
      style={{
        background: primary ? C.accent : "transparent",
        color: primary ? "var(--on-accent)" : C.textMuted,
        border: primary ? "none" : `1px solid ${C.border}`,
        borderRadius: 7,
        padding: "7px 14px",
        fontSize: 13,
        fontWeight: 500,
        cursor: "pointer",
        fontFamily: SANS,
        transition: "background 0.15s",
        ...props.style,
      }}>
      {children}
    </button>
  );
}

// Papers per publication year: one series, so no legend; hover shows the value.
function YearChart({ byYear }) {
  const [hover, setHover] = useState(null);
  const years = Object.keys(byYear)
    .filter((y) => y !== "unknown")
    .map(Number);
  if (years.length === 0)
    return <div style={{ color: C.textFaint, fontSize: 13 }}>No data</div>;

  // Fill gaps so the x axis is evenly spaced in time.
  const min = Math.min(...years);
  const max = Math.max(...years);
  const data = [];
  for (let y = min; y <= max; y++) data.push([y, byYear[String(y)] || 0]);
  const peak = Math.max(...data.map(([, n]) => n));
  const labelEvery = Math.max(1, Math.ceil(data.length / 8));
  const unknown = byYear.unknown || 0;

  return (
    <div>
      <div style={{ position: "relative", paddingTop: 18 }}>
        <span
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            fontSize: 11,
            color: C.label,
            fontFamily: MONO,
          }}>
          {fmt(peak)}
        </span>
        <div
          role="list"
          aria-label="Papers per publication year"
          style={{
            display: "flex",
            alignItems: "flex-end",
            gap: 2,
            height: 140,
            borderTop: `1px dashed ${C.border}`,
            borderBottom: `1px solid ${C.border}`,
          }}>
          {data.map(([year, n]) => (
            <div
              key={year}
              role="listitem"
              aria-label={`${year}: ${n} papers`}
              onMouseEnter={() => setHover([year, n])}
              onMouseLeave={() => setHover(null)}
              style={{
                flex: 1,
                height: "100%",
                display: "flex",
                alignItems: "flex-end",
                cursor: "default",
              }}>
              <div
                style={{
                  width: "100%",
                  height: `${(n / peak) * 100}%`,
                  minHeight: n > 0 ? 2 : 0,
                  background: C.accent,
                  opacity: hover && hover[0] !== year ? 0.55 : 1,
                  borderRadius: "4px 4px 0 0",
                  transition: "height 0.6s ease, opacity 0.15s",
                }}
              />
            </div>
          ))}
        </div>
        {hover && (
          <div
            style={{
              position: "absolute",
              top: 0,
              right: 0,
              fontSize: 12,
              color: C.text,
              background: C.surface2,
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              padding: "2px 8px",
              fontFamily: MONO,
            }}>
            {hover[0]} · {fmt(hover[1])} papers
          </div>
        )}
      </div>
      <div style={{ display: "flex", gap: 2, marginTop: 6 }}>
        {data.map(([year], i) => (
          <span
            key={year}
            style={{
              flex: 1,
              fontSize: 10,
              color: C.label,
              fontFamily: MONO,
              textAlign: "center",
              overflow: "visible",
              whiteSpace: "nowrap",
            }}>
            {i % labelEvery === 0 || i === data.length - 1 ? year : ""}
          </span>
        ))}
      </div>
      <details style={{ marginTop: 10, fontSize: 12, color: C.textFaint }}>
        <summary style={{ cursor: "pointer" }}>
          View as table
          {unknown > 0 && ` · ${fmt(unknown)} papers with no year`}
        </summary>
        <table
          style={{
            marginTop: 8,
            borderCollapse: "collapse",
            fontFamily: MONO,
            color: C.textMuted,
          }}>
          <tbody>
            {data.map(([year, n]) => (
              <tr key={year}>
                <td style={{ padding: "1px 16px 1px 0" }}>{year}</td>
                <td style={{ textAlign: "right" }}>{fmt(n)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

// Papers per source: horizontal bars, each directly labelled with name and count.
function SourceBars({ bySource }) {
  const entries = Object.entries(bySource);
  if (entries.length === 0)
    return <div style={{ color: C.textFaint, fontSize: 13 }}>No data</div>;
  const peak = Math.max(...entries.map(([, n]) => n));
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {entries.map(([source, n]) => (
        <div key={source}>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              fontSize: 12,
              marginBottom: 4,
            }}>
            <span style={{ color: C.textMuted }}>{source}</span>
            <span style={{ color: C.text, fontFamily: MONO }}>{fmt(n)}</span>
          </div>
          <div style={{ height: 8, background: C.border, borderRadius: 4 }}>
            <div
              style={{
                width: `${(n / peak) * 100}%`,
                height: "100%",
                background: C.accent,
                borderRadius: 4,
                transition: "width 0.6s ease",
              }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

const STATUS = {
  queued: { icon: "◌", label: "Queued", color: C.textMuted },
  running: { icon: "◌", label: "Running", color: C.accentText },
  succeeded: { icon: "✓", label: "Succeeded", color: C.good },
  failed: { icon: "✕", label: "Failed", color: C.bad },
};

function JobStatus({ job }) {
  const logRef = useRef(null);
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [job.log.length]);

  const s = STATUS[job.status] || STATUS.queued;
  const active = job.status === "queued" || job.status === "running";
  const r = job.result;

  return (
    <div style={{ marginTop: 18 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          marginBottom: 10,
          flexWrap: "wrap",
        }}>
        <span
          style={{
            color: s.color,
            fontSize: 13,
            fontWeight: 500,
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
          }}>
          <span
            aria-hidden="true"
            style={{
              display: "inline-block",
              animation: active ? "spin 1.2s linear infinite" : "none",
            }}>
            {s.icon}
          </span>
          {s.label}
        </span>
        <span style={{ color: C.textMuted, fontSize: 13 }}>
          {active ? job.phase : `finished ${timeAgo(job.finished_at)}`}
        </span>
        <span
          style={{
            color: C.label,
            fontSize: 12,
            fontFamily: MONO,
            marginLeft: "auto",
          }}>
          job {job.id}
          {job.params.since && ` · since ${job.params.since}`}
        </span>
      </div>

      {job.error && (
        <div
          style={{
            background: C.badSoft,
            border: `1px solid ${C.badBorder}`,
            borderRadius: 8,
            padding: "10px 12px",
            color: C.bad,
            fontSize: 13,
            fontFamily: MONO,
            marginBottom: 10,
          }}>
          {job.error}
        </div>
      )}

      <div style={{ marginBottom: 10 }}>
        <TileRow>
          <StatTile label="PubMed hits" value={fmt(r.n_found)} />
          <StatTile label="New papers" value={fmt(r.n_new_papers)} />
          <StatTile label="Chunks added" value={fmt(r.n_chunks_added)} />
        </TileRow>
      </div>

      <pre
        ref={logRef}
        style={{
          margin: 0,
          maxHeight: 220,
          overflow: "auto",
          background: C.sunken,
          border: `1px solid ${C.border}`,
          borderRadius: 8,
          padding: "10px 12px",
          fontSize: 11.5,
          lineHeight: 1.6,
          color: C.textMuted,
          fontFamily: MONO,
          whiteSpace: "pre-wrap",
        }}>
        {job.log.length ? job.log.join("\n") : "Waiting for output…"}
      </pre>
    </div>
  );
}

function UpdatePanel({ job, lastUpdate, onStart, starting }) {
  const [daysBack, setDaysBack] = useState("");
  const [maxResults, setMaxResults] = useState(500);
  const [fetchFull, setFetchFull] = useState(true);
  const [europePmc, setEuropePmc] = useState(false);
  const [device, setDevice] = useState("cpu");
  const running = job && (job.status === "queued" || job.status === "running");

  const inputStyle = {
    background: C.sunken,
    border: `1px solid ${C.border}`,
    borderRadius: 6,
    color: C.text,
    padding: "6px 10px",
    fontSize: 13,
    fontFamily: SANS,
    width: "100%",
  };
  const labelStyle = {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    fontSize: 12,
    color: C.textMuted,
  };
  const checkStyle = {
    display: "flex",
    alignItems: "center",
    gap: 8,
    fontSize: 13,
    color: C.textMuted,
    cursor: "pointer",
  };

  const submit = (e) => {
    e.preventDefault();
    onStart({
      days_back: daysBack === "" ? null : Number(daysBack),
      max_results: Number(maxResults),
      fetch_full: fetchFull,
      include_europe_pmc: europePmc,
      device,
    });
  };

  return (
    <Panel title="UPDATE CORPUS">
      <p
        style={{
          margin: "0 0 14px",
          fontSize: 13,
          color: C.textFaint,
          lineHeight: 1.6,
        }}>
        Searches PubMed for papers added in the look-back window, skips ones
        already in the corpus, appends the rest to{" "}
        <code style={codeStyle}>papers.json</code> and embeds only the new
        papers into ChromaDB.
      </p>
      <form onSubmit={submit}>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
            gap: 12,
            marginBottom: 12,
          }}>
          <label style={labelStyle}>
            Look back (days)
            <input
              type="number"
              min={1}
              max={3650}
              value={daysBack}
              onChange={(e) => setDaysBack(e.target.value)}
              placeholder={lastUpdate ? "since last update" : "30"}
              style={inputStyle}
            />
          </label>
          <label style={labelStyle}>
            Max PubMed results
            <input
              type="number"
              min={1}
              max={5000}
              required
              value={maxResults}
              onChange={(e) => setMaxResults(e.target.value)}
              style={inputStyle}
            />
          </label>
          <label style={labelStyle}>
            Embedding device
            <select
              value={device}
              onChange={(e) => setDevice(e.target.value)}
              style={inputStyle}>
              <option value="cpu">cpu</option>
              <option value="cuda">cuda</option>
            </select>
          </label>
        </div>
        <div
          style={{
            display: "flex",
            gap: 20,
            alignItems: "center",
            flexWrap: "wrap",
          }}>
          <label style={checkStyle}>
            <input
              type="checkbox"
              checked={fetchFull}
              onChange={(e) => setFetchFull(e.target.checked)}
            />
            Full text from PMC
          </label>
          <label style={checkStyle}>
            <input
              type="checkbox"
              checked={europePmc}
              onChange={(e) => setEuropePmc(e.target.checked)}
            />
            Include Europe PMC
          </label>
          <Button
            primary
            type="submit"
            disabled={running || starting}
            style={{ marginLeft: "auto" }}>
            {running ? "Update running…" : "Fetch & index new papers"}
          </Button>
        </div>
      </form>
      {job && <JobStatus job={job} />}
    </Panel>
  );
}

function Login({ onSubmit, error, busy }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const inputStyle = {
    background: C.sunken,
    border: `1px solid ${C.border}`,
    borderRadius: 7,
    color: C.text,
    padding: "8px 12px",
    fontSize: 14,
    fontFamily: SANS,
    width: "100%",
  };
  const labelStyle = {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    fontSize: 12,
    color: C.textMuted,
  };
  return (
    <Panel title="ADMIN SIGN-IN">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(username.trim(), password);
        }}
        style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <label style={labelStyle}>
          Username
          <input
            autoFocus
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            style={inputStyle}
          />
        </label>
        <label style={labelStyle}>
          Password
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            style={inputStyle}
          />
        </label>
        <Button
          primary
          type="submit"
          disabled={busy || !username.trim() || !password}
          style={{ alignSelf: "flex-end" }}>
          {busy ? "Signing in…" : "Sign in"}
        </Button>
      </form>
      {error && (
        <div style={{ color: C.bad, fontSize: 13, marginTop: 10 }}>{error}</div>
      )}
    </Panel>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────

export default function Admin({ apiUrl }) {
  const [session, setSession] = useState(loadSession);
  const token = session?.token;
  const [signingIn, setSigningIn] = useState(false);
  const [stats, setStats] = useState(null);
  const [job, setJob] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState(false);

  const call = useCallback(
    (path, options) => adminFetch(apiUrl, token, path, options),
    [apiUrl, token],
  );

  const handleError = useCallback(
    (e) => {
      if (e.status === 401) {
        localStorage.removeItem(SESSION_KEY);
        setSession(null);
        setStats(null);
        setJob(null);
        setError("Your session has expired. Please sign in again.");
      } else if (e.message.includes("fetch")) {
        setError(`Cannot reach the API at ${apiUrl}.`);
      } else {
        setError(e.message);
      }
    },
    [apiUrl],
  );

  const loadStats = useCallback(async () => {
    setLoading(true);
    try {
      const [s, j] = await Promise.all([
        call("/admin/stats"),
        call("/admin/update"),
      ]);
      setStats(s);
      setJob(j.job);
      setError(null);
    } catch (e) {
      handleError(e);
    } finally {
      setLoading(false);
    }
  }, [call, handleError]);

  useEffect(() => {
    if (token) loadStats();
  }, [token, loadStats]);

  // Poll the job while it runs; refresh the stats once it finishes.
  const jobActive =
    job && (job.status === "queued" || job.status === "running");
  useEffect(() => {
    if (!jobActive) return;
    const timer = setInterval(async () => {
      try {
        const { job: latest } = await call("/admin/update");
        setJob(latest);
        if (latest && latest.status !== "queued" && latest.status !== "running")
          loadStats();
      } catch (e) {
        handleError(e);
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [jobActive, call, loadStats, handleError]);

  const startUpdate = async (params) => {
    setStarting(true);
    try {
      setJob(
        await call("/admin/update", {
          method: "POST",
          body: JSON.stringify(params),
        }),
      );
      setError(null);
    } catch (e) {
      handleError(e);
    } finally {
      setStarting(false);
    }
  };

  const signIn = async (username, password) => {
    setSigningIn(true);
    try {
      const newSession = await adminFetch(apiUrl, null, "/admin/login", {
        method: "POST",
        body: JSON.stringify({ username, password }),
      });
      localStorage.setItem(SESSION_KEY, JSON.stringify(newSession));
      setError(null);
      setSession(newSession);
    } catch (e) {
      setError(
        e.message.includes("fetch")
          ? `Cannot reach the API at ${apiUrl}.`
          : e.message,
      );
    } finally {
      setSigningIn(false);
    }
  };

  const signOut = async () => {
    // End the session on the server too; sign out locally even if that fails.
    await call("/admin/logout", { method: "POST" }).catch(() => {});
    localStorage.removeItem(SESSION_KEY);
    setSession(null);
    setStats(null);
    setJob(null);
    setError(null);
  };

  const containerStyle = {
    maxWidth: 960,
    margin: "0 auto",
    padding: "32px 24px 0",
    animation: "fadeIn 0.4s ease",
  };

  if (!token)
    return (
      <div style={{ ...containerStyle, maxWidth: 560 }}>
        <Login onSubmit={signIn} error={error} busy={signingIn} />
      </div>
    );

  const idx = stats?.index;
  const corpus = stats?.corpus;
  const q = stats?.queries;
  const fullPct =
    idx && idx.n_papers
      ? Math.round((idx.n_full_text / idx.n_papers) * 100)
      : 0;

  return (
    <div style={containerStyle}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 20,
        }}>
        <h1 style={{ margin: 0, fontSize: 18, fontWeight: 600, color: C.text }}>
          Admin
        </h1>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span style={{ fontSize: 12, color: C.label, fontFamily: MONO }}>
            signed in as {session.username}
          </span>
          <Button onClick={loadStats} disabled={loading}>
            {loading ? "Refreshing…" : "Refresh"}
          </Button>
          <Button onClick={signOut}>Sign out</Button>
        </div>
      </div>

      {error && (
        <div
          style={{
            background: C.badSoft,
            border: `1px solid ${C.badBorder}`,
            borderRadius: 8,
            padding: 14,
            color: C.bad,
            fontSize: 13,
            fontFamily: MONO,
            marginBottom: 20,
          }}>
          {error}
        </div>
      )}

      {stats && (
        <>
          <Panel title="INDEX">
            {!idx.ready && (
              <div style={{ color: C.bad, fontSize: 13, marginBottom: 12 }}>
                ✕ No ChromaDB collection yet. Run an update below, or{" "}
                <code style={codeStyle}>python -m src.index</code>.
              </div>
            )}
            <TileRow>
              <StatTile label="Papers indexed" value={fmt(idx.n_papers)} />
              <StatTile label="Chunks" value={fmt(idx.n_chunks)} />
              <StatTile
                label="Full text"
                value={fmt(idx.n_full_text)}
                sub={`${fullPct}% of papers`}
              />
              <StatTile
                label="Papers in corpus"
                value={fmt(corpus.n_papers)}
                sub={
                  corpus.n_papers !== idx.n_papers
                    ? `${fmt(Math.abs(corpus.n_papers - idx.n_papers))} differ from index`
                    : "matches index"
                }
              />
              <StatTile
                label="Last update"
                value={timeAgo(stats.last_update?.finished_at)}
                sub={
                  stats.last_update
                    ? `+${fmt(stats.last_update.result.n_new_papers)} papers`
                    : "no admin update yet"
                }
              />
            </TileRow>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
                gap: 28,
                marginTop: 22,
              }}>
              <div>
                <h3 style={subheading}>Papers by publication year</h3>
                <YearChart byYear={idx.by_year} />
              </div>
              <div>
                <h3 style={subheading}>Papers by source</h3>
                <SourceBars bySource={idx.by_source} />
              </div>
            </div>
            <div
              style={{
                marginTop: 18,
                fontSize: 11,
                color: C.label,
                fontFamily: MONO,
              }}>
              {stats.settings.embed_model} · chunk {stats.settings.chunk_size}/
              {stats.settings.chunk_overlap}
            </div>
          </Panel>

          <Panel title="QUERIES">
            {!q.available ? (
              <div style={{ color: C.textFaint, fontSize: 13 }}>
                Query stats unavailable — could not read the MLflow tracking
                store.
              </div>
            ) : (
              <>
                <TileRow>
                  <StatTile
                    label="Queries logged"
                    value={`${fmt(q.n_queries)}${q.capped ? "+" : ""}`}
                  />
                  <StatTile label="Last 24 hours" value={fmt(q.n_last_24h)} />
                  <StatTile
                    label="Median latency"
                    value={
                      q.median_latency_ms == null
                        ? "—"
                        : `${fmt(Math.round(q.median_latency_ms))} ms`
                    }
                  />
                  <StatTile
                    label="p95 latency"
                    value={
                      q.p95_latency_ms == null
                        ? "—"
                        : `${fmt(Math.round(q.p95_latency_ms))} ms`
                    }
                  />
                </TileRow>
                {q.recent.length > 0 && (
                  <>
                    <h3 style={{ ...subheading, marginTop: 20 }}>
                      Recent queries
                    </h3>
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 2,
                      }}>
                      {q.recent.map((r, i) => (
                        <div
                          key={i}
                          style={{
                            display: "flex",
                            gap: 12,
                            fontSize: 13,
                            padding: "6px 0",
                            borderBottom: `1px solid ${C.border}`,
                          }}>
                          <span
                            style={{
                              flex: 1,
                              color: C.textMuted,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                            title={r.query}>
                            {r.query || "—"}
                          </span>
                          <span
                            style={{
                              color: C.label,
                              fontFamily: MONO,
                              fontSize: 12,
                            }}>
                            {r.latency_ms == null
                              ? ""
                              : `${fmt(Math.round(r.latency_ms))} ms · `}
                            {timeAgo(r.time)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </>
            )}
          </Panel>

          <UpdatePanel
            job={job}
            lastUpdate={stats.last_update}
            onStart={startUpdate}
            starting={starting}
          />
        </>
      )}

      {!stats && loading && (
        <div style={{ color: C.label, fontFamily: MONO, fontSize: 13 }}>
          loading stats…
        </div>
      )}
    </div>
  );
}

const subheading = {
  margin: "0 0 12px",
  fontSize: 12,
  fontWeight: 500,
  color: C.textMuted,
};
