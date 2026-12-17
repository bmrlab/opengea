import React, { useState } from "react";
import type { AuthSessionInfo } from "../api.ts";

interface SetupGateProps {
  session: AuthSessionInfo;
  onRetry: () => Promise<void>;
}

export function SetupGate({ session, onRetry }: SetupGateProps) {
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(false);

  const envSnippet = `GEA_BASE_URL=${session.geaBaseUrl}
GEA_OAUTH_CLIENT_ID=your_oauth_client_id
GEA_OAUTH_CLIENT_SECRET=your_oauth_client_secret
GEA_OAUTH_REDIRECT_URI=${session.redirectUri}
GEA_WORKSPACE=
GEA_AGENT_ID=
GEA_PROJECT_ID=`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(envSnippet);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleCheck = async () => {
    setChecking(true);
    try {
      await onRetry();
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="setup-shell">
      <div className="setup-card">
        <div className="setup-badge">GEA OAuth 2.1 + PKCE · Setup Required</div>
        <h1 className="setup-title">Configure GEA OAuth App</h1>
        <p className="setup-subtitle">
          Product Innovation Studio signs in real users via GEA OAuth 2.1 + PKCE (confidential BFF
          with <code>client_secret_basic</code>) and calls live Open API V1 endpoints — zero fake
          traces or hardcoded sample data.
        </p>

        <div className="setup-step">
          <div className="setup-step-header">
            <span>
              1. Create an OAuth App in GEA Console (<code>Agent Builder → OAuth apps</code>)
            </span>
          </div>
          <div className="setup-kv-box">
            <div>
              <span className="setup-kv-label">Redirect URI</span>
              <code>{session.redirectUri}</code>
            </div>
            <div>
              <span className="setup-kv-label">Scopes</span>
              <div className="scope-grid">
                {session.scopes.map((scope) => (
                  <code key={scope} className="scope-chip">
                    {scope}
                  </code>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="setup-step">
          <div className="setup-step-header">
            <span>
              2. Copy Client ID &amp; Secret into <code>examples/product-innovation/.env</code>
            </span>
            <button type="button" className="btn-ghost btn-xs" onClick={handleCopy}>
              {copied ? "Copied" : "Copy .env template"}
            </button>
          </div>
          <pre className="setup-code">{envSnippet}</pre>
        </div>

        <div className="setup-step">
          <div className="setup-step-header">
            <span>3. Restart the local Studio BFF server</span>
          </div>
          <pre className="setup-code">cd examples/product-innovation && pnpm app:dev</pre>
        </div>

        <div className="setup-footer">
          <span className="setup-security-note">
            OAuth client secret and user tokens stay strictly inside <code>app/server.ts</code> on{" "}
            <code>127.0.0.1</code> and are never exposed to browser JavaScript.
          </span>
          <button
            type="button"
            className="btn-primary"
            onClick={handleCheck}
            disabled={checking}
          >
            {checking ? "Checking..." : "Re-check Config"}
          </button>
        </div>
      </div>
    </div>
  );
}
