---
name: ant-usage-cost
description: Produces token usage and cost reports for a Claude Platform organization with the Usage and Cost Analytics API, attributed by model, workspace, API key, user, service account, product or Managed Agents agent and session. Use for spend reviews, month-to-date checks, top-consumer questions and chargeback. Needs the Admin API key.
---

# Usage and cost reports

## Pick the tool

- `ant_report_analytics_usage` and `ant_report_analytics_cost`: the default. Attribution by any dimension, ranked or as a time series. Data refreshes about every 4 hours (`data_refreshed_at` says when).
- `ant_report_usage` and `ant_report_costs`: legacy reports, fresher (minutes for usage). Use only for the last few hours.
- `ant_report_claude_code_analytics`: per-user Claude Code productivity metrics.
- `ant_view_usage`: the same data as an interactive dashboard, when the user wants to look rather than read a report.

## Limits that shape every call

- `starting_at` is on or after 2026-01-01 and within the last 365 days. One call spans at most 31 days; split longer ranges and add them up.
- With `time_bucket_width` set, the range needs an `ending_at` (the tool defaults it to now, to the hour). `1m` buckets span at most 24 hours.
- `group_by` takes up to 5 dimensions. On the cost tool, `cost_type` and `token_type` do not count toward the 5.
- Buckets with no usage produce no rows. For a time series, fill missing buckets with zeros, except the most recent ones, whose data may not have arrived.

## Steps

1. Settle the exact UTC range with the user and say it in the report.
2. Totals: `ant_report_analytics_cost` with `group_by ["workspace_id"]` and `limit 1000`.
3. Drivers: `ant_report_analytics_usage` with `group_by ["model"]`, then `["actor"]` with `limit 10` for top consumers.
4. Names: `ant_list_workspaces` with `include_default true`, to show workspace names next to IDs.

## Money

Cost `amount` is a decimal string in cents with six decimals: `"41280.000000"` is $412.80. `amount` is after discounts and before credits; `list_amount` is at list price. Priority Tier commitment usage shows zero token cost. Convert to dollars once, at the end, and do not recompute totals the API already gives.
