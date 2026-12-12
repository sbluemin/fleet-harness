---
name: ai-gateway-loop-optimization
description: Optimize AI Gateway provider-loop latency, retries, tool amplification, or cache cost using before/after evidence from the same live workload. Not for general API features or UI-only diagnosis.
---

# AI Gateway Loop Optimization

More provider requests than tool results? A host suggestion, replayed history and a retried request can look like extra tool calls. Count at the layer that actually performed the work.

1. Pick the smallest [execution surface](references/execution.md): standalone router, real caller or full Objective. Live trials spend quota. Use synthetic workloads, payload-free metrics and the task's budget; keep credentials and raw payloads out of reports.
2. [Freeze the workload](references/measurement.md) and pilot the symptom. Start with 3–5 logical operations and, when practical, five successful trials per side. Report exclusions and actual sample sizes.
3. [Change one cause](references/optimization.md) at its source. Predict a metric and a case where the optimization would be wrong. Repeat the baseline and try that near-match.
4. [Interpret the result](references/reporting.md) against errors, permissions, caller results and final output. A smaller body that drops context isn't an improvement. If the remainder is part of the upstream contract, explain it rather than chasing zero.
