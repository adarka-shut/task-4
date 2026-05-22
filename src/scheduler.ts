import { config, getRunwayLength } from "./config.js";
import type {
  AirportStatus,
  BottleneckResult,
  CancelResult,
  Flight,
  FlightPhase,
  FlightPriority,
  GateSlot,
  RunwaySlot,
  RunwayStatus,
  ScheduleResult,
  TimelineEntry,
} from "./types.js";

const PRIORITY_RANK: Record<FlightPriority, number> = { high: 0, medium: 1, low: 2 };

function flightSortKey(f: Flight): [number, number, string] {
  return [PRIORITY_RANK[f.priority], f.requestedTime.getTime(), f.id];
}

function compareFlights(a: Flight, b: Flight): number {
  const ka = flightSortKey(a);
  const kb = flightSortKey(b);
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] < kb[i]) return -1;
    if (ka[i] > kb[i]) return 1;
  }
  return 0;
}

export class ATCScheduler {
  private runwaySlots: RunwaySlot[] = [];
  private gateSlots: GateSlot[] = [];
  private flights: Map<string, Flight> = new Map();

  submitFlight(
    id: string,
    callsign: string,
    phase: FlightPhase,
    priority: FlightPriority,
    requestedTime: Date,
    dependencies: string[],
    runwayRequirement?: number
  ): { success: boolean; message: string } {
    if (this.flights.has(id)) {
      return { success: false, message: `Flight ${id} already exists in queue.` };
    }
    // Validate dependencies exist
    for (const depId of dependencies) {
      if (!this.flights.has(depId)) {
        return { success: false, message: `Dependency ${depId} not found in queue.` };
      }
    }
    this.flights.set(id, {
      id,
      callsign,
      phase,
      priority,
      requestedTime,
      status: "unscheduled",
      dependencies,
      runwayRequirement,
    });
    return { success: true, message: `Flight ${callsign} (${id}) added to queue.` };
  }

  generateSchedule(): ScheduleResult {
    // Reset all non-cancelled flights
    for (const flight of this.flights.values()) {
      if (flight.status !== "cancelled") {
        flight.status = "unscheduled";
        flight.scheduledTime = undefined;
        flight.assignedRunway = undefined;
        flight.assignedGate = undefined;
        flight.unscheduledReason = undefined;
      }
    }
    this.runwaySlots = [];
    this.gateSlots = [];

    // Topological sort respecting priority for deterministic ordering
    const order = this.topoSortByPriority();

    for (const flight of order) {
      this.scheduleSingleFlight(flight);
    }

    const all = Array.from(this.flights.values());
    return {
      scheduled: all.filter((f) => f.status === "scheduled").length,
      unscheduled: all.filter((f) => f.status === "unscheduled").length,
      cancelled: all.filter((f) => f.status === "cancelled").length,
      results: all.sort(compareFlights).map((f) => ({
        id: f.id,
        callsign: f.callsign,
        status: f.status,
        scheduledTime: f.scheduledTime?.toISOString(),
        assignedRunway: f.assignedRunway,
        assignedGate: f.assignedGate,
        reason: f.unscheduledReason,
      })),
    };
  }

  cancelFlight(id: string): CancelResult {
    const flight = this.flights.get(id);
    if (!flight) {
      return { success: false, message: `Flight ${id} not found.`, affectedFlights: [] };
    }
    if (flight.status === "cancelled") {
      return { success: false, message: `Flight ${id} is already cancelled.`, affectedFlights: [] };
    }

    flight.status = "cancelled";
    this.removeFlightSlots(id);

    const affected: string[] = [];
    this.cascadeCancel(id, affected);

    return {
      success: true,
      message: `Flight ${id} (${flight.callsign}) cancelled.`,
      affectedFlights: affected,
    };
  }

  getStatus(): AirportStatus {
    const all = Array.from(this.flights.values());
    const unscheduled = all.filter((f) => f.status === "unscheduled");
    const now = new Date();

    const runwayUsage = Array.from({ length: config.RUNWAY_COUNT }, (_, i) => {
      const runway = i + 1;
      const slots = this.runwaySlots
        .filter((s) => s.runway === runway)
        .sort((a, b) => b.time.getTime() - a.time.getTime());
      const last = slots[0];
      return {
        runway,
        lengthM: getRunwayLength(runway),
        slotCount: slots.length,
        nextAvailableAfter: last ? this.nextAvailableAfterSlot(last).toISOString() : null,
      };
    });

    const occupiedGates = new Set(
      this.gateSlots.filter((g) => g.departureTime > now).map((g) => g.gate)
    );

    return {
      scheduledCount: all.filter((f) => f.status === "scheduled").length,
      unscheduledCount: unscheduled.length,
      cancelledCount: all.filter((f) => f.status === "cancelled").length,
      unscheduledReasons: unscheduled.map((f) => ({
        id: f.id,
        callsign: f.callsign,
        reason: f.unscheduledReason ?? "Unknown",
      })),
      runwayUsage,
      availableGates: config.GATE_COUNT - occupiedGates.size,
    };
  }

  analyzeBottleneck(): BottleneckResult {
    const memo = new Map<string, { length: number; chain: string[]; startTime: Date }>();

    const compute = (id: string): { length: number; chain: string[]; startTime: Date } | null => {
      if (memo.has(id)) return memo.get(id)!;
      const flight = this.flights.get(id);
      if (!flight || flight.status !== "scheduled" || !flight.scheduledTime) return null;

      let best: { length: number; chain: string[]; startTime: Date } | null = null;
      for (const depId of flight.dependencies) {
        const r = compute(depId);
        if (r && (!best || r.length > best.length)) best = r;
      }

      const result = best
        ? { length: best.length + 1, chain: [...best.chain, id], startTime: best.startTime }
        : { length: 1, chain: [id], startTime: flight.scheduledTime };

      memo.set(id, result);
      return result;
    };

    let longestChainInfo: { length: number; chain: string[]; startTime: Date } | null = null;
    let longestFlight: Flight | null = null;

    for (const flight of this.flights.values()) {
      if (flight.status !== "scheduled") continue;
      const result = compute(flight.id);
      if (result && (!longestChainInfo || result.length > longestChainInfo.length)) {
        longestChainInfo = result;
        longestFlight = flight;
      }
    }

    if (!longestChainInfo || !longestFlight?.scheduledTime) {
      return { chain: [], totalDurationMin: 0, flightDetails: [] };
    }

    const totalDurationMin =
      (longestFlight.scheduledTime.getTime() - longestChainInfo.startTime.getTime()) / 60_000;

    return {
      chain: longestChainInfo.chain,
      totalDurationMin,
      flightDetails: longestChainInfo.chain.map((id) => {
        const f = this.flights.get(id)!;
        return { id: f.id, callsign: f.callsign, scheduledTime: f.scheduledTime!.toISOString() };
      }),
    };
  }

  getFlightQueue(): Flight[] {
    return Array.from(this.flights.values()).sort(compareFlights);
  }

  getRunwayStatus(): RunwayStatus[] {
    return Array.from({ length: config.RUNWAY_COUNT }, (_, i) => {
      const runway = i + 1;
      const slots = this.runwaySlots
        .filter((s) => s.runway === runway)
        .sort((a, b) => a.time.getTime() - b.time.getTime())
        .map((s) => ({
          flightId: s.flightId,
          callsign: this.flights.get(s.flightId)?.callsign ?? s.flightId,
          time: s.time.toISOString(),
          phase: s.phase,
        }));

      const lastSlot = this.runwaySlots
        .filter((s) => s.runway === runway)
        .sort((a, b) => b.time.getTime() - a.time.getTime())[0];

      return {
        runway,
        lengthM: getRunwayLength(runway),
        slots,
        nextAvailableAfter: lastSlot ? this.nextAvailableAfterSlot(lastSlot).toISOString() : null,
      };
    });
  }

  getTimeline(): TimelineEntry[] {
    return this.runwaySlots
      .slice()
      .sort((a, b) => a.time.getTime() - b.time.getTime())
      .map((slot) => {
        const flight = this.flights.get(slot.flightId);
        const gate = this.gateSlots.find((g) => g.flightId === slot.flightId)?.gate;
        return {
          time: slot.time.toISOString(),
          flightId: slot.flightId,
          callsign: flight?.callsign ?? slot.flightId,
          phase: slot.phase,
          runway: slot.runway,
          gate,
          status: flight?.status ?? "scheduled",
        };
      });
  }

  // --- Private helpers ---

  /**
   * Kahn's topological sort that preserves priority ordering within each
   * "ready" wave, giving deterministic results for identical inputs.
   */
  private topoSortByPriority(): Flight[] {
    const nonCancelled = Array.from(this.flights.values()).filter(
      (f) => f.status !== "cancelled"
    );

    // Map each flight to how many of its non-cancelled deps are unprocessed
    const inDegree = new Map<string, number>();
    // dependents[A] = flights that list A as a dependency
    const dependents = new Map<string, string[]>();

    for (const f of nonCancelled) {
      inDegree.set(f.id, 0);
      dependents.set(f.id, []);
    }

    for (const f of nonCancelled) {
      for (const depId of f.dependencies) {
        if (!this.flights.has(depId) || this.flights.get(depId)!.status === "cancelled") continue;
        inDegree.set(f.id, (inDegree.get(f.id) ?? 0) + 1);
        dependents.get(depId)?.push(f.id);
      }
    }

    let ready = nonCancelled.filter((f) => inDegree.get(f.id) === 0);
    ready.sort(compareFlights);

    const result: Flight[] = [];
    const processed = new Set<string>();

    while (ready.length > 0) {
      const flight = ready.shift()!;
      result.push(flight);
      processed.add(flight.id);

      const newlyReady: Flight[] = [];
      for (const depId of dependents.get(flight.id) ?? []) {
        const deg = (inDegree.get(depId) ?? 1) - 1;
        inDegree.set(depId, deg);
        if (deg === 0) {
          const f = this.flights.get(depId);
          if (f) newlyReady.push(f);
        }
      }
      if (newlyReady.length > 0) {
        newlyReady.sort(compareFlights);
        // Merge into sorted ready list
        ready = this.mergeSorted(ready, newlyReady);
      }
    }

    // Mark anything not processed as having a circular dependency
    for (const f of nonCancelled) {
      if (!processed.has(f.id)) {
        f.status = "unscheduled";
        f.unscheduledReason = "Circular dependency detected";
      }
    }

    return result;
  }

  private mergeSorted(a: Flight[], b: Flight[]): Flight[] {
    const result: Flight[] = [];
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
      result.push(compareFlights(a[i], b[j]) <= 0 ? a[i++] : b[j++]);
    }
    while (i < a.length) result.push(a[i++]);
    while (j < b.length) result.push(b[j++]);
    return result;
  }

  private scheduleSingleFlight(flight: Flight): void {
    // Compute earliest allowed time from dependencies
    let earliest = flight.requestedTime;

    for (const depId of flight.dependencies) {
      const dep = this.flights.get(depId);
      if (!dep) continue;
      if (dep.status === "cancelled") {
        flight.status = "unscheduled";
        flight.unscheduledReason = `Dependency ${depId} (${dep.callsign}) was cancelled`;
        return;
      }
      if (dep.status !== "scheduled" || !dep.scheduledTime) {
        flight.status = "unscheduled";
        flight.unscheduledReason = `Dependency ${depId} (${dep.callsign}) could not be scheduled`;
        return;
      }
      const depReady = new Date(dep.scheduledTime.getTime() + config.DEPENDENCY_BUFFER_MIN * 60_000);
      if (depReady > earliest) earliest = depReady;
    }

    const horizon = new Date(
      flight.requestedTime.getTime() + config.MAX_SCHEDULING_HORIZON_MIN * 60_000
    );

    // Find the best (earliest) runway slot, filtering by minimum length requirement
    let bestRunway: number | null = null;
    let bestTime: Date | null = null;

    const eligibleRunways = this.eligibleRunwaysByLength(flight.runwayRequirement);
    if (eligibleRunways.length === 0) {
      flight.status = "unscheduled";
      flight.unscheduledReason = `No runway meets the required length of ${flight.runwayRequirement} meters (available: ${this.runwayLengthsSummary()})`;
      return;
    }

    for (const r of eligibleRunways) {
      const t = this.findEarliestSlotOnRunway(r, flight.phase, earliest);
      if (t <= horizon && (bestTime === null || t < bestTime)) {
        bestRunway = r;
        bestTime = t;
      }
    }

    if (bestRunway === null || bestTime === null) {
      flight.status = "unscheduled";
      flight.unscheduledReason = `All eligible runways occupied within ${config.MAX_SCHEDULING_HORIZON_MIN}-minute horizon`;
      return;
    }

    // Assign gate for landings
    let assignedGate: number | undefined;
    if (flight.phase === "landing") {
      const gate = this.findAvailableGate(bestTime);
      if (gate === null) {
        flight.status = "unscheduled";
        flight.unscheduledReason = "No gate available at scheduled arrival time";
        return;
      }
      assignedGate = gate;
      this.gateSlots.push({
        gate,
        arrivalTime: bestTime,
        departureTime: new Date(bestTime.getTime() + config.GATE_TURNAROUND_MIN * 60_000),
        flightId: flight.id,
      });
    }

    this.runwaySlots.push({ runway: bestRunway, time: bestTime, flightId: flight.id, phase: flight.phase });

    flight.status = "scheduled";
    flight.scheduledTime = bestTime;
    flight.assignedRunway = bestRunway;
    flight.assignedGate = assignedGate;
  }

  /**
   * Returns the earliest time ≥ `earliest` at which `runway` is clear for
   * an operation of `phase`, respecting all separation requirements.
   * Processes slots in ascending time order so a single linear pass suffices.
   */
  private findEarliestSlotOnRunway(runway: number, phase: FlightPhase, earliest: Date): Date {
    const slots = this.runwaySlots
      .filter((s) => s.runway === runway)
      .sort((a, b) => a.time.getTime() - b.time.getTime());

    let candidate = earliest.getTime();

    for (const slot of slots) {
      const sep = this.requiredSeparation(slot.phase, phase) * 60_000;
      const slotMs = slot.time.getTime();
      if (candidate >= slotMs + sep) continue;  // slot already in the past
      if (candidate <= slotMs - sep) break;      // safely before this slot
      candidate = slotMs + sep;                  // push past the conflict
    }

    return new Date(candidate);
  }

  private requiredSeparation(prev: FlightPhase, next: FlightPhase): number {
    if (prev === "takeoff" && next === "takeoff") return config.RUNWAY_SEPARATION_TAKEOFF_MIN;
    if (prev === "landing" && next === "landing") return config.RUNWAY_SEPARATION_LANDING_MIN;
    return config.RUNWAY_SEPARATION_MIXED_MIN;
  }

  private findAvailableGate(arrivalTime: Date): number | null {
    const departureTime = new Date(arrivalTime.getTime() + config.GATE_TURNAROUND_MIN * 60_000);
    for (let gate = 1; gate <= config.GATE_COUNT; gate++) {
      const occupied = this.gateSlots.some(
        (s) => s.gate === gate && arrivalTime < s.departureTime && departureTime > s.arrivalTime
      );
      if (!occupied) return gate;
    }
    return null;
  }

  private removeFlightSlots(id: string): void {
    this.runwaySlots = this.runwaySlots.filter((s) => s.flightId !== id);
    this.gateSlots = this.gateSlots.filter((s) => s.flightId !== id);
    const flight = this.flights.get(id);
    if (flight) {
      flight.scheduledTime = undefined;
      flight.assignedRunway = undefined;
      flight.assignedGate = undefined;
    }
  }

  private cascadeCancel(cancelledId: string, affected: string[]): void {
    for (const flight of this.flights.values()) {
      if (!flight.dependencies.includes(cancelledId)) continue;
      if (flight.status === "cancelled") continue;
      if (flight.status === "scheduled") {
        flight.status = "unscheduled";
        flight.unscheduledReason = `Dependency ${cancelledId} was cancelled`;
        this.removeFlightSlots(flight.id);
        affected.push(flight.id);
        this.cascadeCancel(flight.id, affected);
      }
    }
  }

  private eligibleRunwaysByLength(minLengthM?: number): number[] {
    const all = Array.from({ length: config.RUNWAY_COUNT }, (_, i) => i + 1);
    if (minLengthM === undefined) return all;
    return all.filter((r) => getRunwayLength(r) >= minLengthM);
  }

  private runwayLengthsSummary(): string {
    return Array.from({ length: config.RUNWAY_COUNT }, (_, i) => {
      const r = i + 1;
      return `RWY${r}=${getRunwayLength(r)}m`;
    }).join(", ");
  }

  /** Earliest time any operation can follow this slot (conservative: satisfies all phase combos). */
  private nextAvailableAfterSlot(slot: RunwaySlot): Date {
    const maxSep =
      Math.max(
        this.requiredSeparation(slot.phase, "takeoff"),
        this.requiredSeparation(slot.phase, "landing")
      ) * 60_000;
    return new Date(slot.time.getTime() + maxSep);
  }
}
