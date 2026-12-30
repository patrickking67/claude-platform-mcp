# Security policy

## Supported versions

Only the latest release on `main` gets fixes.

| Version | Supported |
|---|---|
| 0.4.x | Yes |
| < 0.4 | No |

## Reporting a vulnerability

Report privately through GitHub: <https://github.com/patrickking67/claude-platform-mcp/security/advisories/new>. Do not open a public issue.

Include the tool name, the arguments (with any key, token or real ID removed), what happened, and what you expected.

## Scope

In scope:

- A way to run an `ant` subcommand that is not on the allowlist, or to get a shell
- A state-changing tool that runs without `confirm: true`
- A secret reaching argv, a log line, a URL or a tool result
- `ant_run_command` sending credentials to a host the user did not configure
- Reading or writing a local file outside what a tool documents
- On the hosted server: one person's request using another's keys, a key or vault secret readable in storage, logs or a page, or a change running outside what was allowed at sign-in

Out of scope:

- Vulnerabilities in the `ant` CLI or the Claude API themselves. Report those to Anthropic.
- Anything that needs the attacker to already control the user's machine or bundle settings.

## Response

This is a personal project. Expect an acknowledgement within 7 days and a fix or a decision within 30 days for confirmed issues.
