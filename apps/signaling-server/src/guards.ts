import type { FastifyReply, FastifyRequest } from "fastify";
import {
  type AuthenticatedUser,
  type Authenticator,
  isAuthorized,
  parseBearerToken,
} from "./auth.js";
import type { RateLimiter } from "./rate-limit.js";
import type { AllowlistRepository } from "./repository.js";

declare module "fastify" {
  interface FastifyRequest {
    user?: AuthenticatedUser;
  }
}

type Guard = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;

export type Guards = {
  /** Authenticated and (admin or allowlisted); otherwise 401 / 403. */
  requireAuthorized: Guard;
  /** Authenticated administrator; otherwise 401 / 403. */
  requireAdmin: Guard;
};

export type GuardDeps = {
  authenticator: Authenticator;
  allowlist: AllowlistRepository;
  limiter: RateLimiter;
};

/** Fail-closed HTTP guards: every failure path denies, and no response echoes input. */
export function createGuards(deps: GuardDeps): Guards {
  const authenticate = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<AuthenticatedUser | undefined> => {
    const token = parseBearerToken(request.headers.authorization);
    const user =
      token === undefined
        ? undefined
        : await deps.authenticator(token).catch(() => undefined);
    if (user === undefined) {
      await reply.code(401).send({ error: "unauthorized" });
      return undefined;
    }
    if (!deps.limiter.allow(user.email)) {
      await reply.code(429).send({ error: "rate-limited" });
      return undefined;
    }
    request.user = user;
    return user;
  };

  return {
    async requireAdmin(request, reply) {
      const user = await authenticate(request, reply);
      if (user !== undefined && !user.admin) {
        await reply.code(403).send({ error: "forbidden" });
      }
    },
    async requireAuthorized(request, reply) {
      const user = await authenticate(request, reply);
      if (user === undefined) return;
      const allowed = await isAuthorized(user, deps.allowlist).catch(
        () => false,
      );
      if (!allowed) await reply.code(403).send({ error: "forbidden" });
    },
  };
}
