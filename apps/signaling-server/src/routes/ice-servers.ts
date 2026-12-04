import type { FastifyInstance } from "fastify";
import type { Guards } from "../guards.js";
import { buildIceServers, type IceConfig } from "../turn.js";

/** Short-lived STUN/TURN configuration for authorized participants. */
export function registerIceServerRoutes(
  app: FastifyInstance,
  deps: { guards: Guards; ice: IceConfig; now?: () => number },
): void {
  app.get(
    "/api/ice-servers",
    { preHandler: deps.guards.requireAuthorized },
    async (_request, reply) => {
      // Credentials are per-request and expire; never let a cache keep them.
      reply.header("Cache-Control", "no-store");
      return { iceServers: buildIceServers(deps.ice, deps.now?.()) };
    },
  );
}
