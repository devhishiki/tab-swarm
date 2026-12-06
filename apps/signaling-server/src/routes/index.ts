import type { FastifyInstance } from "fastify";
import type { AuditLogger } from "../audit.js";
import type { Guards } from "../guards.js";
import type { AllowlistRepository } from "../repository.js";
import type { RoomService } from "../room-service.js";
import type { IceConfig } from "../turn.js";
import { registerAllowlistRoutes } from "./allowlist.js";
import { registerHealthRoute } from "./health.js";
import { registerIceServerRoutes } from "./ice-servers.js";
import { registerRoomRoutes } from "./rooms.js";

export type RouteDeps = {
  guards: Guards;
  rooms: RoomService;
  allowlist: AllowlistRepository;
  ice: IceConfig;
  audit?: AuditLogger;
  onRevokeEmail?: (email: string) => Promise<void> | void;
};

/** Every HTTP route is registered here, one module per feature. */
export function registerRoutes(app: FastifyInstance, deps: RouteDeps): void {
  registerHealthRoute(app);
  registerRoomRoutes(app, deps);
  registerAllowlistRoutes(app, deps);
  registerIceServerRoutes(app, deps);
}
