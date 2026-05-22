# ATC MCP Server — Technical Report

## 1. Scheduling Approach and Key Decisions

### Two-phase model: submit then schedule

Flights are not assigned resources at submission time. `submit_flight` only validates inputs (duplicate ID, out-of-range runway, missing dependency) and adds the flight to an in-memory queue with status `unscheduled`. Resource assignment happens exclusively in `generate_schedule`, which wipes all previous slot assignments and recomputes from scratch. This makes the schedule globally consistent: rerunning the generator after adding more flights or changing priorities always produces a coherent result, with no leftover slots from a previous run leaking into the new one.

### Topological sort with priority-aware ordering (Kahn's algorithm)

Flight dependencies create a directed acyclic graph (DAG): if FL301 depends on FL300, FL300 must be scheduled before FL301 can receive its earliest-start time. The scheduler uses Kahn's algorithm to process flights in a valid dependency order while preserving priority ordering within each "wave" of newly-unblocked flights.

The sort key is a three-tuple `[priorityRank, requestedTime, id]`:

- `priorityRank` maps `high → 0`, `medium → 1`, `low → 2`
- `requestedTime` breaks priority ties by preferred slot
- `id` is a final tiebreaker to guarantee identical output for identical inputs

Kahn's algorithm maintains a ready queue (all flights with in-degree zero, i.e., no unresolved dependencies). After each flight is processed, its dependents whose in-degree drops to zero are merged into the ready queue in sorted order. The merge uses a standard two-pointer merge rather than a re-sort to keep the queue always in order without O(n log n) overhead per step.

If a cycle is detected (flights remain unprocessed after the main loop), those flights are marked `unscheduled` with reason `"Circular dependency detected"` and excluded from slot assignment.

### Earliest-slot assignment: linear scan

For each flight processed in topological order, the scheduler computes an `earliest` time:

```
earliest = max(flight.requestedTime, dep₁.scheduledTime + DEPENDENCY_BUFFER_MIN, dep₂.scheduledTime + DEPENDENCY_BUFFER_MIN, ...)
```

It then scans each runway's existing slots in ascending time order, pushing a `candidate` time forward whenever it would violate a separation constraint:

```
for each slot on the runway (sorted by time):
  sep = requiredSeparation(slot.phase, newPhase)
  if candidate >= slot.time + sep → no conflict, continue
  if candidate ≤ slot.time − sep → safely before this slot, stop
  otherwise                      → push candidate to slot.time + sep
```

This is a single O(n) pass. Correctness relies on slots being sorted: once `candidate` is safely before a slot, all later slots are also safely in the future, so we can break early.

The same scan is run against each available runway and the runway yielding the earliest `candidate` is selected. If `runwayRequirement` is set, only that runway is tried. If no runway finds a slot within `MAX_SCHEDULING_HORIZON_MIN` of the requested time, the flight is marked `unscheduled` with a descriptive reason.

### Separation rules

Three separation values are configured independently:

| Transition | Variable |
|---|---|
| takeoff → takeoff | `RUNWAY_SEPARATION_TAKEOFF_MIN` |
| landing → landing | `RUNWAY_SEPARATION_LANDING_MIN` |
| takeoff → landing, landing → takeoff | `RUNWAY_SEPARATION_MIXED_MIN` |

Mixed operations carry the highest default separation (4 min vs. 2 and 3), reflecting real-world wake-turbulence and go-around safety margins.

### Gate assignment

Gates are assigned to landing flights only. The scheduler finds the lowest-numbered gate that is free during the window `[arrivalTime, arrivalTime + GATE_TURNAROUND_MIN]`. Takeoff flights do not consume a gate slot; the model assumes a departing aircraft vacates its gate before the scheduling window begins.

`GROUND_CREW_COUNT` is read from the environment and validated but is not yet enforced as a scheduling constraint. Extending the scheduler to cap concurrent ground operations to this count would require treating crew as a pooled resource with the same slot-finding pattern used for runways and gates.

### Cancellation cascade

Cancelling a flight runs a depth-first traversal of the dependency graph. Every scheduled flight that, directly or transitively, listed the cancelled flight as a dependency is marked `unscheduled` and has its runway and gate slots released. The freed slots become immediately available for the next `generate_schedule` call, which can then attempt to reschedule the affected flights without the cancelled dependency.

### Bottleneck analysis

`analyze_bottleneck` uses memoized depth-first search over the dependency graph restricted to scheduled flights. For each flight it computes the longest chain (by hop count) ending at that flight, tracking the chain member IDs and the earliest scheduled time in the chain. The result identifies the sequence of connected flights that spans the greatest number of hops, along with the total elapsed wall-clock minutes from the first to the last operation in that chain.

---

## 2. Tools and Techniques

### Language and runtime

**TypeScript 5** with `"module": "Node16"` and `"moduleResolution": "Node16"`. This configuration requires `.js` extensions on all relative imports (TypeScript rewrites them at compile time), which is the correct approach for native ESM output. Adding `"type": "module"` to `package.json` enables Node.js to treat the compiled `.js` files as ES modules.

### MCP SDK

**`@modelcontextprotocol/sdk` v1.x** — the official TypeScript SDK for building MCP servers. `McpServer` provides the `tool()` and `resource()` registration APIs. The stdio transport (`StdioServerTransport`) is used so the server can be spawned as a subprocess by any MCP host (Claude Desktop, Claude Code CLI, custom clients).

### Input validation

**Zod** validates all tool inputs at the MCP layer. Schema definitions are inlined alongside each `server.tool()` call, keeping parameter documentation, types, and validation in one place. The environment configuration is also validated with Zod (`z.coerce.number()` handles string-typed environment variables automatically), and the process exits with a clear error message on startup if any variable is invalid.

### Test runner

**tsx** is used to run `src/test-scenarios.ts` directly without a compilation step. `tsx` resolves `.js` imports to their `.ts` counterparts at runtime, which is necessary when running TypeScript source under `"module": "Node16"`. The original plan was to use `ts-node`, but its ESM loader does not perform this `.js → .ts` remapping, causing a runtime `ERR_MODULE_NOT_FOUND` error (see section 3).

---

## 3. What Worked Well and What Did Not

### What worked well

**Clean separation of submission and scheduling.** Having `submit_flight` do nothing but validate and enqueue, while `generate_schedule` owns all resource assignment, made the logic easy to reason about. Rerunning the scheduler from scratch on each call eliminated an entire class of stale-state bugs that would arise from incremental updates.

**Kahn's algorithm for dependency ordering.** Kahn's algorithm naturally detects cycles (flights that never reach in-degree zero) and produces the processing order as a side-effect of the cycle check. Integrating priority ordering into the ready queue made the sort deterministic without a separate pre-sort step.

**Linear slot scan.** The single-pass slot finder is both correct and cache-friendly. It avoids building interval trees or sorted sets; the sorted slot list per runway is sufficient because slots are only inserted in chronological order within a single `generate_schedule` run (earlier flights in topological order generally get earlier slots).

**Zod for environment and tool validation.** Coercing environment variables through a Zod schema with defaults meant the server could start cleanly without a `.env` file and still report precise errors when an invalid value was provided.

**Cascade cancellation.** Modelling the cascade as a recursive DFS meant it handled arbitrary dependency depths without special-casing. Releasing slots immediately on cancellation ensured the freed runway time was available to the next schedule run.

### What did not work

**The status-filter bug in `topoSortByPriority`.** The original implementation ended with `return result.filter(f => f.status !== "unscheduled")`. Because `generateSchedule` resets every flight's status to `"unscheduled"` before calling the sort, this filter silently discarded every successfully sorted flight and returned an empty array. No flights were ever passed to `scheduleSingleFlight`, so the schedule always showed zero scheduled flights with no error. The fix was to remove the filter entirely — flights with circular dependencies are never added to `result` in the first place, so no filtering is needed.

**ts-node ESM compatibility.** The project uses `"module": "Node16"` with `.js` import extensions, which is the correct TypeScript ESM setup. However, `ts-node`'s ESM loader (`--esm` mode) does not remap `.js` imports to their `.ts` counterparts at runtime, producing `ERR_MODULE_NOT_FOUND` when the compiled `.js` files do not yet exist. Switching to `tsx` resolved this: tsx handles the `.js → .ts` remapping transparently, making it a drop-in replacement for `ts-node` in ESM TypeScript projects.

**`GROUND_CREW_COUNT` is not enforced.** The variable is documented, validated, and stored in config, but the scheduler never checks it when assigning operations. A complete implementation would treat ground crews as a pooled resource: each landing or takeoff consumes one crew for a fixed duration, and the scheduler would have to find a slot where both a runway and a crew are simultaneously available. This was left out of scope for the initial implementation.
