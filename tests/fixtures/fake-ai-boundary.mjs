// fake-ai-boundary.mjs - What scripts/ai/ai-setup.mjs and the administrator's
// scripts/ai/ai-provision-projet.mjs reach outside themselves, played for a recette
// (test-ai-secret.mjs loads it with --import): the vault's facade (its answer, its exit code),
// OpenRouter's API, the push to the hosting (push-env-vars.mjs), the organisation's vault and the
// forge. Each call is written in a journal, and none reaches anything: no network, no vault, no
// hosting.
//   HV_AI_JOURNAL     the file each call is noted in, one JSON line each
//   HV_AI_VAULT_CODE  the exit code the vault's facade answers with (0: it gives the key)
//   HV_AI_KEY         the key OpenRouter "creates", assembled by the recette
import childProcess from "node:child_process";
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const note = (o) => appendFileSync(process.env.HV_AI_JOURNAL, `${JSON.stringify(o)}\n`);
const names = (args, tail) => Array.isArray(args) && args.some((a) => String(a).replace(/\\/g, "/").endsWith(tail));
const vaultCode = () => Number(process.env.HV_AI_VAULT_CODE || 0);
const KEY = "management-key-of-the-recette";
const answered = (status, stdout, stderr = "") => ({ status, stdout, stderr, pid: 0, output: [null, stdout, stderr], signal: null });

const { execFileSync, spawnSync } = childProcess;
childProcess.execFileSync = function (command, args) {
  if (names(args, "/vault/vault.mjs")) {
    note({ vault: args.slice(1) });
    const code = vaultCode();
    if (code) throw Object.assign(new Error(`the vault answered ${code}`), { status: code, stdout: "", stderr: `the vault answered ${code}\n` });
    return `${KEY}\n`;
  }
  return execFileSync.apply(this, arguments);
};
childProcess.spawnSync = function (command, args, options) {
  if (names(args, "/vault/vault.mjs")) {
    note({ vault: args.slice(1) });
    const code = vaultCode();
    return code ? answered(code, "", `the vault answered ${code}\n`) : answered(0, `${KEY}\n`);
  }
  if (names(args, "/push-env-vars.mjs")) {
    note({ push: args.slice(1), cwd: options?.cwd ?? null, input: typeof options?.input === "string" && options.input.length > 0 });
    return answered(0, "[env] Updated .env (1 var)\n");
  }
  if (names(args, "/vault/org.mjs") || names(args, "/forge/forge.mjs")) {
    note({ other: args.slice(1, 3) });
    return answered(1, "", "not part of this recette\n");
  }
  return spawnSync.apply(this, arguments);
};
syncBuiltinESMExports();

globalThis.fetch = async (url, init = {}) => {
  note({ fetch: String(url), method: init.method ?? "GET" });
  return new Response(JSON.stringify({ key: process.env.HV_AI_KEY, data: { hash: "hash-de-recette", limit: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
};
