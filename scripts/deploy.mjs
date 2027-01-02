#!/usr/bin/env node
// Deploys cosyCMS: first-time setup and updates, for a person (prompts) or an agent (flags, --yes, --json).
//   node scripts/deploy.mjs                      ask everything
//   node scripts/deploy.mjs --check ...          only look: change nothing, report what is missing
//   --target docker      a Docker host over SSH (or --host local). Pulls the repo, keeps SETTINGS_KEY, runs compose.
//   --target cloudflare  a Worker environment from wrangler.jsonc (--env <name>): checks D1/R2, secrets, migrates, deploys.
// Common: --yes (never prompt), --json (result as JSON on stdout, progress on stderr), --settings-key, --setup-token.
// Docker/Podman: --host user@server  --dir ~/Server/cosycms  --repo <git url>  --branch main  --url https://public.example  --port 8788  --runtime docker|podman
// A secret that already exists is never replaced: SETTINGS_KEY encrypts the stored GitHub token, so changing it loses it.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const BOOL = new Set(["yes", "json", "check", "help"]);
const PORT = 8787; // compose.yaml's default; --port changes it

export function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const [k, v] = argv[i].replace(/^--/, "").split(/=(.*)/s);
    o[k] = BOOL.has(k) ? true : (v ?? argv[++i]);
  }
  return o;
}

/** Fills in KEY=value lines that are missing or empty; a value that is already there is kept. */
export function mergeEnv(text, want) {
  const have = new Map(text.split("\n").map((l) => l.match(/^([A-Z_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2]]));
  const added = Object.keys(want).filter((k) => !have.get(k));
  const lines = text.split("\n").filter((l) => !added.some((k) => l.startsWith(k + "=")) && l !== "");
  return { text: [...lines, ...added.map((k) => `${k}=${want[k]}`)].join("\n") + "\n", added };
}

const secret = () => randomBytes(32).toString("base64url");
/** SETTINGS_KEY is read with atob(), so it must be plain base64: base64url's - and _ are refused. */
export const newKey = () => randomBytes(32).toString("base64");

// ---- running things -----------------------------------------------------------------------------------------------------
const shq = (s) => `'${String(s).replaceAll("'", `'\\''`)}'`;

/** Strips // and /* *\/ comments from JSONC while keeping string literals intact. */
export function stripJsonc(text) {
  let out = "", inStr = false, esc = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i], n = text[i + 1];
    if (inStr) {
      out += c;
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') {
      inStr = true; out += c;
    } else if (c === "/" && n === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      if (i < text.length) out += "\n";
    } else if (c === "/" && n === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
    } else {
      out += c;
    }
  }
  return out;
}

const say = (m) => console.error(m);
/** Runs a shell script on the host over SSH (or here for "local"); the script goes in on stdin, so there is no quoting to get wrong. */
const sh = (host, script) => spawnSync(...(host === "local" ? ["sh", ["-s"]] : ["ssh", ["-o", "BatchMode=yes", "--", host, "sh", "-s"]]), { input: script, encoding: "utf8" });
const wr = (args, input) => spawnSync("node_modules/.bin/wrangler", args, { input, encoding: "utf8" });
const out = (r) => `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();

// ---- Docker target ------------------------------------------------------------------------------------------------------
async function docker(o, report) {
  if (o.host !== "local" && String(o.host).startsWith("-")) { report.error = "Host must not start with '-'."; return; }
  const runtime = o.runtime ?? "docker";
  if (runtime !== "docker" && runtime !== "podman") { report.error = "--runtime must be docker or podman."; return; }
  const port = o.port === undefined ? PORT : Number(o.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) { report.error = "Port must be an integer from 1 to 65535."; return; }
  if (!/^[A-Za-z0-9._/-]+$/.test(o.branch) || o.branch.includes("..")) { report.error = "Invalid branch name."; return; }
  const rawDir = o.dir ?? "~/Server/cosycms";
  const dirExpr = rawDir.startsWith("~/") ? `"$HOME"/${shq(rawDir.slice(2))}` : rawDir === "~" ? '"$HOME"' : shq(rawDir);
  const D = dirExpr;
  const probe = sh(o.host, `command -v ${runtime} >/dev/null && ${runtime} compose version >/dev/null 2>&1 && echo ${runtime}=ok || echo ${runtime}=missing
command -v git >/dev/null && echo git=ok || echo git=missing
command -v openssl >/dev/null && echo openssl=ok || echo openssl=missing
[ -d ${D}/.git ] && echo checkout=git || { [ -d ${D} ] && echo checkout=plain || echo checkout=none; }
[ -s ${D}/.dev.vars ] && echo env=present || echo env=none`);
  if (probe.status !== 0) { report.error = `Can't reach ${o.host}: ${out(probe)}`; return; }
  const found = Object.fromEntries(probe.stdout.trim().split("\n").map((l) => l.split("=")));
  report.checks = found;
  const missing = [runtime, "git", "openssl"].filter((k) => found[k] !== "ok");
  if (missing.length) { report.error = `Missing on the host: ${missing.join(", ")}`; return; }
  report.runtime = runtime;
  report.mode = found.checkout === "git" ? "update" : found.checkout === "plain" ? "adopt existing folder" : "first install";
  if (o.check) return;

  // 1. Code: clone, adopt a copied folder (data, certs and .dev.vars are untracked and survive), or fast-forward.
  say(`Fetching ${o.repo} (${o.branch})…`);
  const git = sh(o.host, `set -e; mkdir -p ${D}; cd ${D}
[ -d .git ] || { git init -q -b ${shq(o.branch)}; git remote add origin ${shq(o.repo)}; }
git fetch -q origin ${shq(o.branch)} && git reset -q --hard FETCH_HEAD && git log -1 --format=%h
mkdir -p data certs`);
  if (git.status !== 0) { report.error = `git failed: ${out(git)}`; return; }
  report.commit = git.stdout.trim();

  // Preserve existing .env values (such as COSY_HOST) when setting COSY_PORT or COSY_RUNTIME.
  if (o.port !== undefined || o.runtime !== undefined) {
    let curEnv = sh(o.host, `cat ${D}/.env 2>/dev/null || true`).stdout;
    const wantEnv = {};
    if (o.port !== undefined) { curEnv = curEnv.replace(/^COSY_PORT=.*$/m, ""); wantEnv.COSY_PORT = String(port); }
    if (o.runtime !== undefined) { curEnv = curEnv.replace(/^COSY_RUNTIME=.*$/m, ""); wantEnv.COSY_RUNTIME = runtime; }
    const nextEnv = mergeEnv(curEnv, wantEnv).text;
    const we = sh(o.host, `( umask 077; echo ${shq(Buffer.from(nextEnv).toString("base64"))} | base64 -d > ${D}/.env.tmp && mv ${D}/.env.tmp ${D}/.env )`);
    if (we.status !== 0) { report.error = `Writing .env failed: ${out(we)}`; return; }
  }

  // 2. Secrets in .dev.vars: only what is missing is added, written atomically with mode 600.
  const cur = sh(o.host, `cat ${D}/.dev.vars 2>/dev/null || true`).stdout;
  const fresh = !/^SETTINGS_KEY=./m.test(cur);
  const { text, added } = mergeEnv(cur, { SETTINGS_KEY: o.settingsKey ?? newKey(), TICK_TOKEN: secret(), ...(o.setupToken || fresh ? { SETUP_TOKEN: o.setupToken ?? secret() } : {}) });
  if (added.length) {
    const w = sh(o.host, `( umask 077; echo ${shq(Buffer.from(text).toString("base64"))} | base64 -d > ${D}/.dev.vars.tmp && chmod 600 ${D}/.dev.vars.tmp && mv ${D}/.dev.vars.tmp ${D}/.dev.vars )`);
    if (w.status !== 0) { report.error = `Writing .dev.vars failed: ${out(w)}`; return; }
    report.created = added;
    if (added.includes("SETUP_TOKEN")) report.setupToken = text.match(/^SETUP_TOKEN=(.*)$/m)[1]; // shown once: it creates the owner account on a public address
  }

  // The scheduler (scheduled publishing) needs something to call it every minute; a Docker host has no cron trigger, so use the host's cron.
  const cron = sh(o.host, `D_ABS=$(cd ${D} && pwd); chmod +x "$D_ABS/scripts/tick.sh"; (crontab -l 2>/dev/null | grep -vF "$D_ABS/scripts/tick.sh"; printf '* * * * * PORT=%s "%s/scripts/tick.sh" >/dev/null 2>&1\\n' ${shq(port)} "$D_ABS") | crontab -`);
  report.scheduler = cron.status === 0 ? "cron installed" : `could not install the cron job: ${out(cron)}`;

  // 3. Self-signed certificate for the local HTTPS the Worker needs (see Dockerfile), then build and start.
  say("Building and starting (the first build takes a few minutes)…");
  const up = sh(o.host, `set -e; cd ${D}
[ -f certs/cert.pem ] || openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=localhost -addext subjectAltName=DNS:localhost,IP:127.0.0.1 -keyout certs/key.pem -out certs/cert.pem 2>/dev/null
chmod 600 certs/key.pem; chmod 644 certs/cert.pem
${runtime} compose up -d --build
for i in $(seq 1 60); do curl -sk https://localhost:${port}/api/auth && exit 0; sleep 2; done; exit 1`);
  if (up.status !== 0) { report.error = `It did not come up: ${out(up)}. See: ssh ${o.host} 'cd ${rawDir} && ${runtime} compose logs --tail 40'`; return; }
  try { report.needsSetup = JSON.parse(up.stdout.slice(up.stdout.indexOf("{"))).needsSetup; } catch { /* the app answered, which is what counts */ }
  report.ok = true;

  if (o.url) { // the tunnel is yours to set up; this only tells you whether it works
    const r = await fetch(o.url).catch((e) => ({ status: 0, why: e.message }));
    report.url = { status: r.status, hint: r.status === 502 ? "Tunnel can't verify the app's self-signed certificate: turn on No TLS Verify for the route." : r.status === 200 ? "ok" : r.why ?? "unexpected status" };
  }
}

// ---- Cloudflare target --------------------------------------------------------------------------------------------------
async function cloudflare(o, report) {
  const { existsSync, writeFileSync } = await import("node:fs");
  const cfgPath = o.config ?? (existsSync("wrangler.local.jsonc") ? "wrangler.local.jsonc" : "wrangler.jsonc");
  const cfgFlag = ["-c", cfgPath];
  const cfg = JSON.parse(stripJsonc(readFileSync(cfgPath, "utf8")));
  const env = cfg.env?.[o.env];
  if (!env) { report.error = `No environment "${o.env}" in ${cfgPath} (has: ${Object.keys(cfg.env ?? {}).join(", ") || "none"}). Add one first.`; return; }
  const db = env.d1_databases[0], bucket = env.r2_buckets[0].bucket_name;
  const checks = (report.checks = { config: cfgPath });

  const whoR = wr(["whoami"]), who = out(whoR);
  checks.login = whoR.status !== 0 || /not authenticated/i.test(who) ? "no: run `wrangler login` or set CLOUDFLARE_API_TOKEN" : "ok";
  if (checks.login !== "ok") { report.error = "Not signed in to Cloudflare."; return; }
  const dbs = wr(["d1", "list", "--json"]);
  let dbRow; try { dbRow = JSON.parse(dbs.stdout).find((d) => d.name === db.database_name); } catch { /* unreadable: reported below */ }
  const isPlaceholder = db.database_id === "00000000-0000-0000-0000-000000000000";
  checks.d1 = dbs.status !== 0 ? `unavailable: ${out(dbs).slice(0, 200)}` : dbRow ? (dbRow.uuid === db.database_id ? "ok" : isPlaceholder ? `found existing (${dbRow.uuid}) — will write to wrangler.local.jsonc` : `exists with a different id: put ${dbRow.uuid} in ${cfgPath}`) : "database missing";
  const r2 = wr(["r2", "bucket", "list"]);
  const hasBucket = r2.stdout?.split(/\r?\n/).some((l) => l.match(/^\s*name:\s*(\S+)\s*$/)?.[1] === bucket || l.trim() === bucket);
  checks.r2 = r2.status !== 0 ? `unavailable (enable R2 in the dashboard first): ${out(r2).slice(0, 200)}` : hasBucket ? "ok" : "bucket missing";
  const placeholderRoute = (env.routes ?? []).find((r) => /(^|\.)example\.(com|org|net)$/i.test(String(r.pattern ?? "").replace(/\/.*$/, "")));
  if (placeholderRoute) {
    checks.route = `placeholder domain "${placeholderRoute.pattern}" — set your domain or remove routes in ${cfgPath}`;
  }
  const sec = wr(["secret", "list", ...cfgFlag, "--env", o.env, "--format", "json"]);
  const have = (() => { try { return JSON.parse(sec.stdout).map((s) => s.name); } catch { return []; } })();
  checks.secrets = ["SETTINGS_KEY", "SETUP_TOKEN"].filter((k) => !have.includes(k)).join(", ") || "ok";
  if (/unavailable|different id/.test(checks.d1 + checks.r2)) { report.error = "A Cloudflare service isn't ready; see checks."; return; }
  if (placeholderRoute) { report.error = `Route "${placeholderRoute.pattern}" is a placeholder. Re-run \`pnpm setup\` to set your domain, or edit ${cfgPath}.`; return; }
  report.mode = have.includes("SETTINGS_KEY") ? "update" : "first install";
  if (o.check) return;

  const step = (label, r) => { say(label); if (r.status !== 0) { report.error = `${label} failed: ${out(r).slice(-400)}`; return false; } return true; };
  if (dbRow && isPlaceholder && dbRow.uuid !== db.database_id) {
    cfg.env[o.env].d1_databases[0].database_id = dbRow.uuid;
    const targetPath = cfgPath === "wrangler.jsonc" ? "wrangler.local.jsonc" : cfgPath;
    writeFileSync(targetPath, JSON.stringify(cfg, null, 2) + "\n");
    say(`Adopted existing D1 database ${db.database_name} (${dbRow.uuid}) into ${targetPath}.`);
    cfgFlag[1] = targetPath;
    checks.config = targetPath;
    checks.d1 = "ok";
  } else if (checks.d1 === "database missing") {
    const r = wr(["d1", "create", db.database_name]);
    const text = out(r);
    const id = r.status === 0 ? text.match(/"database_id"\s*:\s*"([0-9a-f-]{36})"/)?.[1] ?? text.match(/database_id\s*=\s*"([0-9a-f-]{36})"/)?.[1] : undefined;
    if (r.status === 0 && id) {
      cfg.env[o.env].d1_databases[0].database_id = id;
      const targetPath = cfgPath === "wrangler.jsonc" ? "wrangler.local.jsonc" : cfgPath;
      writeFileSync(targetPath, JSON.stringify(cfg, null, 2) + "\n");
      say(`Created D1 database ${db.database_name} (${id}) and wrote ${targetPath}.`);
      cfgFlag[1] = targetPath;
      checks.config = targetPath;
      checks.d1 = "ok";
    } else {
      report.error = r.status === 0 ? `Created the database. Put its id in ${cfgPath}, then run this again:\n${text}` : `D1 create failed: ${text}`;
      return;
    }
  }
  if (checks.r2 === "bucket missing" && !step(`Creating bucket ${bucket}`, wr(["r2", "bucket", "create", bucket]))) return;
  if (!step("Building the admin", spawnSync("node_modules/.bin/vite", ["build"], { encoding: "utf8" }))) return;
  if (!step("Applying migrations", wr(["d1", "migrations", "apply", db.database_name, ...cfgFlag, "--env", o.env, "--remote"], "y\n"))) return;
  const dep = wr(["deploy", ...cfgFlag, "--env", o.env]);
  if (!step("Deploying", dep)) return;
  for (const k of ["SETTINGS_KEY", "SETUP_TOKEN"]) {
    if (have.includes(k)) continue;
    const v = (k === "SETTINGS_KEY" ? o.settingsKey ?? newKey() : o.setupToken ?? secret());
    if (!step(`Setting ${k}`, wr(["secret", "put", k, ...cfgFlag, "--env", o.env], v))) return;
    if (k === "SETUP_TOKEN") report.setupToken = v;
  }
  report.ok = true;
  report.deployedAt = out(dep).match(/https:\/\/\S+/g)?.pop();
}

// ---- main ---------------------------------------------------------------------------------------------------------------
async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) return console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//")).map((l) => l.slice(3)).join("\n"));
  const interactive = process.stdin.isTTY && !o.yes && !o.json;
  const rl = interactive ? createInterface({ input: process.stdin, output: process.stderr }) : null;
  const ask = async (key, question, def, options) => {
    if (o[key] !== undefined) return;
    if (rl) { o[key] = (await rl.question(`${question}${options ? ` (${options.join("/")})` : ""}${def ? ` [${def}]` : ""}: `)).trim() || def; }
    else o[key] = def;
  };
  await ask("target", "Where are you deploying", undefined, ["docker", "cloudflare"]);
  const report = { target: o.target };
  const fail = (m) => { report.error = m; };
  if (o.target === "docker") {
    await ask("host", "SSH host (user@host, or local)", undefined);
    await ask("dir", "Folder on that host", "~/Server/cosycms");
    await ask("branch", "Branch to deploy", "main");
    await ask("repo", "Git URL of the repo", spawnSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" }).stdout.trim() || undefined);
    await ask("url", "Public URL to check afterwards (blank to skip)", "");
    for (const k of ["host", "repo"]) if (!o[k]) fail(`--${k} is required`);
    o.branch ??= "main";
  } else if (o.target === "cloudflare") {
    await ask("env", "Wrangler environment", undefined);
    if (!o.env) fail("--env is required");
  } else fail("--target must be docker or cloudflare");
  rl?.close();

  if (!report.error) await (o.target === "docker" ? docker : cloudflare)(o, report);

  if (o.json) console.log(JSON.stringify(report, null, 2));
  else {
    for (const [k, v] of Object.entries(report)) console.log(`${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`);
    if (report.setupToken) console.log("\nKeep the setupToken: it is needed once, to create the first owner on a public address.");
  }
  process.exitCode = report.error ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
