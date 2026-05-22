import { z } from "zod";

const envSchema = z.object({
  RUNWAY_COUNT: z.coerce.number().int().positive().default(3),
  GATE_COUNT: z.coerce.number().int().positive().default(20),
  GROUND_CREW_COUNT: z.coerce.number().int().positive().default(10),
  RUNWAY_SEPARATION_TAKEOFF_MIN: z.coerce.number().positive().default(2),
  RUNWAY_SEPARATION_LANDING_MIN: z.coerce.number().positive().default(3),
  RUNWAY_SEPARATION_MIXED_MIN: z.coerce.number().positive().default(4),
  GATE_TURNAROUND_MIN: z.coerce.number().positive().default(45),
  DEPENDENCY_BUFFER_MIN: z.coerce.number().positive().default(5),
  MAX_SCHEDULING_HORIZON_MIN: z.coerce.number().positive().default(180),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment configuration:", parsed.error.format());
  process.exit(1);
}

export const config = parsed.data;

export type Config = typeof config;
