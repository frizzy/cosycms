#!/usr/bin/env node
// Interactive CLI installer & setup wizard for cosyCMS.
// Guides you through target selection, preflight checks, secrets, and deployment.
// Reuses scripts/deploy.mjs as the single source of truth for container & Cloudflare deploys.
//   node scripts/install.mjs            run the interactive wizard
//   node scripts/install.mjs --uninstall remove an existing installation
//   node scripts/install.mjs --dry-run  walk through prompts and print the plan without running anything
//   node scripts/install.mjs --help     show usage
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { mergeEnv, newKey, stripJsonc } from "./deploy.mjs";

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = {
  b: (s) => (useColor ? `\x1b[1m${s}\x1b[0m` : s),
  dim: (s) => (useColor ? `\x1b[2m${s}\x1b[0m` : s),
  cyan: (s) => (useColor ? `\x1b[36m${s}\x1b[0m` : s),
  green: (s) => (useColor ? `\x1b[32m${s}\x1b[0m` : s),
  yellow: (s) => (useColor ? `\x1b[33m${s}\x1b[0m` : s),
  red: (s) => (useColor ? `\x1b[31m${s}\x1b[0m` : s),
};

/** Parses environment names defined in wrangler.jsonc. */
export function parseWranglerEnvs(jsoncText) {
  try {
    const cfg = JSON.parse(stripJsonc(jsoncText));
    return Object.keys(cfg.env ?? {});
  } catch {
    return [];
  }
}

/** Inserts or updates a Cloudflare Worker environment block in wrangler.jsonc. */
export function upsertWranglerEnv(jsoncText, envCfg) {
  const cfg = JSON.parse(stripJsonc(jsoncText));
  const env = (cfg.env ??= {});
  env[envCfg.name] = {
    ...(envCfg.domain
      ? { routes: [{ pattern: envCfg.domain, custom_domain: true }] }
      : { workers_dev: true }),
    d1_databases: [{
      binding: "DB",
      database_name: envCfg.dbName,
      database_id: envCfg.dbId || "00000000-0000-0000-0000-000000000000",
      migrations_dir: "migrations",
    }],
    r2_buckets: [{ binding: "BLOBS", bucket_name: envCfg.bucketName }],
    durable_objects: { bindings: [{ name: "HUB", class_name: "Hub" }] },
    migrations: [{ tag: "v1", new_sqlite_classes: ["Hub"] }],
  };
  return JSON.stringify(cfg, null, 2) + "\n";
}

/** Builds the argument array passed to scripts/deploy.mjs for a container or Cloudflare install. */
export function buildDeployArgs(cfg, { checkOnly = false, includeSecrets = true } = {}) {
  const args = ["scripts/deploy.mjs"];
  if (checkOnly) args.push("--check");
  if (cfg.target === "docker") {
    args.push("--target", "docker", "--runtime", cfg.runtime, "--host", cfg.host, "--dir", cfg.dir, "--branch", cfg.branch, "--repo", cfg.repo);
    if (cfg.port && String(cfg.port) !== "8787") args.push("--port", String(cfg.port));
    if (cfg.url) args.push("--url", cfg.url);
  } else if (cfg.target === "cloudflare") {
    args.push("--target", "cloudflare", "--env", cfg.env);
    if (cfg.config) args.push("--config", cfg.config);
  }
  if (includeSecrets) {
    if (cfg.settingsKey) args.push("--settings-key", cfg.settingsKey);
    if (cfg.setupToken) args.push("--setup-token", cfg.setupToken);
  }
  args.push("--yes");
  return args;
}

/** Formats a safe human-readable review summary with secrets masked. */
export function formatSummary(cfg) {
  const lines = [];
  const row = (k, v) => lines.push(`  ${k.padEnd(18)} ${v}`);
  if (cfg.target === "docker") {
    row("Target", `Container (${cfg.runtime})`);
    row("Host", cfg.host);
    row("Directory", cfg.dir);
    row("Port", String(cfg.port ?? 8787));
    row("Repository", `${cfg.repo} (${cfg.branch})`);
    row("Public URL", cfg.url || "(skipped)");
  } else if (cfg.target === "cloudflare") {
    row("Target", "Cloudflare Workers");
    row("Environment", cfg.env);
  } else {
    row("Target", "Local development");
    row("Env file", ".dev.vars");
    row("Migrations", cfg.migrate ? "apply local D1 migrations" : "skip");
    row("Admin build", cfg.build ? "run vite build" : "skip");
  }
  if (cfg.target !== "local") {
    row("SETTINGS_KEY", cfg.settingsKey ? "custom (provided, hidden)" : "auto-generate if missing");
    row("SETUP_TOKEN", cfg.setupToken ? "custom (provided, hidden)" : "auto-generate on first install");
  }
  return lines.join("\n");
}

/** Builds ordered Wrangler uninstall steps for a Cloudflare Worker environment. */
export function buildCloudflareUninstallCommands({ config, env, dbName, bucketName, deleteDb = false, deleteBucket = false }) {
  const cfgFlag = config ? ["-c", config] : [];
  const steps = [{
    label: `Delete Worker for env "${env}"`,
    cmd: "npx",
    args: ["wrangler", "delete", ...cfgFlag, "--env", env, "--force"],
  }];
  if (deleteDb && dbName) {
    steps.push({
      label: `Delete D1 database "${dbName}"`,
      cmd: "npx",
      args: ["wrangler", "d1", "delete", dbName, "--skip-confirmation"],
    });
  }
  if (deleteBucket && bucketName) {
    steps.push({
      label: `Delete R2 bucket "${bucketName}"`,
      cmd: "npx",
      args: ["wrangler", "r2", "bucket", "delete", bucketName],
    });
  }
  return steps;
}

/** Builds the shell script used to stop and optionally remove a Podman/Docker install. */
export function buildDockerUninstallScript({ runtime = "podman", dir = "~/Server/cosycms", removeVolumes = false, removeDir = false }) {
  const safeDir = dir.startsWith("~/") ? `"$HOME/${dir.slice(2).replace(/"/g, '\\"')}"` : `"${dir.replace(/"/g, '\\"')}"`;
  const lines = [
    `set -e`,
    `if [ -d ${safeDir} ]; then`,
    `  cd ${safeDir}`,
    `  if [ -f compose.yml ] || [ -f docker-compose.yml ]; then`,
    `    ${runtime} compose down${removeVolumes ? " --volumes" : ""}`,
    `  fi`,
    `fi`,
  ];
  if (removeDir) lines.push(`rm -rf ${safeDir}`);
  return lines.join("\n");
}

function readHidden(prompt) {
  return new Promise((resolve) => {
    process.stderr.write(prompt);
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.resume();
    let buf = "";
    const cleanup = () => {
      stdin.off("data", onData);
      if (stdin.isTTY) stdin.setRawMode(wasRaw);
    };
    const onData = (chunk) => {
      const s = chunk.toString("utf8");
      for (const ch of s) {
        if (ch === "\r" || ch === "\n") {
          cleanup();
          process.stderr.write("\n");
          resolve(buf.trim());
          return;
        }
        if (ch === "\u0003") {
          cleanup();
          process.stderr.write("\n");
          process.exit(130);
        }
        if (ch === "\u007f" || ch === "\b") {
          if (buf.length) { buf = buf.slice(0, -1); process.stderr.write("\b \b"); }
        } else {
          buf += ch;
          process.stderr.write("*");
        }
      }
    };
    stdin.on("data", onData);
  });
}

function createPrompter() {
  let rl = createInterface({ input: process.stdin, output: process.stderr });
  const input = async (question, { def = "", hint = "", validate } = {}) => {
    if (hint) console.error(c.dim(`  ${hint}`));
    for (;;) {
      const raw = (await rl.question(`${c.cyan("?")} ${question}${def ? c.dim(` [${def}]`) : ""}: `)).trim();
      const val = raw || def;
      const err = validate?.(val);
      if (err) { console.error(c.red(`  ${err}`)); continue; }
      return val;
    }
  };
  const select = async (question, choices, defaultIdx = 0) => {
    console.error(`\n${c.cyan("?")} ${c.b(question)}`);
    choices.forEach((ch, i) => {
      const mark = i === defaultIdx ? c.green(`[${i + 1}]`) : c.dim(`[${i + 1}]`);
      console.error(`  ${mark} ${ch.label}${ch.hint ? c.dim(` — ${ch.hint}`) : ""}`);
    });
    for (;;) {
      const raw = (await rl.question(`  Choose 1-${choices.length} ${c.dim(`[${defaultIdx + 1}]`)}: `)).trim();
      if (!raw) return choices[defaultIdx].value;
      const n = Number(raw);
      if (Number.isInteger(n) && n >= 1 && n <= choices.length) return choices[n - 1].value;
      console.error(c.red(`  Enter a number between 1 and ${choices.length}.`));
    }
  };
  const confirm = async (question, def = true) => {
    const tag = def ? "Y/n" : "y/N";
    const raw = (await rl.question(`${c.cyan("?")} ${question} ${c.dim(`[${tag}]`)}: `)).trim().toLowerCase();
    if (!raw) return def;
    return raw === "y" || raw === "yes";
  };
  const secret = async (question, { hint = "" } = {}) => {
    if (hint) console.error(c.dim(`  ${hint}`));
    rl.close();
    try { return await readHidden(`${c.cyan("?")} ${question}: `); }
    finally { rl = createInterface({ input: process.stdin, output: process.stderr }); }
  };
  return { input, select, confirm, secret, close: () => rl.close() };
}

function step(n, total, title) {
  console.error(`\n${c.b(c.cyan(`[${n}/${total}] ${title}`))}`);
  console.error(c.dim("─".repeat(52)));
}

function runCommand(cmd, args) {
  const r = spawnSync(cmd, args, { stdio: "inherit" });
  return r.status === 0;
}

function detectOrigin() {
  return spawnSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" }).stdout?.trim() || "";
}

async function setupLocal(p, cfg, dryRun) {
  step(2, 3, "Local configuration");
  cfg.migrate = await p.confirm("Apply local D1 migrations?", true);
  cfg.build = await p.confirm("Build the admin UI now (vite build)?", false);

  step(3, 3, "Review & apply");
  console.error(formatSummary(cfg));
  if (dryRun) { console.error(c.yellow("\nDry run: no files changed or commands run.")); return; }
  if (!(await p.confirm("\nProceed with local setup?", true))) { console.error("Cancelled."); return; }

  const cur = existsSync(".dev.vars") ? readFileSync(".dev.vars", "utf8") : "";
  const { text, added } = mergeEnv(cur, {
    SETTINGS_KEY: newKey(),
    TICK_TOKEN: randomBytes(32).toString("base64url"),
    SETUP_TOKEN: randomBytes(32).toString("base64url"),
  });
  if (added.length) {
    writeFileSync(".dev.vars", text, { mode: 0o600 });
    console.error(c.green(`✔ Updated .dev.vars (added: ${added.join(", ")})`));
  } else {
    console.error(c.dim("• .dev.vars already has SETTINGS_KEY, TICK_TOKEN, and SETUP_TOKEN — left unchanged."));
  }
  if (cfg.migrate) {
    console.error("\nApplying local D1 migrations…");
    if (!runCommand("npx", ["wrangler", "d1", "migrations", "apply", "cosycms", "--local"])) {
      console.error(c.red("Migrations failed. Run `pnpm db:migrate:local` after fixing."));
      process.exitCode = 1;
      return;
    }
  }
  if (cfg.build) {
    console.error("\nBuilding admin UI…");
    if (!runCommand("pnpm", ["build:admin"])) {
      process.exitCode = 1;
      return;
    }
  }
  console.error(`\n${c.green(c.b("Local setup complete!"))}`);
  console.error(`Start dev server:  ${c.cyan("pnpm dev")}`);
  console.error(`Start admin UI:    ${c.cyan("pnpm dev:admin")}`);
}

async function runUninstall(p, dryRun) {
  step(1, 3, "Uninstall target");
  const target = await p.select("What do you want to uninstall?", [
    { value: "cloudflare", label: "Cloudflare Workers", hint: "delete Worker and optionally D1 / R2 / wrangler.local.jsonc" },
    { value: "docker", label: "Podman / Docker", hint: "stop containers and optionally remove volumes / folder" },
    { value: "local", label: "Local development", hint: "remove .dev.vars, .wrangler, admin/dist, or wrangler.local.jsonc" },
  ], 0);

  if (target === "cloudflare") {
    const localPath = "wrangler.local.jsonc";
    const cfgPath = existsSync(localPath) ? localPath : "wrangler.jsonc";
    if (!existsSync(cfgPath)) {
      console.error(c.red(`No ${cfgPath} found in this directory.`));
      process.exitCode = 1;
      return;
    }
    const raw = readFileSync(cfgPath, "utf8");
    const envs = parseWranglerEnvs(raw);
    if (!envs.length) {
      console.error(c.red(`No environments found in ${cfgPath}.`));
      process.exitCode = 1;
      return;
    }
    step(2, 3, "Select resources to remove");
    const env = await p.select(`Environment (from ${cfgPath})`, envs.map((e) => ({ value: e, label: e })), 0);
    const parsed = JSON.parse(stripJsonc(raw));
    const envObj = parsed.env?.[env] ?? {};
    const dbName = envObj.d1_databases?.[0]?.database_name || "";
    const bucketName = envObj.r2_buckets?.[0]?.bucket_name || "";

    console.error(c.dim(`  Worker config: ${cfgPath} (env: ${env})`));
    if (dbName) console.error(c.dim(`  D1 database:   ${dbName}`));
    if (bucketName) console.error(c.dim(`  R2 bucket:     ${bucketName}`));

    const deleteDb = dbName ? await p.confirm(`Also DELETE D1 database "${dbName}"? (irreversible, all content lost)`, false) : false;
    const deleteBucket = bucketName ? await p.confirm(`Also DELETE R2 bucket "${bucketName}"? (must be empty; irreversible)`, false) : false;
    const deleteLocalCfg = cfgPath === localPath ? await p.confirm(`Also delete local file "${localPath}"?`, false) : false;

    const steps = buildCloudflareUninstallCommands({ config: cfgPath, env, dbName, bucketName, deleteDb, deleteBucket });
    step(3, 3, "Review & confirm");
    for (const s of steps) console.error(`  • ${s.label}: ${c.dim(`${s.cmd} ${s.args.join(" ")}`)}`);
    if (deleteLocalCfg) console.error(`  • Remove local file: ${c.dim(localPath)}`);
    if (dryRun) { console.error(c.yellow("\nDry run: nothing was deleted.")); return; }

    const typed = await p.input(`Type "${env}" to confirm uninstall`, { def: "" });
    if (typed !== env) { console.error("Cancelled."); return; }

    for (const s of steps) {
      console.error(`\n${s.label}…`);
      if (!runCommand(s.cmd, s.args)) {
        console.error(c.yellow(`Warning: "${s.label}" failed. Continuing with remaining steps.`));
        if (s.label.startsWith("Delete R2 bucket")) {
          console.error(c.dim("Tip: R2 buckets must be empty before Cloudflare allows deletion."));
        }
        process.exitCode = 1;
      }
    }
    if (deleteLocalCfg) {
      rmSync(localPath, { force: true });
      console.error(c.green(`✔ Removed ${localPath}`));
    }
    console.error(`\n${c.green(c.b("Cloudflare uninstall finished."))}`);
    return;
  }

  if (target === "docker") {
    step(2, 3, "Container host & options");
    const runtime = await p.select("Container runtime", [
      { value: "podman", label: "Podman" },
      { value: "docker", label: "Docker" },
    ], 0);
    const host = await p.input("SSH host (user@server) or 'local'", {
      validate: (v) => (!v ? "Host is required." : v.startsWith("-") ? "Host must not start with '-'." : null),
    });
    const dir = await p.input("Install directory on host", { def: "~/Server/cosycms" });
    const removeVolumes = await p.confirm("Also remove container volumes / database data? (irreversible)", false);
    const removeDir = await p.confirm(`Also delete directory "${dir}" on ${host}? (irreversible)`, false);

    const script = buildDockerUninstallScript({ runtime, dir, removeVolumes, removeDir });
    step(3, 3, "Review & confirm");
    console.error(`  Host:      ${host}`);
    console.error(`  Directory: ${dir}`);
    console.error(`  Volumes:   ${removeVolumes ? c.red("DELETE") : "keep"}`);
    console.error(`  Folder:    ${removeDir ? c.red("DELETE") : "keep"}`);
    if (dryRun) { console.error(c.yellow("\nDry run script:\n") + c.dim(script)); return; }

    const confirmWord = removeVolumes || removeDir ? "DELETE" : "yes";
    const typed = await p.input(`Type "${confirmWord}" to confirm`, { def: "" });
    if (typed !== confirmWord) { console.error("Cancelled."); return; }

    const ok = host === "local"
      ? runCommand("sh", ["-c", script])
      : runCommand("ssh", ["-o", "BatchMode=yes", host, script]);
    if (!ok) {
      console.error(c.red("Uninstall finished with errors. Check the output above."));
      process.exitCode = 1;
      return;
    }
    console.error(`\n${c.green(c.b("Container uninstall complete."))}`);
    return;
  }

  // target === "local"
  step(2, 3, "Select local files to remove");
  const candidates = [
    { path: ".dev.vars", desc: "local secrets (SETTINGS_KEY, TICK_TOKEN, SETUP_TOKEN)", def: false },
    { path: ".wrangler", desc: "local D1 / R2 state", def: false },
    { path: "wrangler.local.jsonc", desc: "custom local Wrangler config", def: false },
    { path: "admin/dist", desc: "built admin UI assets", def: true },
  ].filter((item) => existsSync(item.path));

  if (!candidates.length) {
    console.error(c.dim("Nothing to remove — no local setup files found."));
    return;
  }
  const toDelete = [];
  for (const item of candidates) {
    if (await p.confirm(`Remove ${item.path} (${item.desc})?`, item.def)) toDelete.push(item.path);
  }
  if (!toDelete.length) { console.error("Nothing selected."); return; }

  step(3, 3, "Review & confirm");
  for (const f of toDelete) console.error(`  • ${f}`);
  if (dryRun) { console.error(c.yellow("\nDry run: no files removed.")); return; }
  if (!(await p.confirm("Delete these files now?", false))) { console.error("Cancelled."); return; }

  for (const f of toDelete) {
    rmSync(f, { recursive: true, force: true });
    console.error(c.green(`✔ Removed ${f}`));
  }
  console.error(`\n${c.green(c.b("Local cleanup complete."))}`);
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//")).map((l) => l.slice(3)).join("\n"));
    return;
  }
  const dryRun = argv.includes("--dry-run");
  const uninstallFlag = argv.includes("--uninstall");
  if (!process.stdin.isTTY) {
    console.error(c.red("This wizard needs an interactive terminal. For non-interactive deploys, use: node scripts/deploy.mjs --help"));
    process.exit(1);
  }

  console.error(c.b(c.cyan("\n╭──────────────────────────────────────────────────╮")));
  console.error(c.b(c.cyan("│             cosyCMS Install Wizard               │")));
  console.error(c.b(c.cyan("╰──────────────────────────────────────────────────╯")));
  if (dryRun) console.error(c.yellow("Running in --dry-run mode (nothing will be changed)."));

  const p = createPrompter();
  try {
    if (uninstallFlag) {
      await runUninstall(p, dryRun);
      return;
    }
    step(1, 4, "Choose target");
    const target = await p.select("What do you want to do?", [
      { value: "docker", label: "Podman / Docker", hint: "self-hosted container (local or SSH host)" },
      { value: "cloudflare", label: "Cloudflare Workers", hint: "D1 + R2 using wrangler.jsonc" },
      { value: "local", label: "Local development", hint: "configure .dev.vars and local D1" },
      { value: "uninstall", label: "Uninstall", hint: "remove a Cloudflare Worker, container, or local files" },
    ], 0);

    if (target === "uninstall") {
      await runUninstall(p, dryRun);
      return;
    }

    const cfg = { target };
    if (target === "local") {
      await setupLocal(p, cfg, dryRun);
      return;
    }

    step(2, 4, target === "docker" ? "Container host & repository" : "Cloudflare environment");
    if (target === "docker") {
      cfg.runtime = await p.select("Container runtime", [
        { value: "podman", label: "Podman", hint: "recommended (rootless)" },
        { value: "docker", label: "Docker", hint: "standard Docker Engine" },
      ], 0);
      cfg.host = await p.input("SSH host (user@server) or 'local'", {
        hint: "Use BatchMode SSH keys for remote hosts.",
        validate: (v) => (!v ? "Host is required." : v.startsWith("-") ? "Host must not start with '-'." : null),
      });
      cfg.dir = await p.input("Install directory on host", { def: "~/Server/cosycms" });
      cfg.port = await p.input("Local HTTPS port", {
        def: "8787",
        validate: (v) => {
          const n = Number(v);
          return Number.isInteger(n) && n >= 1 && n <= 65535 ? null : "Enter a port between 1 and 65535.";
        },
      });
      cfg.repo = await p.input("Git repository URL", {
        def: detectOrigin(),
        validate: (v) => (!v ? "Repository URL is required." : null),
      });
      cfg.branch = await p.input("Git branch", {
        def: "main",
        validate: (v) => (/^[A-Za-z0-9._/-]+$/.test(v) && !v.includes("..") ? null : "Invalid branch name."),
      });
      cfg.url = await p.input("Public URL to verify after start (optional)", {
        hint: "If behind a Cloudflare Tunnel, enable 'No TLS Verify' for the origin.",
        validate: (v) => (!v || /^https?:\/\//.test(v) ? null : "Include http:// or https://, or leave blank."),
      });
    } else {
      const localPath = "wrangler.local.jsonc";
      const basePath = existsSync(localPath) ? localPath : "wrangler.jsonc";
      const hasCfg = existsSync(basePath);
      const rawCfg = hasCfg ? readFileSync(basePath, "utf8") : "";
      const envs = hasCfg ? parseWranglerEnvs(rawCfg) : [];
      const NEW_ENV = "__new__";
      const pickEnv = envs.length
        ? await p.select(`Wrangler environment (from ${basePath})`, [
            ...envs.map((e) => ({ value: e, label: e })),
            { value: NEW_ENV, label: "Create / customize an environment", hint: `write custom config to ${localPath} (gitignored)` },
          ], 0)
        : NEW_ENV;
      if (pickEnv === NEW_ENV) {
        const envName = await p.input("Environment name", {
          def: "production",
          validate: (v) => (/^[a-z0-9-]+$/.test(v) ? null : "Use lowercase letters, numbers, and dashes."),
        });
        const domain = await p.input("Custom domain (optional, e.g. cms.example.com)", {
          validate: (v) => (!v || /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(v) ? null : "Enter a bare hostname without https://, or leave blank."),
        });
        const dbName = await p.input("D1 database name", { def: `cosycms-${envName}` });
        const dbId = await p.input("D1 database ID (blank to create during deploy)", { def: "" });
        const bucketName = await p.input("R2 bucket name", { def: `cosycms-${envName}-blobs` });
        cfg.env = envName;
        cfg.config = localPath;
        cfg.domain = domain;
        cfg.dbName = dbName;
        cfg.bucketName = bucketName;
        if (hasCfg && !dryRun) {
          const next = upsertWranglerEnv(rawCfg, { name: envName, domain, dbName, dbId, bucketName });
          writeFileSync(localPath, next);
          console.error(c.green(`✔ Wrote env "${envName}" to ${localPath} (gitignored; template wrangler.jsonc untouched).`));
        } else if (dryRun) {
          console.error(c.dim(`  (dry-run) Would write env "${envName}" (${dbName}, ${bucketName}) to ${localPath}`));
        }
      } else {
        cfg.env = pickEnv;
        const parsedCfg = hasCfg ? JSON.parse(stripJsonc(rawCfg)) : null;
        const envObj = parsedCfg?.env?.[pickEnv];
        const placeholderRoute = (envObj?.routes ?? []).find((r) => /(^|\.)example\.(com|org|net)$/i.test(String(r.pattern ?? "").replace(/\/.*$/, "")));
        if (placeholderRoute) {
          console.error(c.yellow(`\n  Environment "${pickEnv}" still uses placeholder domain "${placeholderRoute.pattern}".`));
          const domain = await p.input("Custom domain (blank to use *.workers.dev)", {
            validate: (v) => (!v || /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(v) ? null : "Enter a bare hostname without https://, or leave blank."),
          });
          if (domain) {
            envObj.routes = [{ pattern: domain, custom_domain: true }];
            delete envObj.workers_dev;
          } else {
            delete envObj.routes;
            envObj.workers_dev = true;
          }
          if (!dryRun) {
            writeFileSync(localPath, JSON.stringify(parsedCfg, null, 2) + "\n");
            console.error(c.green(`✔ Updated route for "${pickEnv}" in ${localPath}.`));
          } else {
            console.error(c.dim(`  (dry-run) Would update route for "${pickEnv}" in ${localPath}`));
          }
          cfg.config = localPath;
        } else if (basePath === localPath) {
          cfg.config = localPath;
        }
      }
    }

    step(3, 4, "Secrets & preflight check");
    const customKey = await p.confirm("Provide an existing SETTINGS_KEY? (No = auto-generate if missing)", false);
    if (customKey) {
      cfg.settingsKey = await p.secret("SETTINGS_KEY (base64, 32 bytes)", {
        hint: "Encrypts GitHub tokens, webhooks, AI keys, and backup secrets. Never change it after saving data.",
      });
    }
    const customSetup = await p.confirm("Provide a custom SETUP_TOKEN? (No = auto-generate on first install)", false);
    if (customSetup) {
      cfg.setupToken = await p.secret("SETUP_TOKEN", {
        hint: "One-time token required to create the first owner account on a public URL.",
      });
    }

    if (!dryRun && (await p.confirm("Run preflight check (--check) before installing?", true))) {
      console.error("\nRunning preflight check…");
      const checkArgs = buildDeployArgs(cfg, { checkOnly: true, includeSecrets: false });
      const ok = runCommand("node", checkArgs);
      if (!ok) {
        console.error(c.yellow("\nPreflight check reported an issue above."));
        if (target === "cloudflare") {
          console.error(c.dim("Tip: run `npx wrangler login` (or set CLOUDFLARE_API_TOKEN) and ensure D1 + R2 are enabled."));
        }
        if (!(await p.confirm("Continue anyway?", false))) { console.error("Stopped."); process.exitCode = 1; return; }
      } else {
        console.error(c.green("✔ Preflight check passed."));
      }
    }

    step(4, 4, "Review & deploy");
    console.error(formatSummary(cfg));
    console.error(c.dim(`\nEquivalent command:\n  node ${buildDeployArgs(cfg, { includeSecrets: false }).join(" ")}\n`));

    if (dryRun) {
      console.error(c.yellow("Dry run complete: nothing was deployed."));
      return;
    }
    if (!(await p.confirm("Proceed with install / deploy?", true))) {
      console.error("Cancelled.");
      return;
    }

    const ok = runCommand("node", buildDeployArgs(cfg));
    if (!ok) {
      console.error(c.red("\nInstall finished with errors. Check the output above."));
      process.exitCode = 1;
      return;
    }

    console.error(`\n${c.green(c.b("Done!"))}`);
    console.error(c.dim("Next steps inside the CMS:"));
    console.error(c.dim("  1. Open the app URL and create the first owner account (use SETUP_TOKEN if prompted)."));
    console.error(c.dim("  2. Settings → Publishing: configure your live site URL & GitHub/build hook token."));
    console.error(c.dim("  3. Settings → Preview: upload a preview bundle (.zip) or enable /preview."));
    console.error(c.dim("  4. Settings → Language models / Backups / Sign-in: add optional tokens."));
  } finally {
    p.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
