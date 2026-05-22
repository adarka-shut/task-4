export type FlightPhase = "landing" | "takeoff";
export type FlightStatus = "scheduled" | "unscheduled" | "cancelled";
export type FlightPriority = "high" | "medium" | "low";

export interface Flight {
  id: string;
  callsign: string;
  phase: FlightPhase;
  priority: FlightPriority;
  requestedTime: Date;
  status: FlightStatus;
  unscheduledReason?: string;
  dependencies: string[];
  runwayRequirement?: number; // minimum required runway length in meters
  // Set after scheduling:
  scheduledTime?: Date;
  assignedRunway?: number;
  assignedGate?: number;
}

export interface RunwaySlot {
  runway: number;
  time: Date;
  flightId: string;
  phase: FlightPhase;
}

export interface GateSlot {
  gate: number;
  arrivalTime: Date;
  departureTime: Date;
  flightId: string;
}

export interface ScheduleResult {
  scheduled: number;
  unscheduled: number;
  cancelled: number;
  results: Array<{
    id: string;
    callsign: string;
    status: FlightStatus;
    scheduledTime?: string;
    assignedRunway?: number;
    assignedGate?: number;
    reason?: string;
  }>;
}

export interface CancelResult {
  success: boolean;
  message: string;
  affectedFlights: string[];
}

export interface AirportStatus {
  scheduledCount: number;
  unscheduledCount: number;
  cancelledCount: number;
  unscheduledReasons: Array<{ id: string; callsign: string; reason: string }>;
  runwayUsage: Array<{ runway: number; lengthM: number; slotCount: number; nextAvailableAfter: string | null }>;
  availableGates: number;
}

export interface BottleneckResult {
  chain: string[];
  totalDurationMin: number;
  flightDetails: Array<{ id: string; callsign: string; scheduledTime: string }>;
}

export interface RunwayStatus {
  runway: number;
  lengthM: number;
  slots: Array<{ flightId: string; callsign: string; time: string; phase: FlightPhase }>;
  nextAvailableAfter: string | null;
}

export interface TimelineEntry {
  time: string;
  flightId: string;
  callsign: string;
  phase: FlightPhase;
  runway: number;
  gate?: number;
  status: FlightStatus;
}
