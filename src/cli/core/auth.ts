import crypto from "node:crypto";
import { z } from "zod";

export const AuthStatusOptionsSchema = z.object({
  config: z
    .string()
    .refine((s) => s.trim().length > 0, { message: "config must not be empty" })
    .optional(),
});

export type AuthStatusOptions = z.infer<typeof AuthStatusOptionsSchema>;

export function generateSecureToken(): string {
  return crypto.randomBytes(32).toString("hex");
}
