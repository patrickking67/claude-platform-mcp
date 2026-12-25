# The hosted server on Cloudflare

The same tools as the bundle, as a remote MCP server in one Cloudflare Worker. There is nothing to install: a client that knows the URL finds the sign-in page by itself.

```
https://claude-platform-mcp.warp23.workers.dev/mcp
```

## Connect

**Claude (web, desktop, mobile):** Settings → Connectors → Add custom connector, and paste the URL. Leave the OAuth client fields empty.

**Claude Code:**

```bash
claude mcp add --transport http claude-platform https://claude-platform-mcp.warp23.workers.dev/mcp
```

Then run `/mcp` and choose Authenticate.

The sign-in page asks for a Claude API key, an Admin API key, or both, and what the connection may do:

| Box | Allows | Default |
|---|---|---|
| Read | Every read tool | Always on |
| Create and change | The write tier, including running agents and prompts, which costs money | Ticked |
| Permanent changes | The destructive tier: archive, delete, remove people, turn off API keys | Not ticked |

Each key is checked with one read-only call before it is accepted. To change a key or a box, disconnect the connector and connect it again.

An organization-level Claude API key also needs a workspace ID, on the sign-in page or as `workspace_id` on each call.

### Without a browser

Scripts can send the key itself. This is read-only unless `X-Allow` asks for more.

| Header | Value |
|---|---|
| `Authorization` | `Bearer <Claude API key>`, or the Admin API key if that is the only one |
| `X-Admin-Api-Key` | Admin API key, optional |
| `X-Workspace-Id` | `wrkspc_...`, optional |
| `X-Allow` | `write`, or `write,destructive` |

## What differs from the bundle

- The Worker cannot run the `ant` CLI. It sends the HTTPS request the CLI would have sent. `src/worker/routes.ts` maps the two, and `npm run worker:check` replays requests recorded from the real CLI against it.
- Agents, environments, deployments, sessions, batches and skills are given inline instead of as a file path.
- Vault secrets are typed on a one-time page. The tool returns the link; the secret never enters the conversation. The page lists every address the secret will be sent to. Read them before typing: the model filled them in.
- Files from the user's computer are uploaded on a one-time page, and files that are not short text are downloaded from one, after a click.
- Service account and workload identity federation tools are missing. Those endpoints refuse API keys and need an `org:admin` sign-in from the CLI. `ant_run_command` is missing too.
- Approval dialogs appear in clients that speak the 2026-07-28 MCP protocol and support them. In others, the client's own tool approval, `confirm: true` and the boxes on the sign-in page still apply.

## How keys are kept

- The Worker has no key of its own. Each request runs on the keys of the person who connected.
- Keys are stored in Workers KV, encrypted with a key that only that connection's token can unwrap. Reading the store is not enough to read them. A connection that is not used for 30 days is deleted with its keys.
- Whoever can deploy this Worker could change its code to capture keys. Trust that person, or deploy your own copy.
- One-time links are encrypted the same way, work for ten minutes, and stop working once a secret or file has been submitted. A download link can be reopened until it expires. Anyone who has the link can use it. A key that the Claude API rejects cannot create one.
- Keys are sent only to `api.anthropic.com`, in a header. Logs hold tool names and outcomes, never arguments, results or keys.
- Only `claude.ai`, `claude.com` and apps on the user's own computer can be connected. Add hosts to `ALLOWED_REDIRECT_HOSTS` to allow others.

To cut off a connection at once, delete its keys in the Claude Console.

Each address may open 60 sign-in, registration and one-time pages a minute, and make 300 calls a minute that carry a key in the header.

## Deploy your own copy

You need Node 22 and a Cloudflare account.

1. Create the KV namespace and put its ID in `wrangler.jsonc`:

   ```bash
   npx wrangler kv namespace create claude-platform-mcp-oauth
   ```

2. In `wrangler.jsonc`, set `account_id`, and set `PUBLIC_ORIGIN` to the URL the Worker will have. Tokens are bound to that URL, so changing it later signs everyone out.
3. Test and deploy:

   ```bash
   npm run worker:deploy
   ```

4. Open `<origin>/healthz`. It answers `{"status":"ok"}` with the version.

There are no secrets to set.

`npm run worker:pack` writes the whole upload to `dist/worker.json` (metadata and modules) for deploying through a tool that calls the Cloudflare API when Wrangler cannot sign in.

### Custom domain

Add a `routes` entry with `"custom_domain": true`, change `PUBLIC_ORIGIN` to match, and set `workers_dev` to `false` so there is one address.

## Develop

```bash
npm run worker:dev     # local server on workerd
npm run worker:check   # type check and offline tests
npm run worker:types   # after changing bindings or vars in wrangler.jsonc
```

The tests run the built Worker in Miniflare against a fake Claude API. Below Node 22 only the request replay runs.
