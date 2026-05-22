import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { ATCScheduler } from "./scheduler.js";

const scheduler = new ATCScheduler();

const server = new McpServer({
  name: "atc-mcp-server",
  version: "1.0.0",
});

// ─── Tools ────────────────────────────────────────────────────────────────────

server.tool(
  "submit_flight",
  "Add a flight to the scheduling queue. Call generate_schedule afterwards to compute the full schedule.",
  {
    id: z.string().describe("Unique flight identifier"),
    callsign: z.string().describe("Flight callsign (e.g. UAL123)"),
    phase: z.enum(["landing", "takeoff"]).describe("Flight phase"),
    priority: z.enum(["high", "medium", "low"]).default("medium").describe("Scheduling priority"),
    requestedTime: z.string().datetime().describe("Requested operation time (ISO 8601)"),
    dependencies: z
      .array(z.string())
      .default([])
      .describe("IDs of flights that must be scheduled before this one"),
    runwayRequirement: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Minimum required runway length in meters (omit for any runway)"),
  },
  async ({ id, callsign, phase, priority, requestedTime, dependencies, runwayRequirement }) => {
    const result = scheduler.submitFlight(
      id,
      callsign,
      phase,
      priority,
      new Date(requestedTime),
      dependencies,
      runwayRequirement
    );
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  }
);

server.tool(
  "generate_schedule",
  "Compute the full schedule for all queued flights, replacing the previous schedule. Flights are sorted by priority (high → medium → low) and scheduled to satisfy separation buffers and dependency constraints.",
  {},
  async () => {
    const result = scheduler.generateSchedule();
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  }
);

server.tool(
  "get_airport_status",
  "Return counts of scheduled/unscheduled/cancelled flights, per-runway slot usage, available gates, and reasons why flights could not be scheduled.",
  {},
  async () => {
    const status = scheduler.getStatus();
    return { content: [{ type: "text", text: JSON.stringify(status, null, 2) }] };
  }
);

server.tool(
  "cancel_flight",
  "Mark a flight as cancelled and unschedule any flights that depended on it.",
  {
    id: z.string().describe("ID of the flight to cancel"),
  },
  async ({ id }) => {
    const result = scheduler.cancelFlight(id);
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  }
);

server.tool(
  "analyze_bottleneck",
  "Find the longest dependency chain among scheduled flights and return the chain, each flight's scheduled time, and the total duration from first to last operation in minutes.",
  {},
  async () => {
    const result = scheduler.analyzeBottleneck();
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  }
);

// ─── Resources ────────────────────────────────────────────────────────────────

server.resource(
  "flight-queue",
  "atc://flight-queue",
  {
    description:
      "All flights in the system, including scheduled, unscheduled, and cancelled, sorted by priority then requested time.",
    mimeType: "application/json",
  },
  async (_uri) => {
    const flights = scheduler.getFlightQueue().map((f) => ({
      id: f.id,
      callsign: f.callsign,
      phase: f.phase,
      priority: f.priority,
      status: f.status,
      requestedTime: f.requestedTime.toISOString(),
      scheduledTime: f.scheduledTime?.toISOString(),
      assignedRunway: f.assignedRunway,
      assignedGate: f.assignedGate,
      dependencies: f.dependencies,
      runwayRequirement: f.runwayRequirement,
      unscheduledReason: f.unscheduledReason,
    }));
    return {
      contents: [
        {
          uri: "atc://flight-queue",
          mimeType: "application/json",
          text: JSON.stringify(flights, null, 2),
        },
      ],
    };
  }
);

server.resource(
  "runway-status",
  "atc://runway-status",
  {
    description:
      "Per-runway slot list and next available time after the last scheduled operation.",
    mimeType: "application/json",
  },
  async (_uri) => {
    const status = scheduler.getRunwayStatus();
    return {
      contents: [
        {
          uri: "atc://runway-status",
          mimeType: "application/json",
          text: JSON.stringify(status, null, 2),
        },
      ],
    };
  }
);

server.resource(
  "operation-timeline",
  "atc://operation-timeline",
  {
    description:
      "Chronological list of all scheduled runway operations with assigned runway, gate, and flight details.",
    mimeType: "application/json",
  },
  async (_uri) => {
    const timeline = scheduler.getTimeline();
    return {
      contents: [
        {
          uri: "atc://operation-timeline",
          mimeType: "application/json",
          text: JSON.stringify(timeline, null, 2),
        },
      ],
    };
  }
);

// ─── Bootstrap ────────────────────────────────────────────────────────────────

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("ATC MCP Server running on stdio");
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
