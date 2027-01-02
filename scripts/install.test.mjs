import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCloudflareUninstallCommands, buildDeployArgs, buildDockerUninstallScript, formatSummary, parseWranglerEnvs, upsertWranglerEnv } from "./install.mjs";

test("parseWranglerEnvs reads env keys from JSONC with comments", () => {
  const envs = parseWranglerEnvs(`{
    // comment
    "name": "cosycms",
    "env": {
      "staging": { "name": "cosycms-staging" },
      "prod": { "name": "cosycms-prod" }
    }
  }`);
  assert.deepEqual(envs, ["staging", "prod"]);
});

test("buildDeployArgs builds docker/podman command with custom port and URL", () => {
  const args = buildDeployArgs({
    target: "docker",
    runtime: "podman",
    host: "user@example",
    dir: "~/Server/cosycms",
    port: "8788",
    repo: "https://github.com/org/cosycms.git",
    branch: "main",
    url: "https://cms.example.com",
    settingsKey: "secret-key",
    setupToken: "setup-tok",
  });
  assert.deepEqual(args, [
    "scripts/deploy.mjs",
    "--target", "docker",
    "--runtime", "podman",
    "--host", "user@example",
    "--dir", "~/Server/cosycms",
    "--branch", "main",
    "--repo", "https://github.com/org/cosycms.git",
    "--port", "8788",
    "--url", "https://cms.example.com",
    "--settings-key", "secret-key",
    "--setup-token", "setup-tok",
    "--yes",
  ]);
});

test("buildDeployArgs omits secrets for --check and builds cloudflare command", () => {
  const args = buildDeployArgs({ target: "cloudflare", env: "staging", settingsKey: "abc" }, { checkOnly: true, includeSecrets: false });
  assert.deepEqual(args, ["scripts/deploy.mjs", "--check", "--target", "cloudflare", "--env", "staging", "--yes"]);
});

test("formatSummary never prints secret values", () => {
  const out = formatSummary({
    target: "docker",
    runtime: "podman",
    host: "local",
    dir: "~/Server/cosycms",
    port: "8787",
    repo: "https://example.com/repo.git",
    branch: "main",
    url: "",
    settingsKey: "SUPER_SECRET_KEY",
    setupToken: "SUPER_SECRET_TOKEN",
  });
  assert.ok(!out.includes("SUPER_SECRET_KEY"));
  assert.ok(!out.includes("SUPER_SECRET_TOKEN"));
  assert.ok(out.includes("hidden"));
});

test("upsertWranglerEnv creates or updates a custom Cloudflare environment", () => {
  const input = `{
    // top comment
    "name": "cosycms",
    "env": {
      "production": { "d1_databases": [] }
    }
  }`;
  const out = upsertWranglerEnv(input, {
    name: "mycms",
    domain: "cms.example.org",
    dbName: "cosycms-mycms",
    dbId: "1234-5678",
    bucketName: "cosycms-mycms-blobs",
  });
  const parsed = JSON.parse(out);
  assert.deepEqual(parsed.env.mycms.routes, [{ pattern: "cms.example.org", custom_domain: true }]);
  assert.equal(parsed.env.mycms.d1_databases[0].database_name, "cosycms-mycms");
  assert.equal(parsed.env.mycms.d1_databases[0].database_id, "1234-5678");
  assert.equal(parsed.env.mycms.r2_buckets[0].bucket_name, "cosycms-mycms-blobs");
  assert.equal(parsed.env.mycms.durable_objects.bindings[0].class_name, "Hub");
});

test("buildCloudflareUninstallCommands only deletes D1 and R2 when opted in", () => {
  const base = buildCloudflareUninstallCommands({
    config: "wrangler.local.jsonc",
    env: "production",
    dbName: "cosycms-production",
    bucketName: "cosycms-production-blobs",
  });
  assert.equal(base.length, 1);
  assert.deepEqual(base[0].args, ["wrangler", "delete", "-c", "wrangler.local.jsonc", "--env", "production", "--force"]);

  const full = buildCloudflareUninstallCommands({
    config: "wrangler.local.jsonc",
    env: "production",
    dbName: "cosycms-production",
    bucketName: "cosycms-production-blobs",
    deleteDb: true,
    deleteBucket: true,
  });
  assert.equal(full.length, 3);
  assert.deepEqual(full[1].args, ["wrangler", "d1", "delete", "cosycms-production", "--skip-confirmation"]);
  assert.deepEqual(full[2].args, ["wrangler", "r2", "bucket", "delete", "cosycms-production-blobs"]);
});

test("buildDockerUninstallScript keeps volumes and folder by default", () => {
  const keep = buildDockerUninstallScript({ runtime: "podman", dir: "~/Server/cosycms" });
  assert.ok(keep.includes("podman compose down"));
  assert.ok(!keep.includes("--volumes"));
  assert.ok(!keep.includes("rm -rf"));

  const remove = buildDockerUninstallScript({ runtime: "docker", dir: "~/Server/cosycms", removeVolumes: true, removeDir: true });
  assert.ok(remove.includes("docker compose down --volumes"));
  assert.ok(remove.includes('rm -rf "$HOME/Server/cosycms"'));
});
