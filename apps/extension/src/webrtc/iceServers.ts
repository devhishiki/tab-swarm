import { z } from "zod";

const IceServerSchema = z.object({
  urls: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
  username: z.string().min(1).optional(),
  credential: z.string().min(1).optional(),
});

const IceServersResponseSchema = z.object({
  iceServers: z.array(IceServerSchema),
});

export class IceServerFetchError extends Error {
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "IceServerFetchError";
    this.status = status;
  }
}

/**
 * Fetch ephemeral STUN/TURN ICE server configuration from the signaling server.
 * Fails closed on auth/network/schema errors and never invents fallback servers.
 */
export async function fetchIceServers(
  signalingUrl: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<RTCIceServer[]> {
  if (!token) {
    throw new IceServerFetchError("Authentication token is required.", 401);
  }

  const baseUrl = signalingUrl.replace(/\/+$/, "");
  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}/api/ice-servers`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
  } catch (err) {
    throw new IceServerFetchError(
      err instanceof Error
        ? `Failed to fetch ICE servers: ${err.message}`
        : "Failed to fetch ICE servers.",
    );
  }

  if (!response.ok) {
    throw new IceServerFetchError(
      `ICE server request rejected (HTTP ${response.status}).`,
      response.status,
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new IceServerFetchError(
      "ICE server response was not valid JSON.",
      response.status,
    );
  }

  const parsed = IceServersResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new IceServerFetchError(
      "ICE server response failed schema validation.",
      response.status,
    );
  }

  return parsed.data.iceServers.map((server) => ({
    urls: server.urls,
    ...(server.username !== undefined ? { username: server.username } : {}),
    ...(server.credential !== undefined
      ? { credential: server.credential }
      : {}),
  }));
}
