import React from "react";
import { getOAuthLoginUrl, type AuthSessionInfo } from "../api.ts";

interface SignInGateProps {
  session: AuthSessionInfo;
  authError: string | null;
  authErrorDescription: string | null;
  onDismissError: () => void;
}

export function SignInGate({
  session,
  authError,
  authErrorDescription,
  onDismissError,
}: SignInGateProps) {
  const handleSignIn = () => {
    window.location.assign(getOAuthLoginUrl());
  };

  return (
    <div className="setup-shell">
      <div className="setup-card signin-card">
        <div className="setup-badge">GEA OAuth 2.1 + PKCE</div>
        <h1 className="setup-title">Product Innovation Studio</h1>
        <p className="setup-subtitle">
          Sign in with your GEA account to chat live with the 5-step Product Innovation Agent,
          inspect real OTLP Traces, Prompt Cache &amp; Context Compaction, and submit real
          Trace/Span annotations.
        </p>

        {authError && (
          <div className="signin-error" role="alert">
            <div className="signin-error-body">
              <strong>Sign-in failed ({authError})</strong>
              {authErrorDescription && <p>{authErrorDescription}</p>}
            </div>
            <button type="button" className="btn-icon" onClick={onDismissError}>
              ×
            </button>
          </div>
        )}

        <div className="setup-kv-box">
          <div>
            <span className="setup-kv-label">GEA Platform</span>
            <code>{session.geaBaseUrl}</code>
          </div>
          <div>
            <span className="setup-kv-label">Workspace Binding</span>
            {session.workspace ? (
              <code>{session.workspace}</code>
            ) : (
              <span className="muted-text">
                Select Workspace on GEA&apos;s native OAuth consent screen (
                <code>gea_workspace</code>)
              </span>
            )}
          </div>
          <div>
            <span className="setup-kv-label">Requested Scopes</span>
            <div className="scope-grid">
              {session.scopes.map((scope) => (
                <code key={scope} className="scope-chip">
                  {scope}
                </code>
              ))}
            </div>
          </div>
        </div>

        <div className="signin-actions">
          <button
            type="button"
            className="btn-primary btn-signin"
            onClick={handleSignIn}
          >
            Sign in with GEA →
          </button>
          <span className="setup-security-note">
            Uses PKCE (S256), server-side <code>client_secret_basic</code> token exchange,
            HttpOnly session cookie, and automatic refresh-token rotation.
          </span>
        </div>
      </div>
    </div>
  );
}
