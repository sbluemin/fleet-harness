# Measure the same work

A file-sum prompt produced no reasoning items at low effort and very few at medium. It couldn't measure reasoning carry. A puzzle with decoy files elicited reasoning and exposed wrong answers, extra calls and decoy reads. Pilot the behavior at the chosen effort; for serialized changes check actual provider acceptance before repeating a rejected shape.

Keep model ID, effort, prompt, tools and permissions, logging, dispatch timing, sample size and success criteria fixed. Change only the runtime: if the caller reads the patch or mutates its working tree, the prompt context changed too. Check status around trials and separate contaminated runs. Queuing a turn before `turn_ended` changes attachment; compare `queue-operation` and turn times.

## Count at the right layer

| Question | Source | Common misread |
|---|---|---|
| Did a tool run? | Caller transcript: executions, results and errors | A rejected native tool or replayed `function_call` isn't a new execution. |
| What crossed the gateway? | `anthropic.request`, `canonical.request` / `canonical.event`, `<provider>.wire.request` | A tool in the catalog may disappear in conversion. |
| Why another request? | Final actionable input, transport events | Separate initial work, continuations, retries, empty-output recovery, title, suggestions, bookkeeping and probes. |
| Did the turn finish? | Adapter outcome, host timestamps and processes | A segment boundary needn't be a failure; registry state isn't process state. |

Compute caller amplification as calls / logical operations and cache ratio as cached input / input tokens. Include numerators and denominators. Compare requests and bytes by class, schema/instruction bytes, input/cache writes/output/reasoning tokens, failures by kind, wall time per success and relevant park/attach/replay/mismatch/expiry counts. A standalone run has no caller transcript or host lifecycle: mark them unavailable, not zero.
