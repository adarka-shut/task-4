# ATC MCP Server

An [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server that models an Air Traffic Control scheduling system. It exposes tools for submitting flights, generating optimized schedules, cancelling operations, and diagnosing dependency bottlenecks — all accessible to any MCP-compatible client or AI agent.

---

## Table of Contents

- [Project Description](#project-description)
- [Requirements](#requirements)
- [Installation and Build](#installation-and-build)
- [Environment Variables](#environment-variables)
- [Running the Server](#running-the-server)
- [Connecting an MCP Client](#connecting-an-mcp-client)
- [Tools Reference](#tools-reference)
- [Resources Reference](#resources-reference)
- [Running the Test Scenarios](#running-the-test-scenarios)

---

## Project Description

The server maintains an in-memory flight queue and computes a full schedule on demand. Scheduling respects:

- **Priority ordering** — high-priority flights are assigned runway slots before medium and low ones.
- **Runway separation buffers** — minimum time gaps between consecutive takeoffs, landings, and mixed operations on the same runway.
- **Flight dependencies** — a flight can declare that it must not depart until another flight has landed, with an additional configurable buffer.
- **Runway requirements** — a flight can be pinned to a specific runway; if that runway cannot accommodate it within the scheduling horizon, the flight is marked unscheduled with an explanation.
- **Gate assignment** — landing flights are automatically assigned the lowest-numbered available gate for the duration of their turnaround.

All scheduling results are deterministic: identical inputs always produce identical output.

---

## Requirements

- Node.js 18 or later
- npm 9 or later

---

## Installation and Build

```bash
# 1. Install dependencies
npm install

# 2. Compile TypeScript to dist/
npm run build
```

The compiled server is written to `dist/index.js`.

---

## Environment Variables

Copy `.env.example` to `.env` and adjust values as needed. All variables are optional — the defaults listed below are used if a variable is absent or `.env` is not loaded.

| Variable | Default | Description |
|---|---|---|
| `RUNWAY_COUNT` | `3` | Number of runways available at the airport. Runway numbers are `1` through `RUNWAY_COUNT`. |
| `GATE_COUNT` | `20` | Total number of passenger gates. Gate numbers are `1` through `GATE_COUNT`. |
| `GROUND_CREW_COUNT` | `10` | Number of ground crew teams. Informational; not yet enforced as a scheduling constraint. |
| `RUNWAY_SEPARATION_TAKEOFF_MIN` | `2` | Minimum minutes required between two consecutive **takeoff** operations on the same runway. |
| `RUNWAY_SEPARATION_LANDING_MIN` | `3` | Minimum minutes required between two consecutive **landing** operations on the same runway. |
| `RUNWAY_SEPARATION_MIXED_MIN` | `4` | Minimum minutes required between a **takeoff** and a **landing** (in either order) on the same runway. Must be ≥ both `RUNWAY_SEPARATION_TAKEOFF_MIN` and `RUNWAY_SEPARATION_LANDING_MIN` to avoid ambiguity. |
| `GATE_TURNAROUND_MIN` | `45` | How many minutes a gate is considered occupied after an arrival. The gate is released for the next flight after this window. |
| `DEPENDENCY_BUFFER_MIN` | `5` | Extra minutes added after a dependency flight's scheduled time before a dependent flight may begin. Models passenger transfer time, baggage handling, etc. |
| `MAX_SCHEDULING_HORIZON_MIN` | `180` | How far into the future (relative to each flight's requested time) the scheduler may push a slot before declaring the flight unschedulable. |

All values must be positive numbers. `RUNWAY_COUNT` and `GATE_COUNT` must be positive integers.

---

## Running the Server

The server communicates over **stdio** using the MCP protocol. Start it with:

```bash
# From compiled output (production)
npm start

# Or directly with the TypeScript runner (development)
npx tsx src/index.ts
```

The server prints `ATC MCP Server running on stdio` to stderr when ready. All MCP traffic goes through stdin/stdout.

---

## Connecting an MCP Client

### Claude Desktop

Add the following block to your Claude Desktop configuration file
(`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS):

```json
{
  "mcpServers": {
    "atc": {
      "command": "node",
      "args": ["/absolute/path/to/task-4/dist/index.js"]
    }
  }
}
```

Replace the path with the absolute path to the compiled `dist/index.js`. Restart Claude Desktop after saving.

### Claude Code (CLI)

```bash
claude mcp add atc node /absolute/path/to/task-4/dist/index.js
```

### Generic stdio client

Any MCP client that supports the stdio transport can connect by spawning the process:

```
node /absolute/path/to/task-4/dist/index.js
```

and piping JSON-RPC messages to its stdin.

---

## Tools Reference

Tools follow a two-phase workflow: **submit** flights individually, then call **generate_schedule** once to compute the optimal assignment.

---

### `submit_flight`

Add a single flight to the scheduling queue. The flight is not assigned a runway or gate until `generate_schedule` is called.

**Input parameters**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Unique identifier for this flight (e.g. `"FL001"`). Must not already exist in the queue. |
| `callsign` | `string` | Yes | Human-readable callsign (e.g. `"UAL123"`). |
| `phase` | `"landing"` \| `"takeoff"` | Yes | Whether the flight is arriving or departing. |
| `priority` | `"high"` \| `"medium"` \| `"low"` | No | Scheduling priority. Defaults to `"medium"`. |
| `requestedTime` | `string` (ISO 8601) | Yes | The preferred operation time. The scheduler may push this later but never earlier. |
| `dependencies` | `string[]` | No | IDs of flights that must be scheduled before this one. Defaults to `[]`. All referenced IDs must already be in the queue. |
| `runwayRequirement` | `integer` | No | Pin this flight to a specific runway number. If omitted, any runway may be used. |

**Returns** `{ success: boolean, message: string }`

---

### `generate_schedule`

Compute (or recompute) the full schedule for all non-cancelled flights. Previous slot assignments are discarded and rebuilt from scratch. Results are deterministic for identical queue state and configuration.

**Input parameters** — none

**Returns**

```json
{
  "scheduled": 4,
  "unscheduled": 1,
  "cancelled": 0,
  "results": [
    {
      "id": "FL001",
      "callsign": "UAL123",
      "status": "scheduled",
      "scheduledTime": "2025-01-01T06:00:00.000Z",
      "assignedRunway": 1,
      "assignedGate": 3
    },
    {
      "id": "FL005",
      "callsign": "DAL999",
      "status": "unscheduled",
      "reason": "All runways occupied within 180-minute horizon"
    }
  ]
}
```

---

### `get_airport_status`

Return a snapshot of the current airport state: flight counts by status, per-runway slot usage, gate availability, and the reason each unscheduled flight could not be placed.

**Input parameters** — none

**Returns**

```json
{
  "scheduledCount": 4,
  "unscheduledCount": 1,
  "cancelledCount": 0,
  "unscheduledReasons": [
    { "id": "FL005", "callsign": "DAL999", "reason": "No gate available at scheduled arrival time" }
  ],
  "runwayUsage": [
    { "runway": 1, "slotCount": 2, "nextAvailableAfter": "2025-01-01T06:08:00.000Z" },
    { "runway": 2, "slotCount": 2, "nextAvailableAfter": "2025-01-01T06:10:00.000Z" },
    { "runway": 3, "slotCount": 0, "nextAvailableAfter": null }
  ],
  "availableGates": 18
}
```

`nextAvailableAfter` is the earliest time any operation (takeoff or landing) can be assigned to that runway after the last scheduled slot, based on the most conservative applicable separation rule.

---

### `cancel_flight`

Mark a flight as cancelled, release its runway and gate slots, and cascade: any scheduled flight that listed the cancelled flight as a dependency is automatically marked unscheduled with an explanation. Call `generate_schedule` again to attempt to reschedule the affected flights without the cancelled dependency.

**Input parameters**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | ID of the flight to cancel. |

**Returns**

```json
{
  "success": true,
  "message": "Flight FL001 (UAL123) cancelled.",
  "affectedFlights": ["FL002", "FL004"]
}
```

`affectedFlights` lists every flight (at any depth of the dependency tree) that was unscheduled as a result.

---

### `analyze_bottleneck`

Find the longest dependency chain among currently scheduled flights. The chain is measured by hop count; ties are broken by total wall-clock duration. Useful for identifying which sequence of connected flights is driving the overall schedule length.

**Input parameters** — none

**Returns**

```json
{
  "chain": ["FL300", "FL301", "FL302"],
  "totalDurationMin": 55,
  "flightDetails": [
    { "id": "FL300", "callsign": "FL300", "scheduledTime": "2025-01-01T06:00:00.000Z" },
    { "id": "FL301", "callsign": "FL301", "scheduledTime": "2025-01-01T06:35:00.000Z" },
    { "id": "FL302", "callsign": "FL302", "scheduledTime": "2025-01-01T06:55:00.000Z" }
  ]
}
```

`totalDurationMin` is the elapsed time from the first flight's scheduled time to the last, in minutes. If no flights are scheduled, all fields are empty/zero.

---

## Resources Reference

Resources expose read-only, structured data about the current state of the scheduler. They are updated immediately after each `generate_schedule` or `cancel_flight` call.

---

### `atc://flight-queue`

All flights currently in the system, sorted by priority (high first) then by requested time, then by ID. Includes flights at every status: `scheduled`, `unscheduled`, and `cancelled`.

**MIME type:** `application/json`

**Schema per entry**

| Field | Type | Description |
|---|---|---|
| `id` | `string` | Flight identifier. |
| `callsign` | `string` | Flight callsign. |
| `phase` | `string` | `"landing"` or `"takeoff"`. |
| `priority` | `string` | `"high"`, `"medium"`, or `"low"`. |
| `status` | `string` | `"scheduled"`, `"unscheduled"`, or `"cancelled"`. |
| `requestedTime` | `string` | ISO 8601 requested operation time. |
| `scheduledTime` | `string?` | ISO 8601 assigned time (present only when `status` is `"scheduled"`). |
| `assignedRunway` | `number?` | Assigned runway number (present only when `status` is `"scheduled"`). |
| `assignedGate` | `number?` | Assigned gate number for landings (present only when `status` is `"scheduled"`). |
| `dependencies` | `string[]` | IDs of flights this flight depends on. |
| `runwayRequirement` | `number?` | Pinned runway number, if any. |
| `unscheduledReason` | `string?` | Human-readable explanation (present only when `status` is `"unscheduled"`). |

---

### `atc://runway-status`

Per-runway breakdown of scheduled operations and runway availability.

**MIME type:** `application/json`

**Schema per entry**

| Field | Type | Description |
|---|---|---|
| `runway` | `number` | Runway number (`1` through `RUNWAY_COUNT`). |
| `slots` | `object[]` | Ordered list of scheduled operations on this runway. Each slot has `flightId`, `callsign`, `time` (ISO 8601), and `phase`. |
| `nextAvailableAfter` | `string?` | ISO 8601 timestamp of the earliest time any new operation can be placed on this runway, accounting for the most conservative separation rule after the last slot. `null` if the runway has no scheduled operations. |

---

### `atc://operation-timeline`

A flat, chronologically ordered list of all scheduled runway operations across all runways. Suitable for rendering a Gantt-style view or for feeding into a downstream display system.

**MIME type:** `application/json`

**Schema per entry**

| Field | Type | Description |
|---|---|---|
| `time` | `string` | ISO 8601 scheduled operation time. |
| `flightId` | `string` | Flight identifier. |
| `callsign` | `string` | Flight callsign. |
| `phase` | `string` | `"landing"` or `"takeoff"`. |
| `runway` | `number` | Assigned runway. |
| `gate` | `number?` | Assigned gate (landings only). |
| `status` | `string` | Current flight status. |

---

## Running the Test Scenarios

Three validation scenarios are included in `src/test-scenarios.ts`:

| Scenario | What it tests |
|---|---|
| Morning Rush | Four flights with mixed priorities are scheduled; priority ordering and runway separation are verified. |
| Heavy Hauler | A flight with an impossible runway requirement (`99999`) is rejected with a clear reason at submit time. |
| Connecting Flight | A departure that depends on an arrival is held until the arrival is complete plus the dependency buffer. |

```bash
npm test
```
