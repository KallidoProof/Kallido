# Measure use of fleet summaries

On `/fleet/overview`, an operator can open the record summary for a member. When an Umami tracker is present, the page emits two events. The summary remains usable when analytics is unavailable.

| Observation | Event or dimension |
| --- | --- |
| Fleet overview pageview | Page visit to `/fleet/overview` |
| Operator opens the summary | `fleet.summary.opened` with `location: fleet_overview` |
| A request finishes | `fleet.summary.loaded` with the same location and an outcome and attempt label |

Use `outcome: success` and `outcome: failure` to count completed requests by result. For a given query, `attempt: initial` means no preceding failure. After a failure, later attempts carry `attempt: retry` even when they succeed. A fresh query starts a new sequence.

Compare opens with pageviews to measure use. Compare failed initial requests with successful retries to investigate recovery. One person can generate multiple requests, and a cached result can be reopened. Report the observation period and the counts used as denominators. An empty sample cannot establish a failure rate.

Keep wallet addresses, account identifiers, record IDs and document text out of event dimensions. [Client analytics wrapper](../client/src/lib/analytics.ts)
