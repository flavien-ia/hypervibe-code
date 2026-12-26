#!/usr/bin/env node
// fake-vercel-cli.mjs - A stand-in for Vercel's command line, for the recettes of the continuous
// integration's script (host-ci.mjs, through HYPERVIBE_HOST_CLI). It speaks to the fake API
// (fake-vercel.mjs, served on the loopback: HYPERVIBE_HOST_API) the way the real command line
// speaks to Vercel: the key in VERCEL_TOKEN, the site designated by VERCEL_ORG_ID and
// VERCEL_PROJECT_ID, never an argument.
//
//   pull --yes --environment=<env>          the site's settings in .vercel/, and its pulled values
//   deploy [--prod] [--env N --build-env N]... [--meta k=v]...
//                                           a READY deployment; prints its address on stdout
//   env pull <file> --environment=<env> --yes
//                                           KEY="value" for a readable variable, KEY="" for a secret
//
// Every invocation is written to HYPERVIBE_FAKE_CLI_LOG (JSON lines): its arguments, whether the
// folder still had its git metadata, and the values a deployment received for the variables named
// in --env (the recette checks they came through the environment, never an argument).

import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const argv = process.argv.slice(2);
const api = process.env.HYPERVIBE_HOST_API;
const token = process.env.VERCEL_TOKEN;
const org = process.env.VERCEL_ORG_ID;
const project = process.env.VERCEL_PROJECT_ID;

function log(entry) {
  if (process.env.HYPERVIBE_FAKE_CLI_LOG) appendFileSync(process.env.HYPERVIBE_FAKE_CLI_LOG, `${JSON.stringify(entry)}\n`);
}

async function call(method, path, body) {
  const url = new URL(`${api}${path}`);
  if (org?.startsWith("team_")) url.searchParams.set("teamId", org);
  const res = await fetch(url, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  return { status: res.status, ok: res.ok, data: text ? JSON.parse(text) : null };
}

function refuse(message) {
  console.error(`Error: ${message}`);
  process.exitCode = 1;
}

const environmentOf = () => (argv.find((a) => a.startsWith("--environment=")) ?? "").slice("--environment=".length);

async function main() {
  if (!api || !/^http:\/\/127\.0\.0\.1:\d+$/.test(api)) return refuse("the fake command line needs HYPERVIBE_HOST_API on the loopback");
  if (!token) return refuse("no VERCEL_TOKEN");
  if (!org || !project) return refuse("You specified neither VERCEL_ORG_ID nor VERCEL_PROJECT_ID");
  const [verb, ...rest] = argv;
  log({ verb, args: argv, gitPresent: existsSync(join(process.cwd(), ".git")) });

  // As the real one: `pull` and `env pull` load the project through the account first (/v2/user),
  // which a key limited to a project may not read (vercel/vercel#17506, measured on 28/09/2026
  // with 60.1.3); `deploy` does not. A script that goes back to pulling with such a key fails here.
  const loadProject = async () => {
    const me = await call("GET", "/v2/user");
    if (!me.ok) return false;
    return (await call("GET", `/v9/projects/${encodeURIComponent(project)}`)).ok;
  };
  const NO_SETTINGS = "Could not retrieve Project Settings. To link your Project, remove the `.vercel` directory and deploy again.";

  if (verb === "pull") {
    if (!(await loadProject())) return refuse(NO_SETTINGS);
    mkdirSync(".vercel", { recursive: true });
    writeFileSync(join(".vercel", "project.json"), JSON.stringify({ projectId: project, orgId: org, settings: { framework: "nextjs" } }));
    writeFileSync(join(".vercel", `.env.${environmentOf()}.local`), 'A_PULLED_VALUE="it must not stay"\n');
    console.error(`Downloaded project settings to .vercel/project.json`);
    return;
  }

  if (verb === "deploy") {
    const passed = {};
    const meta = {};
    for (let i = 0; i < rest.length; i += 1) {
      if (rest[i] === "--env" || rest[i] === "--build-env") {
        const name = rest[++i];
        if (name.includes("=")) return refuse(`a value was given as an argument (${name.split("=")[0]}): the fake refuses it, the real one would accept it`);
        passed[name] = process.env[name] ?? null;
      } else if (rest[i] === "--meta") {
        const [k, ...v] = rest[++i].split("=");
        meta[k] = v.join("=");
      }
    }
    log({ verb: "deploy-env", received: passed, meta });
    const r = await call("POST", "/_fake/cli-deploy", { production: rest.includes("--prod"), meta });
    if (!r.ok) return refuse(`Deployment failed (${r.status})`);
    console.error("Deploying...");
    console.log(r.data.url);
    return;
  }

  if (verb === "env" && rest[0] === "pull") {
    const file = rest[1];
    const environment = environmentOf();
    if (!(await loadProject())) return refuse(NO_SETTINGS);
    const r = await call("GET", `/v10/projects/${encodeURIComponent(project)}/env`);
    if (!r.ok) return refuse(`Could not pull the variables (${r.status})`);
    const lines = [];
    for (const e of (r.data.envs ?? []).filter((x) => (x.target ?? []).includes(environment) && !x.gitBranch)) {
      const one = e.type === "sensitive" ? null : await call("GET", `/v1/projects/${encodeURIComponent(project)}/env/${encodeURIComponent(e.id)}`);
      lines.push(`${e.key}="${one?.ok && one.data?.decrypted ? one.data.value ?? "" : ""}"`);
    }
    writeFileSync(file, `# Created by the fake command line\n${lines.join("\n")}\n`);
    return;
  }

  refuse(`the fake command line does not know: ${argv.join(" ")}`);
}

await main();
