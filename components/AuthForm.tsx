"use client";

import Link from "next/link";
import { useState } from "react";

export default function AuthForm({ mode }: { mode: "login" | "register" }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/auth/${mode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          mode === "register" ? { name, email, password } : { email, password },
        ),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "something went wrong");
      // Hard navigation, not router.push: the dashboard is server-rendered
      // from the session cookie, and a soft transition can reuse a cached
      // unauthenticated render and bounce straight back to /login.
      window.location.assign("/dashboard");
    } catch (err) {
      setError(err instanceof Error ? err.message : "something went wrong");
    } finally {
      setBusy(false);
    }
  }

  const isRegister = mode === "register";
  return (
    <div className="auth-wrap">
      <div className="card">
        <h2>{isRegister ? "Create your account" : "Welcome back"}</h2>
        <p className="muted" style={{ marginBottom: 20 }}>
          {isRegister
            ? "100 MB of replicated, deduplicated storage to start."
            : "Sign in to your vault."}
        </p>
        {error && <div className="form-error">{error}</div>}
        <form onSubmit={submit}>
          {isRegister && (
            <div className="field">
              <label htmlFor="name">Name</label>
              <input
                id="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="name"
                placeholder="Your name"
              />
            </div>
          )}
          <div className="field">
            <label htmlFor="email">Email</label>
            <input
              id="email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              placeholder="you@example.com"
            />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              type="password"
              required
              minLength={isRegister ? 8 : undefined}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={isRegister ? "new-password" : "current-password"}
              placeholder={isRegister ? "At least 8 characters" : "Your password"}
            />
          </div>
          <button className="btn btn-primary" type="submit" disabled={busy} style={{ width: "100%" }}>
            {busy ? "Please wait..." : isRegister ? "Create account" : "Sign in"}
          </button>
        </form>
        <p className="muted small" style={{ marginTop: 16 }}>
          {isRegister ? (
            <>
              Already have an account? <Link href="/login" style={{ color: "var(--accent-2)" }}>Sign in</Link>
            </>
          ) : (
            <>
              New to ChunkVault? <Link href="/register" style={{ color: "var(--accent-2)" }}>Create an account</Link>
            </>
          )}
        </p>
      </div>
    </div>
  );
}
