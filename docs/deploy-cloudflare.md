# The hosted server on Cloudflare

The same tools as the bundle, as a remote MCP server in one Cloudflare Worker. There is nothing to install: a client that knows the URL finds the sign-in page by itself.

```
https://claude.warp23.io/mcp
```

## Connect

**Claude (web, desktop, mobile):** Settings → Connectors → Add custom connector, and paste the URL. Leave the OAuth client fields empty.

**Claude Code:**

```bash
claude mcp add --transport http claude-platform https://claude.warp23.io/mcp
```

Then run `/mcp` and choose Authenticate.

The Worker runs in one of two ways:

| | Keys held by the Worker | Keys entered by each person |
|---|---|---|
| Turned on by | `ORGANIZATIONS` is set | `ORGANIZATIONS` is not set |
| Who can connect | People in `ALLOWED_USERS`, signed in through Cloudflare Access | Anyone with a working key |
| Sign-in page | Choose organizations and what is allowed. Nothing to type. | Enter a Claude API key, an Admin API key or both |
| Organizations | Several in one connection; every call names one | The one the keys belong to |

`https://claude.warp23.io` holds its keys.

Either way the page asks what the connection may do:

| Box | Allows | Default |
|---|---|---|
| Read | Every read tool | Always on |
| Create and change | The write tier, including running agents and prompts, which costs money | Ticked |
| Permanent changes | The destructive tier: archive, delete, remove people, turn off API keys | Not ticked |

To change a box, disconnect the connector and connect it again.

## Several organizations

With more than one organization connected, every tool takes a required `organization` argument. There is no default, so a call cannot land in the wrong one. The views have a switcher. To compare organizations, the tool is called once for each.

A tool is offered only for organizations that have the key it needs. With Admin API keys alone that is usage, cost, members, invites, workspaces, rate limits, API keys and the activity log. Add an organization's Claude API key and the agents, sessions, vaults, files and models tools appear for it.

### Set it up

1. Put Cloudflare Access in front of the sign-in page before the first deploy: a self-hosted application for `<host>/authorize`, with a policy that allows the people who may connect. Only that path. Clients call the rest of the server without a browser.
2. Set the secrets. They are secrets and not `vars` because `wrangler.jsonc` is public:

   | Secret | Value |
   |---|---|
   | `ORGANIZATIONS` | `acme=Acme Inc, labs=Acme Labs`. An ID is lower-case letters and digits. |
   | `ALLOWED_USERS` | Email addresses, comma-separated |
   | `ACCESS_TEAM_DOMAIN` | `<team>.cloudflareaccess.com` |
   | `ACCESS_AUD` | The Access application's audience tag |
   | `ACME_ADMIN_API_KEY` | That organization's Admin API key |
   | `ACME_API_KEY`, `ACME_WORKSPACE_ID` | Optional: its Claude API key, and a default workspace |

   ```bash
   npx wrangler secret put ACME_ADMIN_API_KEY
   ```

3. Deploy, then run `ant_test_connection` from a client.

A mistake in `ORGANIZATIONS`, an empty `ALLOWED_USERS` or a missing Access setting stops sign-in. It never falls back to the page that asks for keys.

### Change it later

- **Replace or add a key:** `wrangler secret put` again. It is used from the next call and nobody reconnects.
- **Remove a person:** take them out of `ALLOWED_USERS` and the Access policy. Connections they already have stop at once.
- **Add an organization:** extend `ORGANIZATIONS`, set its key, and reconnect to tick it.

## Skills

The playbooks are served through the [MCP Skills extension](https://modelcontextprotocol.io/extensions/skills/overview), so clients that support it list them by name, such as `/claude-platform:ant-usage-cost` in Claude Code. Other clients get the same text from `ant_list_playbooks` and `ant_get_playbook`.

## What differs from the bundle

- The Worker cannot run the `ant` CLI. It sends the HTTPS request the CLI would have sent. `src/worker/routes.ts` maps the two, and `npm run worker:check` replays requests recorded from the real CLI against it.
- Agents, environments, deployments, sessions, batches and skills are given inline instead of as a file path.
- Vault secrets are typed on a one-time page. The tool returns the link; the secret never enters the conversation. The page lists every address the secret will be sent to. Read them before typing: the model filled them in.
- Files from the user's computer are uploaded on a one-time page, and files that are not short text are downloaded from one, after a click.
- Service account and workload identity federation tools are missing. Those endpoints refuse API keys and need an `org:admin` sign-in from the CLI. `ant_run_command` is missing too.
- Approval dialogs appear in clients that speak the 2026-07-28 MCP protocol and support them. In others, the client's own tool approval, `confirm: true` and the boxes on the sign-in page still apply.

## How keys are kept

Where the Worker holds the keys:

- They are Worker secrets, encrypted at rest and not readable back from Cloudflare. A connection stores who signed in and which organizations they chose, never a key.
- Access checks the person, and the Worker verifies Access's signed assertion itself before it shows the page or accepts an answer.
- Each change is logged with the person, the tool and the organization. Never the arguments.

Where each person enters their own:

- The Worker has no key of its own. Each request runs on the keys of the person who connected.
- Keys are stored in Workers KV, encrypted with a key that only that connection's token can unwrap. Reading the store is not enough to read them. A connection that is not used for 30 days is deleted with its keys.

Both ways:

- Whoever can deploy this Worker, or edit it in the Cloudflare account it runs in, could change its code to capture keys. That is everyone with Workers write access to the account.
- Only access tokens this server issued are accepted. A Claude key sent as a bearer token is refused, as the MCP authorization specification requires.
- One-time links are encrypted with a key that only the link holds, work for ten minutes, and stop working once a secret or file has been submitted. A download link can be reopened until it expires. Anyone who has the link can use it. A key that the Claude API rejects cannot create one.
- Keys are sent only to `api.anthropic.com`, in a header. Logs hold tool names and outcomes, never arguments, results or keys.
- Only `claude.ai`, `claude.com` and apps on the user's own computer can be connected. Add hosts to `ALLOWED_REDIRECT_HOSTS` to allow others.

To cut off a connection at once, delete its keys in the Claude Console.

Each address may open 60 sign-in, registration and one-time pages a minute, and each connection may make 300 requests a minute.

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

That is enough for people to enter their own keys. To hold the keys instead, follow [Several organizations](#several-organizations); it works for one organization too.

`npm run worker:pack` writes the whole upload to `dist/worker.json` (metadata and modules) for deploying through a tool that calls the Cloudflare API when Wrangler cannot sign in.

Change the `routes` entry in `wrangler.jsonc` to your own host, or remove it and set `workers_dev` to `true`. `PUBLIC_ORIGIN` has to match. Keep one address: Access covers a host name, so a second one would be a way around it.

## Develop

```bash
npm run worker:dev     # local server on workerd
npm run worker:check   # type check and offline tests
npm run worker:types   # after changing bindings or vars in wrangler.jsonc
```

The tests run the built Worker in Miniflare against a fake Claude API. Below Node 22 only the request replay runs.
