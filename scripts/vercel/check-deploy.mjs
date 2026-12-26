#!/usr/bin/env node
// check-deploy.mjs - Kept at this address for the notes and habits that still point here.
// The waiter is scripts/host/wait-deploy.mjs, whichever host runs the site: same flags, same
// JSON answer, same exit codes (0 ready, 1 failed, 2 timeout, 3 not configured). Without
// --sha nor --id it now waits for the deployment of HEAD, never for "the latest one".

import { main } from "../host/wait-deploy.mjs";

await main(process.argv.slice(2));
