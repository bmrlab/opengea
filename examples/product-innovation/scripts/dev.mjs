import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const exampleDir = resolve(fileURLToPath(new URL("..", import.meta.url)));

function loadEnv(filePath) {
  if (!existsSync(filePath)) return {};
  const out = {};
  for (const line of readFileSync(filePath, "utf8").split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    let val = trimmed.slice(idx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

const dotEnv = {
  ...loadEnv(resolve(exampleDir, ".env")),
  ...loadEnv(resolve(exampleDir, ".env.local")),
};
const pick = (key, fallback = "") =>
  (process.env[key] ?? dotEnv[key] ?? fallback).trim();

const rawArgs = process.argv.slice(2);
const withApp = rawArgs.includes("--with-app");
const passthroughArgs = rawArgs.filter((arg) => arg !== "--with-app");

const apiPort = pick("GEA_LOCAL_API_PORT", "8788");
const oauthClient = pick("GEA_OAUTH_CLIENT_ID");
const oauthOrigin = pick("GEA_BASE_URL");
const modelSource = pick("GEA_DEV_MODEL_SOURCE", oauthOrigin ? "hosted" : "local");

// Preserve explicit local URL override if provided; otherwise bind Studio BFF to http://127.0.0.1:<apiPort>
const explicitAgentsApiUrl = pick("GEA_AGENTS_API_URL");
const isExplicitLocal = (() => {
  if (!explicitAgentsApiUrl) return false;
  try {
    const h = new URL(explicitAgentsApiUrl).hostname;
    return h === "127.0.0.1" || h === "localhost" || h === "::1";
  } catch {
    return false;
  }
})();
const localAgentsApiUrl = isExplicitLocal
  ? explicitAgentsApiUrl
  : `http://127.0.0.1:${apiPort}`;

const args = ["agent", "dev", "--api-port", apiPort, "--model-source", modelSource];
if (oauthClient) args.push("--oauth-client", oauthClient);
if (oauthOrigin) args.push("--oauth-origin", oauthOrigin);
args.push(...passthroughArgs, ".");

console.log(
  `\n  Starting local ProductInnovation agent via: gea ${args.join(" ")}\n  Local Agents API Gateway: ${localAgentsApiUrl}${
    withApp
      ? "\n  Launching Studio Web Server with GEA_AGENTS_API_URL=" + localAgentsApiUrl
      : `\n  Tip: Start the web UI against this local agent with: pnpm app:dev:local (sets GEA_AGENTS_API_URL=${localAgentsApiUrl})`
  }\n`,
);

const sharedEnv = {
  ...process.env,
  GEA_AGENTS_API_URL: localAgentsApiUrl,
  GEA_AGENT_SLUG: pick("GEA_AGENT_SLUG", "product-innovation"),
};

const children = [];

const geaChild = spawn("gea", args, {
  cwd: exampleDir,
  stdio: "inherit",
  env: sharedEnv,
});
children.push(geaChild);

if (withApp) {
  const studioPort = pick("PORT", "4321");
  const appChild = spawn(
    process.execPath,
    [resolve(exampleDir, "app/server.ts"), "--port", studioPort],
    {
      cwd: exampleDir,
      stdio: "inherit",
      env: sharedEnv,
    },
  );
  children.push(appChild);
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    for (const c of children) c.kill(signal);
  });
}

geaChild.on("error", () => {
  process.stderr.write(
    "Could not start gea. Verify @gea-ai/cli@0.3.261215-alpha.0 (@gea-ai/cli@next) is installed.\n",
  );
  process.exitCode = 1;
});

geaChild.on("exit", (code) => {
  for (const c of children) {
    if (c !== geaChild && !c.killed) c.kill("SIGTERM");
  }
  process.exitCode = code ?? 1;
});
