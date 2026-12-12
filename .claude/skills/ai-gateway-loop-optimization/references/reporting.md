# Explain the delta

Report the fixed conditions and sample, before/after values with denominators, predicted cause, near-match result, caller permissions, calls/results/errors, final answer and remaining uncertainty.

- “Do not explain” can provoke empty-output recovery. Suggestion Mode can arrive after visible completion. Identify both by input rather than elapsed time. Check the suggestion sentinel and compare `queue-operation` timestamps before blaming retries.
- Rotation drops early events. Check `maxBytes` and backups; incomplete logs can't supply a session denominator. Run sequentially or correlate by time window, not persistent raw IDs.
- A fixture that never reached the provider isn't a failed model trial. Count exclusions separately and keep actual provider failures visible.
- Verify router/server closure for standalone runs and the isolated processes for host runs. An intentional shutdown can return 137 or 144; check whether the process actually exited.
