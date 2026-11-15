"use client";

import { useState, type FormEvent } from "react";
import { AudioLines, Cloud, Lock, Mail } from "lucide-react";
import { Button } from "./button";

export default function LoginForm({ oauthError = false }: { oauthError?: boolean }) {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(oauthError ? "SoundCloud sign-in could not be completed. Please try again." : "");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/auth/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          mode === "signin"
            ? { mode, email, password }
            : { mode, email, password, firstName, lastName },
        ),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Authentication failed.");
      window.location.href = "/";
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign in.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <section className="panel standalone login-card">
        <div className="brand login-brand">
          <div className="brand-icon"><AudioLines size={22} /></div>
          <span>grow<span>musicians</span><small>STUDIO</small></span>
        </div>
        <h1>{mode === "signin" ? "Sign in to Studio" : "Create Studio account"}</h1>
        <p>Sign in with your workspace email or SoundCloud account.</p>

        <div className="login-tabs" role="tablist" aria-label="Authentication mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "signin"}
            className={mode === "signin" ? "button primary" : "button secondary"}
            onClick={() => { setMode("signin"); setError(""); }}
          >
            <Mail size={15} /> Email sign in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "signup"}
            className={mode === "signup" ? "button primary" : "button secondary"}
            onClick={() => { setMode("signup"); setError(""); }}
          >
            Create account
          </button>
        </div>

        <form className="login-form" onSubmit={submit}>
          {mode === "signup" && (
            <div className="form-grid login-names">
              <label>
                First name
                <input type="text" maxLength={100} value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder="First name" />
              </label>
              <label>
                Last name
                <input type="text" maxLength={100} value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder="Last name" />
              </label>
            </div>
          )}
          <label>
            Email address
            <input type="email" required maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" />
          </label>
          <label>
            Password
            <input
              type="password"
              required
              minLength={8}
              maxLength={200}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters"
              autoComplete={mode === "signin" ? "current-password" : "new-password"}
            />
          </label>
          {error && <p className="feedback" role="alert">{error}</p>}
          <Button type="submit" className="primary login-submit" disabled={busy}>
            <Lock size={15} /> {mode === "signin" ? "Sign in with Email" : "Create account"}
          </Button>
        </form>

        <div className="login-divider"><span>or</span></div>

        <div className="login-actions">
          <a className="button secondary login-sc" href="/auth/soundcloud/connect?intent=signin">
            <Cloud size={16} /> Continue with SoundCloud
          </a>
        </div>
        <p className="login-note">
          Already created your workspace via SoundCloud? Sign in with any connected SoundCloud account and add your email &amp; password in <strong>Account settings</strong> so you never lose access if SoundCloud removes an account.
        </p>
      </section>
    </main>
  );
}
