#!/usr/bin/env node
/**
 * A stand-in for the `ant` binary, used by `npm run smoke` through the
 * ANT_MCPB_BINARY override.
 *
 * It prints the argv it was handed as a JSON array and exits 0. Because the
 * server returns a child's stdout as the tool result, this makes the exact
 * command line a tool builds assertable from outside the process — which is the
 * only way to test argv encoding without calling the real platform.
 */

const argv = process.argv.slice(2);

// `--smoke-fail` simulates a CLI that dies without writing anything, which is
// the branch where the server has to describe the failure itself. That
// description is the one place a command line is echoed back.
if (argv.includes("--smoke-fail")) process.exit(3);

process.stdout.write(JSON.stringify(argv));
