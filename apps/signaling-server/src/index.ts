import { PROTOCOL_VERSION } from "@tab-swarm/shared";

export function getHealthStatus(): { status: string; version: string } {
  return { status: "ok", version: PROTOCOL_VERSION };
}
