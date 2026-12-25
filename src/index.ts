#!/usr/bin/env node
/**
 * claude-platform-mcpb — an MCPB bundle around the local `ant` CLI.
 *
 * The server does not talk to the Claude Developer Platform itself. It builds
 * argv arrays and hands them to the `ant` binary already installed on this
 * machine, which resolves credentials from the user's own local auth state. That
 * is the whole reason this ships as a local bundle rather than a remote server:
 * there is no key to hand over, because the session already exists on disk.
 */

// server.js first: import order decides module order in the bundle, and
// keeping it stable keeps the committed server/index.js diff readable.
import { createServer } from "./server.js";

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { INSTALL_HINT, resolveAntBinary } from "./binary.js";

const server = createServer();

// One diagnostic line on stderr at startup. stdout belongs to the transport, and
// no configuration value is ever printed — only whether the binary was found.
if (!resolveAntBinary()) {
  process.stderr.write(
    `[claude-platform] ant CLI not found on PATH or in the usual install locations. Tools will return an install hint until it is available. ${INSTALL_HINT}\n`,
  );
}

const transport = new StdioServerTransport();
await server.connect(transport);
