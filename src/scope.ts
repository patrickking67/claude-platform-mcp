/**
 * Per-request settings and secrets.
 *
 * The stdio server has one user, so its settings come from the environment once
 * and stay put. The Worker serves many people from one process, and each
 * request carries its own keys. AsyncLocalStorage keeps those apart: inside
 * `requestScope.run(...)` the `config` object reads this request's settings and
 * the redactor uses this request's secrets, and nothing outside the scope can
 * see either.
 *
 * A scope replaces the install-time settings completely. The two are never
 * merged, so a value set on the host cannot fill in for one a caller left out.
 */

import { AsyncLocalStorage } from "node:async_hooks";

import type { Config } from "./config.js";

export interface RequestScope {
  config: Config;
  /** Literal values the redactor scrubs from this request's output. */
  secrets: Set<string>;
  /** Write tools registered for this request, which depend on the connection. */
  writeTools: string[];
}

export const requestScope = new AsyncLocalStorage<RequestScope>();
