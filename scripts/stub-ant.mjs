#!/usr/bin/env node
/**
 * A stand-in for the `ant` binary, used by `npm run smoke` and `npm run unit`
 * through the ANT_MCPB_BINARY override.
 *
 * It prints the argv it was handed as a JSON array and exits 0. Because the
 * server returns a child's stdout as the tool result, this makes the exact
 * command line a tool builds assertable from outside the process — which is the
 * only way to test argv encoding without calling the real platform.
 *
 * When ANT_STUB_LOG names a file, every invocation is also appended to it as one
 * JSON line, so a test can prove that a refused call spawned nothing.
 */

import { appendFileSync } from "node:fs";

const argv = process.argv.slice(2);

if (process.env.ANT_STUB_LOG) appendFileSync(process.env.ANT_STUB_LOG, `${JSON.stringify(argv)}\n`);
// Which workspace header the CLI would send, so a test can prove workspace_id
// travels in the environment and never in argv.
if (process.env.ANT_STUB_ENV_LOG) appendFileSync(process.env.ANT_STUB_ENV_LOG, `${process.env.ANTHROPIC_WORKSPACE_ID ?? ""}\n`);

// Which credentials and settings the child was given. Every value in a test is fake.
if (process.env.ANT_STUB_CHILD_LOG) {
  const { ANTHROPIC_API_KEY = "", ANTHROPIC_WORKSPACE_ID = "" } = process.env;
  const leaked = Object.keys(process.env).filter((name) => name.startsWith("ANT_MCPB_"));
  appendFileSync(process.env.ANT_STUB_CHILD_LOG, `${JSON.stringify({ argv, key: ANTHROPIC_API_KEY, workspace: ANTHROPIC_WORKSPACE_ID, leaked })}\n`);
}

// `--smoke-fail` simulates a CLI that dies without writing anything, which is
// the branch where the server has to describe the failure itself. That
// description is the one place a command line is echoed back.
if (argv.includes("--smoke-fail")) process.exit(3);

// The org:admin token path expects a bare token on stdout. This one is fake and
// only ever reaches a stubbed fetch in scripts/unit-entry.ts.
if (argv[0] === "auth" && argv[1] === "print-credentials") {
  process.stdout.write(`stub-org-admin-token-not-real-${argv[argv.indexOf("--profile") + 1]}`);
  process.exit(0);
}

process.stdout.write(JSON.stringify(argv));
