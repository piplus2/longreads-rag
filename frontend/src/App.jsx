import { useState, useRef, useEffect } from "react";
import ReactMarkdown from "react-markdown";
import Admin from "./Admin.jsx";
import { useTheme } from "./theme.js";

// Where the API lives. Set VITE_API_URL when building, e.g. "/api" when a
// reverse proxy serves the frontend and the API from the same domain.
const API_URL = import.meta.env.VITE_API_URL || "http://localhost:8000";

// ── Mock data for demo mode (when API isn't running) ─────────────────────────
const MOCK_RESPONSE = {
  query:
    "How does PacBio HiFi compare to Nanopore for structural variant detection?",
  answer:
    "Based on the retrieved literature, PacBio HiFi and Oxford Nanopore offer complementary strengths for structural variant (SV) detection. HiFi reads achieve base-level accuracy above 99.9%, making them well-suited for precise breakpoint resolution [1][3]. Nanopore sequencing, while historically less accurate per base, produces ultra-long reads exceeding 100 kb that are particularly powerful for resolving complex repeat regions and segmental duplications [2]. Recent benchmarking studies suggest that ensemble approaches combining both technologies yield the highest SV recall, especially for inversions and complex rearrangements [4]. For routine clinical SV analysis, HiFi is currently preferred due to its lower error rate, whereas Nanopore is favoured for centromeric and telomeric regions where read length dominates [5].",
  latency_ms: 1342.5,
  sources: [
    {
      pmid: "38291847",
      title:
        "Benchmarking long-read sequencing for structural variant detection in clinical genomics",
      year: "2024",
      authors: "Li H, Feng X, Chu C",
      score: 0.912,
      has_full: true,
    },
    {
      pmid: "37105621",
      title:
        "Ultra-long Oxford Nanopore reads resolve complex structural variants in repeat-rich regions",
      year: "2023",
      authors: "Jain M, Koren S, Miga K",
      score: 0.887,
      has_full: true,
    },
    {
      pmid: "36941834",
      title:
        "HiFi sequencing accuracy enables direct haplotype-resolved assembly of diploid genomes",
      year: "2023",
      authors: "Wenger A, Peluso P, Rowell W",
      score: 0.864,
      has_full: false,
    },
    {
      pmid: "37842109",
      title:
        "Ensemble long-read SV calling improves sensitivity in population-scale genomics",
      year: "2023",
      authors: "Sedlazeck F, Lee H, Darby C",
      score: 0.841,
      has_full: true,
    },
    {
      pmid: "38012745",
      title:
        "Nanopore sequencing of centromeric repeats reveals structural dynamics in cancer",
      year: "2024",
      authors: "Miga K, Koren S, Phillippy A",
      score: 0.798,
      has_full: false,
    },
  ],
};

const EXAMPLE_QUERIES = [
  "What are the main error profiles of Oxford Nanopore reads?",
  "How is long-read sequencing used for cancer genome analysis?",
  "What are the advantages of PacBio HiFi for genome assembly?",
  "How do long reads improve structural variant detection?",
  "What tools are used for long-read RNA sequencing analysis?",
];

// ── Components ────────────────────────────────────────────────────────────────

function ScoreBar({ score }) {
  const pct = Math.round(score * 100);
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
      <div
        style={{
          flex: 1,
          height: 4,
          background: "var(--border)",
          borderRadius: 2,
          overflow: "hidden",
        }}>
        <div
          style={{
            width: `${pct}%`,
            height: "100%",
            background: "var(--accent)",
            borderRadius: 2,
            transition: "width 0.8s ease",
          }}
        />
      </div>
      <span
        style={{
          fontFamily: "var(--font-mono)",
          fontSize: 11,
          color: "var(--text-muted)",
          minWidth: 36,
        }}>
        {score.toFixed(3)}
      </span>
    </div>
  );
}

function SourceCard({ source, index, visible }) {
  return (
    <div
      style={{
        background: "var(--surface)",
        border: "1px solid var(--border)",
        borderRadius: 8,
        padding: "14px 16px",
        boxShadow: "var(--shadow)",
        opacity: visible ? 1 : 0,
        transform: visible ? "translateY(0)" : "translateY(12px)",
        transition: `opacity 0.4s ease ${index * 0.08}s, transform 0.4s ease ${index * 0.08}s`,
      }}>
      <div
        style={{
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: 12,
          marginBottom: 8,
        }}>
        <span
          style={{
            background: "var(--accent-soft)",
            color: "var(--accent-text)",
            fontFamily: "var(--font-mono)",
            fontSize: 11,
            padding: "2px 8px",
            borderRadius: 4,
            whiteSpace: "nowrap",
            flexShrink: 0,
          }}>
          [{index + 1}] PMID:{source.pmid}
        </span>
        <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
          <span
            style={{
              fontSize: 11,
              padding: "2px 7px",
              borderRadius: 4,
              background: source.has_full
                ? "var(--good-soft)"
                : "var(--surface-2)",
              color: source.has_full ? "var(--good)" : "var(--text-faint)",
            }}>
            {source.has_full ? "full text" : "abstract"}
          </span>
          <span
            style={{
              fontSize: 11,
              color: "var(--text-faint)",
              padding: "2px 0",
            }}>
            {source.year}
          </span>
        </div>
      </div>
      <p
        style={{
          margin: "0 0 8px",
          color: "var(--text)",
          fontFamily: "var(--font-serif)",
          fontSize: 15,
          lineHeight: 1.45,
          fontWeight: 500,
        }}>
        {source.title}
      </p>
      <p
        style={{
          margin: "0 0 10px",
          color: "var(--text-faint)",
          fontSize: 12,
        }}>
        {source.authors}
      </p>
      <ScoreBar score={source.score} />
    </div>
  );
}

function AnswerBlock({ text, visible }) {
  // Highlight citation markers like [1], [2]
  const parts = text.split(/(\[\d+\])/g);
  return (
    <div
      style={{
        opacity: visible ? 1 : 0,
        transform: visible ? "translateY(0)" : "translateY(8px)",
        transition: "opacity 0.5s ease, transform 0.5s ease",
        lineHeight: 1.75,
        color: "var(--text-2)",
        fontFamily: "var(--font-serif)",
        fontSize: 16.5,
      }}>
      <ReactMarkdown
        components={{
          p: ({ children }) => (
            <p
              style={{
                margin: "0 0 12px",
                color: "var(--text-2)",
                lineHeight: 1.75,
              }}>
              {children}
            </p>
          ),
          strong: ({ children }) => (
            <strong style={{ color: "var(--text)", fontWeight: 600 }}>
              {children}
            </strong>
          ),
          ul: ({ children }) => (
            <ul style={{ margin: "8px 0 12px", paddingLeft: 20 }}>
              {children}
            </ul>
          ),
          ol: ({ children }) => (
            <ol style={{ margin: "8px 0 12px", paddingLeft: 20 }}>
              {children}
            </ol>
          ),
          li: ({ children }) => (
            <li
              style={{
                color: "var(--text-2)",
                marginBottom: 4,
                lineHeight: 1.65,
              }}>
              {children}
            </li>
          ),
          code: ({ children }) => (
            <code
              style={{
                background: "var(--code-bg)",
                color: "var(--code-text)",
                padding: "1px 6px",
                borderRadius: 4,
                fontFamily: "var(--font-mono)",
                fontSize: 13,
              }}>
              {children}
            </code>
          ),
        }}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

// Then in the Spinner component show position
function Spinner({ position }) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 20,
        padding: "40px 0",
      }}>
      <div
        style={{
          width: 36,
          height: 36,
          border: "3px solid var(--border)",
          borderTop: "3px solid var(--accent)",
          borderRadius: "50%",
          animation: "spin 0.8s linear infinite",
        }}
      />
      <span
        style={{
          color: "var(--text-label)",
          fontSize: 13,
          fontFamily: "var(--font-mono)",
        }}>
        {position > 0
          ? `${position} quer${position === 1 ? "y" : "ies"} ahead of yours…`
          : "retrieving · embedding · generating"}
      </span>
    </div>
  );
}

// Logo: four sequencing reads stacked like a pileup, one per nucleotide colour.
function Logo() {
  const reads = [
    ["--nt-a", 3, 14],
    ["--nt-c", 7, 13],
    ["--nt-g", 2, 10],
    ["--nt-t", 9, 12],
  ];
  return (
    <div
      aria-hidden="true"
      style={{
        width: 34,
        height: 34,
        background: "var(--surface)",
        border: "1px solid var(--border)",
        borderRadius: 8,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        boxShadow: "var(--shadow)",
      }}>
      <svg width="22" height="22" viewBox="0 0 22 22">
        {reads.map(([color, x, w], i) => (
          <line
            key={color}
            x1={x}
            x2={x + w}
            y1={4 + i * 4.7}
            y2={4 + i * 4.7}
            strokeWidth="2.6"
            strokeLinecap="round"
            style={{ stroke: `var(${color})` }}
          />
        ))}
      </svg>
    </div>
  );
}

// Decorative strip under the header: the pUC19 cloning site, coloured by base.
const READ =
  "GAATTCGAGCTCGGTACCCGGGGATCCTCTAGAGTCGACCTGCAGGCATGCAAGCTTGGCACTGGCCGTCGTTTTACAACGTCGTGACTGGGAAAACCCTGGCG".split(
    "",
  );
const BASE_COLOR = { A: "--nt-a", C: "--nt-c", G: "--nt-g", T: "--nt-t" };

function ReadStrip() {
  return (
    <svg
      aria-hidden="true"
      width="100%"
      height="3"
      viewBox={`0 0 ${READ.length} 1`}
      preserveAspectRatio="none"
      style={{ display: "block", opacity: 0.85 }}>
      {READ.map((base, i) => (
        <rect
          key={i}
          x={i}
          width="0.86"
          height="1"
          style={{ fill: `var(${BASE_COLOR[base]})` }}
        />
      ))}
    </svg>
  );
}

const SunIcon = () => (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    aria-hidden="true">
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
  </svg>
);

const MoonIcon = () => (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true">
    <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" />
  </svg>
);

function ThemeSwitch({ theme, onChange }) {
  const option = (value, label, Icon) => {
    const active = theme === value;
    return (
      <button
        type="button"
        aria-pressed={active}
        aria-label={`${label} theme`}
        title={`${label} theme`}
        onClick={() => onChange(value)}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: 30,
          height: 24,
          border: "none",
          borderRadius: 6,
          cursor: "pointer",
          background: active ? "var(--surface)" : "transparent",
          color: active ? "var(--accent-text)" : "var(--text-label)",
          boxShadow: active ? "var(--shadow)" : "none",
        }}>
        <Icon />
      </button>
    );
  };
  return (
    <div
      role="group"
      aria-label="Colour theme"
      className="theme-switch"
      style={{
        display: "flex",
        gap: 2,
        padding: 2,
        background: "var(--surface-2)",
        border: "1px solid var(--border)",
        borderRadius: 8,
      }}>
      {option("light", "Light", SunIcon)}
      {option("dark", "Dark", MoonIcon)}
    </div>
  );
}

// ── Main App ──────────────────────────────────────────────────────────────────

export default function App() {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [demoMode, setDemoMode] = useState(false);
  const [sourcesVisible, setSourcesVisible] = useState(false);
  const [answerVisible, setAnswerVisible] = useState(false);
  const textareaRef = useRef(null);
  const [queuePosition, setQueuePosition] = useState(null);
  const [theme, setTheme] = useTheme();
  const [view, setView] = useState(() =>
    window.location.hash === "#admin" ? "admin" : "search",
  );

  // The admin page lives at #admin so it can be bookmarked.
  useEffect(() => {
    const onHashChange = () =>
      setView(window.location.hash === "#admin" ? "admin" : "search");
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // Poll queue status while loading
  useEffect(() => {
    if (!loading) {
      setQueuePosition(null);
      return;
    }
    const interval = setInterval(async () => {
      try {
        const res = await fetch(`${API_URL}/queue`);
        const data = await res.json();
        setQueuePosition(data.queued);
      } catch {}
    }, 3000);
    return () => clearInterval(interval);
  }, [loading]);

  useEffect(() => {
    if (result) {
      setTimeout(() => setAnswerVisible(true), 100);
      setTimeout(() => setSourcesVisible(true), 400);
    } else {
      setAnswerVisible(false);
      setSourcesVisible(false);
    }
  }, [result]);

  const submit = async (q = query) => {
    if (!q.trim()) return;
    setLoading(true);
    setError(null);
    setResult(null);

    if (demoMode) {
      await new Promise((r) => setTimeout(r, 1800));
      setResult({ ...MOCK_RESPONSE, query: q });
      setLoading(false);
      return;
    }

    try {
      const res = await fetch(`${API_URL}/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: q, top_k: 5 }),
      });
      if (!res.ok) throw new Error(`API error ${res.status}`);
      setResult(await res.json());
    } catch (e) {
      setError(
        e.message.includes("fetch")
          ? `Cannot reach the API at ${API_URL}. Enable Demo Mode to preview, or start the server with: uvicorn app.main:app --reload`
          : e.message,
      );
    } finally {
      setLoading(false);
    }
  };

  const handleKey = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <div
      style={{
        minHeight: "100vh",
        color: "var(--text)",
        padding: "0 0 60px",
      }}>
      {/* Header */}
      <header
        style={{
          position: "sticky",
          top: 0,
          zIndex: 10,
          background: "var(--header-bg)",
          backdropFilter: "blur(10px)",
          transition: "var(--theme-fade)",
        }}>
        <div
          style={{
            padding: "18px 40px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <Logo />
            <div>
              <div
                style={{
                  fontFamily: "var(--font-serif)",
                  fontWeight: 600,
                  fontSize: 17,
                  letterSpacing: "-0.01em",
                }}>
                LongRead
                <span
                  style={{
                    color: "var(--accent-text)",
                    fontFamily: "var(--font-mono)",
                    fontWeight: 500,
                    fontSize: 14,
                    marginLeft: 2,
                  }}>
                  RAG
                </span>
              </div>
              <div
                style={{
                  fontSize: 11,
                  color: "var(--text-label)",
                  fontFamily: "var(--font-mono)",
                }}>
                ~3,000 papers · PubMed/PMC
              </div>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
            {view === "search" && (
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  cursor: "pointer",
                  userSelect: "none",
                }}>
                <span
                  style={{
                    fontSize: 12,
                    color: "var(--text-label)",
                    fontFamily: "var(--font-mono)",
                  }}>
                  demo mode
                </span>
                <div
                  onClick={() => setDemoMode((d) => !d)}
                  style={{
                    width: 36,
                    height: 20,
                    background: demoMode
                      ? "var(--accent)"
                      : "var(--border-strong)",
                    borderRadius: 10,
                    position: "relative",
                    transition: "background 0.2s",
                    cursor: "pointer",
                  }}>
                  <div
                    style={{
                      position: "absolute",
                      top: 2,
                      left: demoMode ? 18 : 2,
                      width: 16,
                      height: 16,
                      background: "var(--surface)",
                      borderRadius: 8,
                      transition: "left 0.2s",
                    }}
                  />
                </div>
              </label>
            )}
            <a
              href={view === "admin" ? "#" : "#admin"}
              className="admin-btn"
              style={{
                fontSize: 12,
                color: "var(--text-muted)",
                fontFamily: "var(--font-mono)",
                textDecoration: "none",
                border: "1px solid var(--border)",
                borderRadius: 6,
                padding: "4px 10px",
              }}>
              {view === "admin" ? "← search" : "admin"}
            </a>
            <ThemeSwitch theme={theme} onChange={setTheme} />
          </div>
        </div>
        <ReadStrip />
      </header>

      {view === "admin" ? (
        <Admin apiUrl={API_URL} />
      ) : (
        <div
          style={{ maxWidth: 760, margin: "0 auto", padding: "40px 24px 0" }}>
          {/* Query box */}
          <div
            className="query-box"
            style={{
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: 12,
              padding: 16,
              marginBottom: 16,
              animation: "fadeIn 0.4s ease",
              boxShadow: "var(--shadow)",
              transition: "var(--theme-fade)",
            }}>
            <textarea
              ref={textareaRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKey}
              placeholder="Ask a question about long-read sequencing literature…"
              rows={3}
              style={{
                width: "100%",
                background: "transparent",
                border: "none",
                color: "var(--text)",
                fontSize: 15,
                resize: "none",
                fontFamily: "var(--font-sans)",
                lineHeight: 1.6,
                marginBottom: 12,
              }}
            />
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}>
              <span
                style={{
                  fontSize: 11,
                  color: "var(--text-hint)",
                  fontFamily: "var(--font-mono)",
                }}>
                ↵ enter to submit · shift+↵ newline
              </span>
              <button
                className="submit-btn"
                onClick={() => submit()}
                disabled={loading || !query.trim()}
                style={{
                  background: "var(--accent)",
                  color: "var(--on-accent)",
                  border: "none",
                  borderRadius: 7,
                  padding: "8px 20px",
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: "pointer",
                  transition: "background 0.15s",
                  fontFamily: "var(--font-sans)",
                }}>
                {loading ? "Searching…" : "Ask"}
              </button>
            </div>
          </div>

          {/* Example queries */}
          {!result && !loading && (
            <div style={{ marginBottom: 32 }}>
              <div
                style={{
                  fontSize: 11,
                  color: "var(--text-label)",
                  fontFamily: "var(--font-mono)",
                  marginBottom: 10,
                  letterSpacing: "0.08em",
                }}>
                EXAMPLE QUERIES
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {EXAMPLE_QUERIES.map((q, i) => (
                  <button
                    key={i}
                    className="example-btn"
                    onClick={() => {
                      setQuery(q);
                      submit(q);
                    }}
                    style={{
                      background: "var(--surface-2)",
                      border: "1px solid var(--border)",
                      borderRadius: 7,
                      padding: "10px 14px",
                      color: "var(--text-muted)",
                      fontSize: 13,
                      textAlign: "left",
                      cursor: "pointer",
                      transition: "all 0.15s",
                      fontFamily: "var(--font-sans)",
                    }}>
                    {q}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Loading */}
          {loading && <Spinner />}

          {/* Error */}
          {error && (
            <div
              style={{
                background: "var(--bad-soft)",
                border: "1px solid var(--bad-border)",
                borderRadius: 8,
                padding: 16,
                color: "var(--bad)",
                fontSize: 13,
                fontFamily: "var(--font-mono)",
                lineHeight: 1.6,
              }}>
              {error}
            </div>
          )}

          {/* Results */}
          {result && (
            <div>
              {/* Query echo */}
              <div
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: 12,
                  color: "var(--text-muted)",
                  marginBottom: 20,
                  padding: "8px 12px",
                  background: "var(--surface-2)",
                  borderRadius: 6,
                  borderLeft: "3px solid var(--accent)",
                }}>
                query: {result.query}
                <span style={{ float: "right", color: "var(--text-label)" }}>
                  {result.latency_ms}ms
                </span>
              </div>

              {/* Answer */}
              <div
                style={{
                  background: "var(--surface)",
                  border: "1px solid var(--border)",
                  borderRadius: 10,
                  padding: "22px 26px",
                  marginBottom: 24,
                  boxShadow: "var(--shadow)",
                }}>
                <div
                  style={{
                    fontSize: 11,
                    color: "var(--accent-text)",
                    fontFamily: "var(--font-mono)",
                    marginBottom: 14,
                    letterSpacing: "0.08em",
                  }}>
                  ANSWER
                </div>
                <AnswerBlock text={result.answer} visible={answerVisible} />
              </div>

              {/* Sources */}
              <div>
                <div
                  style={{
                    fontSize: 11,
                    color: "var(--text-label)",
                    fontFamily: "var(--font-mono)",
                    marginBottom: 12,
                    letterSpacing: "0.08em",
                  }}>
                  SOURCES — {result.sources.length} retrieved
                </div>
                <div
                  style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {result.sources.map((s, i) => (
                    <SourceCard
                      key={s.pmid}
                      source={s}
                      index={i}
                      visible={sourcesVisible}
                    />
                  ))}
                </div>
              </div>

              {/* New query */}
              <button
                className="ghost-btn"
                onClick={() => {
                  setResult(null);
                  setQuery("");
                  setTimeout(() => textareaRef.current?.focus(), 100);
                }}
                style={{
                  marginTop: 28,
                  background: "transparent",
                  border: "1px solid var(--border)",
                  borderRadius: 7,
                  padding: "9px 18px",
                  color: "var(--text-muted)",
                  fontSize: 13,
                  cursor: "pointer",
                  fontFamily: "var(--font-sans)",
                  transition: "all 0.15s",
                }}>
                ← New query
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
