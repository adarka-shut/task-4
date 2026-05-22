import { ATCScheduler } from "./scheduler.js";
import { config } from "./config.js";

// Fixed base time for deterministic output
const BASE = new Date("2025-01-01T06:00:00.000Z");
const mins = (n: number) => new Date(BASE.getTime() + n * 60_000);

function banner(title: string): void {
  const line = "═".repeat(62);
  console.log(`\n${line}`);
  console.log(`  ${title}`);
  console.log(line);
}

function section(title: string): void {
  console.log(`\n▸ ${title}`);
}

function pass(msg: string): void {
  console.log(`  ✓ PASS  ${msg}`);
}

function fail(msg: string): void {
  console.log(`  ✗ FAIL  ${msg}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Scenario 1 – Morning Rush
// ─────────────────────────────────────────────────────────────────────────────

banner("Scenario 1 – Morning Rush (4 flights, mixed priority)");

const s1 = new ATCScheduler();

section("Submitting flights");
const submitResults1 = [
  s1.submitFlight("MR001", "UAL100", "landing",  "high",   mins(0), []),
  s1.submitFlight("MR002", "DAL200", "takeoff",  "medium", mins(2), []),
  s1.submitFlight("MR003", "AAL300", "landing",  "low",    mins(4), []),
  s1.submitFlight("MR004", "SWA400", "takeoff",  "low",    mins(6), []),
];
for (const r of submitResults1) {
  console.log(`  ${r.success ? "+" : "!"} ${r.message}`);
}

section("Generating schedule");
const s1schedule = s1.generateSchedule();
console.log(
  `  Scheduled: ${s1schedule.scheduled}  |  Unscheduled: ${s1schedule.unscheduled}  |  Cancelled: ${s1schedule.cancelled}`
);

section("Per-flight results");
const pad = (s: string, n: number) => s.padEnd(n);
console.log(
  `  ${pad("ID", 8)} ${pad("Callsign", 10)} ${pad("Phase", 9)} ${pad("Priority", 9)} ${pad("Status", 12)} ${pad("Runway", 7)} ${pad("Gate", 5)} Scheduled At`
);
console.log("  " + "─".repeat(80));
for (const r of s1schedule.results) {
  const gate   = r.assignedGate   != null ? String(r.assignedGate)   : "—";
  const runway = r.assignedRunway != null ? String(r.assignedRunway) : "—";
  const time   = r.scheduledTime  ? new Date(r.scheduledTime).toISOString().slice(11, 19) + "Z" : "—";
  const reason = r.reason ? `  (${r.reason})` : "";
  console.log(
    `  ${pad(r.id, 8)} ${pad(r.callsign, 10)} ${pad("", 9)} ${pad("", 9)} ${pad(r.status, 12)} ${pad(runway, 7)} ${pad(gate, 5)} ${time}${reason}`
  );
}

section("Airport status after scheduling");
const s1status = s1.getStatus();
console.log(`  Runway usage:`);
for (const ru of s1status.runwayUsage) {
  console.log(`    Runway ${ru.runway}: ${ru.slotCount} slot(s), next free after ${ru.nextAvailableAfter ?? "now"}`);
}
console.log(`  Available gates: ${s1status.availableGates} / ${config.GATE_COUNT}`);

// ─────────────────────────────────────────────────────────────────────────────
// Scenario 2 – Heavy Hauler (impossible runway requirement)
// ─────────────────────────────────────────────────────────────────────────────

banner("Scenario 2 – Heavy Hauler (runwayRequirement=99999, only 1-3 exist)");

const s2 = new ATCScheduler();

section("Submitting CARGO1 with runwayRequirement=99999");
const s2submit = s2.submitFlight(
  "HH001", "CARGO1", "takeoff", "high", mins(0), [], 99999
);
console.log(`  success : ${s2submit.success}`);
console.log(`  message : ${s2submit.message}`);

section("Verification");
if (!s2submit.success && s2submit.message.length > 0) {
  pass(`Flight correctly rejected before entering queue`);
  pass(`Reason surfaced: "${s2submit.message}"`);
} else {
  fail("Flight should have been rejected for an impossible runway");
}

// ─────────────────────────────────────────────────────────────────────────────
// Scenario 3 – Connecting Flight (FL300 → FL301)
// ─────────────────────────────────────────────────────────────────────────────

banner("Scenario 3 – Connecting Flight (FL301 depends on FL300)");

const s3 = new ATCScheduler();

section("Submitting FL300 (arrival) then FL301 (departure, depends on FL300)");
const s3r1 = s3.submitFlight("FL300", "FL300", "landing",  "medium", mins(0), []);
const s3r2 = s3.submitFlight("FL301", "FL301", "takeoff",  "medium", mins(0), ["FL300"]);
console.log(`  FL300: ${s3r1.message}`);
console.log(`  FL301: ${s3r2.message}`);

section("Generating schedule");
const s3schedule = s3.generateSchedule();
console.log(
  `  Scheduled: ${s3schedule.scheduled}  |  Unscheduled: ${s3schedule.unscheduled}  |  Cancelled: ${s3schedule.cancelled}`
);

section("Timeline");
const tl = s3.getTimeline();
for (const e of tl) {
  const gate = e.gate != null ? `, gate ${e.gate}` : "";
  console.log(`  ${e.time.slice(11, 19)}Z  ${e.callsign}  ${e.phase}  runway ${e.runway}${gate}`);
}

section("Dependency-buffer verification");
const fl300 = s3schedule.results.find((r) => r.id === "FL300");
const fl301 = s3schedule.results.find((r) => r.id === "FL301");

if (!fl300?.scheduledTime || !fl301?.scheduledTime) {
  fail("One or both flights were not scheduled");
} else {
  const t300    = new Date(fl300.scheduledTime).getTime();
  const t301    = new Date(fl301.scheduledTime).getTime();
  const diffMin = (t301 - t300) / 60_000;
  const bufMin  = config.DEPENDENCY_BUFFER_MIN;

  console.log(`  FL300 scheduled : ${fl300.scheduledTime}`);
  console.log(`  FL301 scheduled : ${fl301.scheduledTime}`);
  console.log(`  Gap             : ${diffMin.toFixed(1)} min  (required ≥ ${bufMin} min)`);
  console.log();

  if (diffMin >= bufMin) {
    pass(`FL301 departs ${diffMin.toFixed(1)} min after FL300 lands — satisfies ${bufMin}-min dependency buffer`);
  } else {
    fail(`Gap of ${diffMin.toFixed(1)} min is less than the required ${bufMin}-min buffer`);
  }

  if (fl301.assignedRunway != null) {
    pass(`FL301 assigned runway ${fl301.assignedRunway}`);
  } else {
    fail("FL301 has no runway assignment");
  }
}

console.log();
