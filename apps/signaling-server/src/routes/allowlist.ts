import { MAX_EMAIL_LENGTH } from "@tab-swarm/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AuditLogger } from "../audit.js";
import type { Guards } from "../guards.js";
import type { AllowlistRepository } from "../repository.js";

const EmailSchema = z
  .email()
  .max(MAX_EMAIL_LENGTH)
  .transform((email) => email.toLowerCase());
const AddBodySchema = z.strictObject({ email: EmailSchema });

/** Administrative allowlist management. Entries are stored lower-cased. */
export function registerAllowlistRoutes(
  app: FastifyInstance,
  deps: {
    guards: Guards;
    allowlist: AllowlistRepository;
    audit?: AuditLogger;
    onRevokeEmail?: (email: string) => Promise<void> | void;
  },
): void {
  const preHandler = deps.guards.requireAdmin;

  app.get("/api/allowlist", { preHandler }, async () => ({
    emails: await deps.allowlist.list(),
  }));

  app.post("/api/allowlist", { preHandler }, async (request, reply) => {
    const body = AddBodySchema.safeParse(request.body);
    if (!body.success)
      return reply.code(400).send({ error: "invalid-request" });
    await deps.allowlist.add(body.data.email);
    return reply.code(201).send({ email: body.data.email });
  });

  app.delete<{ Params: { email: string } }>(
    "/api/allowlist/:email",
    { preHandler },
    async (request, reply) => {
      const email = EmailSchema.safeParse(request.params.email);
      if (!email.success)
        return reply.code(400).send({ error: "invalid-request" });
      if (!(await deps.allowlist.remove(email.data))) {
        return reply.code(404).send({ error: "not-found" });
      }
      deps.audit?.access({
        actorEmail: email.data,
        eventType: "access-revoked",
        reason: "allowlist-removed",
      });
      await deps.onRevokeEmail?.(email.data);
      return reply.code(204).send();
    },
  );
}
