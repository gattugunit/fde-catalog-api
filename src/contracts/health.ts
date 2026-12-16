import { z } from "zod";

export const HealthSchema = z.object({
  status: z.enum(["ok", "shutting_down"]),
  uptimeSeconds: z.number(),
});
