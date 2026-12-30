/**
 * MCP Apps: the one UI resource this server ships.
 *
 * A tool that names this resource in `_meta.ui.resourceUri` is rendered by a
 * supporting host (Claude Desktop lists such tools as "interactive") inside a
 * sandboxed iframe, fed with the tool's result. A host without MCP Apps ignores
 * the metadata and shows the same result as text.
 *
 * The page is static and self-contained: no external script, style or network
 * request. Its only CSP allowance is Claude's font host, for Anthropic Sans. It holds no data and no
 * credential. Everything it shows arrives as a tool result that has already
 * been through `redact()`, and it writes that data to the DOM as text only.
 * It calls read tools and nothing else; `npm run unit` asserts those points.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import viewHtml from "./view.html";

export const VIEW_URI = "ui://claude-platform/view.html";
export const VIEW_MIME = "text/html;profile=mcp-app";

export function registerUi(server: McpServer): void {
  server.registerResource(
    "claude-platform-view",
    VIEW_URI,
    {
      title: "Claude Platform view",
      description: "Interactive view for ant_view_usage, ant_view_costs, ant_view_resources and ant_view_workspaces.",
      mimeType: VIEW_MIME,
    },
    async () => ({
      contents: [
        {
          uri: VIEW_URI,
          mimeType: VIEW_MIME,
          text: viewHtml,
          // No connect origins. The one resource origin is Claude's font host, so the
          // view can load Anthropic Sans from hostContext.styles.css.fonts.
          _meta: { ui: { csp: { connectDomains: [], resourceDomains: ["https://assets.claude.ai"] }, prefersBorder: false } },
        },
      ],
    }),
  );
}
