# Test the claimed saving

Repeated bytes may be cached or required for stateless replay. Check `store:false`, `defer_loading`, reference resolution and the actual catalog before trimming fields. A dropped callable tool or an upstream 400 can look like a win in byte counts.

Keep provider logic in the gateway's `src/upstream/<provider>/` and client translation in `src/downstream/harness/<client>/`. Optimize only exact matches: a native response that can't represent the requested range isn't equivalent to a ranged read. Shell approximations also change filesystem and search behavior.

## Retry failures that look successful

- **Mixed attempts:** find the first unreplayable output in the client encoder. Buffer replay-safe lead events per attempt, discard those from a retried attempt and flush the terminal one. Setup or reasoning events alone may not commit the response.
- **Too many calls:** independent fetch and stream budgets multiply. Share one request budget and try failure across phases. Mutation replay needs an execution receipt, idempotency key and duplicate suppression.
- **Stuck `next()` or socket:** cancellation must reach the initial read, retry delay and fetch. Exercise caller abort, iterator `return()` and `throw()` while waiting.
- **Lost failure evidence:** count failures where attempts are discarded. A downstream logger can't recover them. Check for duplicate successes and leaked payloads.

Repeat the target and a near-match; exercise auxiliary/no-tool input for host classification, failed results for conversion and concurrency for correlation. Use focused probes where the runner lacks the shape. Run affected package tests, typecheck, build and `git diff --check`; rebuild dependent Console wiring when involved.
