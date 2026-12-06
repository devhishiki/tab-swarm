import { RoomIdSchema } from "@tab-swarm/shared";
import type { FastifyInstance } from "fastify";
import type { Guards } from "../guards.js";
import type { RoomService } from "../room-service.js";

/** Administrative room endpoints: list active rooms and revoke one. */
export function registerRoomRoutes(
  app: FastifyInstance,
  deps: { guards: Guards; rooms: RoomService },
): void {
  app.get("/api/rooms", { preHandler: deps.guards.requireAdmin }, async () => ({
    rooms: deps.rooms.summaries(),
  }));

  app.delete<{ Params: { roomId: string } }>(
    "/api/rooms/:roomId",
    { preHandler: deps.guards.requireAdmin },
    async (request, reply) => {
      const roomId = RoomIdSchema.safeParse(request.params.roomId);
      if (!roomId.success) {
        return reply.code(400).send({ error: "invalid-request" });
      }
      if (!deps.rooms.closeRoom(roomId.data, "revoked", request.user?.email)) {
        return reply.code(404).send({ error: "not-found" });
      }
      return reply.code(204).send();
    },
  );
}
