import {
  type InputEvent,
  parseInputEvent,
  RoomIdSchema,
  type ServerMessage,
} from "@tab-swarm/shared";
import {
  createSignalingClient,
  type SignalingClient,
  type SignalingSocketFactory,
} from "../signaling/signalingClient.js";
import type {
  ConnectionStatus,
  EncryptionStatus,
} from "../state/useExtensionStore.js";
import { fetchIceServers as defaultFetchIceServers } from "./iceServers.js";
import {
  createBrowserPeerConnectionFactory,
  type DataChannelLike,
  INPUT_DATA_CHANNEL_LABEL,
  type PeerConnectionFactory,
  type PeerConnectionLike,
} from "./types.js";

export interface GuestPeerStateSnapshot {
  roomId: string | null;
  hostPeerId: string | null;
  guestPeerId: string | null;
  connectionStatus: ConnectionStatus;
  encryptionStatus: EncryptionStatus;
  error: string | null;
}

export interface GuestPeerManagerDeps {
  fetchIceServers?: typeof defaultFetchIceServers;
  socketFactory?: SignalingSocketFactory;
  peerConnectionFactory?: PeerConnectionFactory;
  onStateChange?: (state: GuestPeerStateSnapshot) => void;
  onRemoteStream?: (stream: MediaStream) => void;
}

export interface JoinRoomParams {
  signalingUrl: string;
  token: string;
  roomId: string;
}

export function createGuestPeerManager(deps: GuestPeerManagerDeps = {}) {
  const fetchIceServers = deps.fetchIceServers ?? defaultFetchIceServers;
  const peerConnectionFactory =
    deps.peerConnectionFactory ?? createBrowserPeerConnectionFactory();

  let roomId: string | null = null;
  let hostPeerId: string | null = null;
  let guestPeerId: string | null = null;
  let connectionStatus: ConnectionStatus = "disconnected";
  let encryptionStatus: EncryptionStatus = {
    media: "inactive",
    dataChannel: "inactive",
  };
  let error: string | null = null;

  let signaling: SignalingClient | null = null;
  let pc: PeerConnectionLike | null = null;
  let dc: DataChannelLike | null = null;
  let iceServers: RTCIceServer[] = [];
  let hasRemoteDescription = false;
  let queuedIceCandidates: RTCIceCandidateInit[] = [];
  let sessionEpoch = 0;

  function getSnapshot(): GuestPeerStateSnapshot {
    return {
      roomId,
      hostPeerId,
      guestPeerId,
      connectionStatus,
      encryptionStatus: { ...encryptionStatus },
      error,
    };
  }

  function emitState(): void {
    deps.onStateChange?.(getSnapshot());
  }

  function syncEncryption(): void {
    const mediaActive = pc?.connectionState === "connected";
    const dtlsActive = dc?.readyState === "open";
    encryptionStatus = {
      media: mediaActive ? "srtp" : "inactive",
      dataChannel: dtlsActive ? "dtls" : "inactive",
    };
  }

  function teardown(sendLeave: boolean): void {
    sessionEpoch += 1;
    if (dc) {
      try {
        dc.close();
      } catch {
        // Ignore close errors during teardown.
      }
      dc = null;
    }
    if (pc) {
      try {
        pc.close();
      } catch {
        // Ignore close errors during teardown.
      }
      pc = null;
    }
    if (signaling) {
      if (sendLeave && roomId && signaling.isConnected()) {
        try {
          signaling.leaveRoom(roomId);
        } catch {
          // Best-effort leave during teardown.
        }
      }
      signaling.disconnect();
      signaling = null;
    }
    hasRemoteDescription = false;
    queuedIceCandidates = [];
    hostPeerId = null;
    guestPeerId = null;
    syncEncryption();
  }

  async function handleOffer(
    fromPeerId: string,
    sdp: string,
    epoch: number,
  ): Promise<void> {
    if (
      epoch !== sessionEpoch ||
      !roomId ||
      !signaling ||
      (hostPeerId !== null && fromPeerId !== hostPeerId)
    ) {
      return;
    }

    if (pc) {
      try {
        pc.close();
      } catch {
        // Ignore close errors when replacing peer connection.
      }
    }

    const nextPc = peerConnectionFactory({ iceServers });
    pc = nextPc;
    hasRemoteDescription = false;

    nextPc.ontrack = (event) => {
      if (epoch !== sessionEpoch) return;
      const stream =
        event.streams[0] ??
        (typeof MediaStream !== "undefined"
          ? new MediaStream([event.track])
          : undefined);
      if (stream) {
        deps.onRemoteStream?.(stream);
      }
      syncEncryption();
      emitState();
    };

    nextPc.ondatachannel = (event) => {
      if (epoch !== sessionEpoch) return;
      if (event.channel.label !== INPUT_DATA_CHANNEL_LABEL) {
        return;
      }
      const channel = event.channel;
      dc = channel;
      channel.onopen = () => {
        if (epoch !== sessionEpoch) return;
        syncEncryption();
        emitState();
      };
      channel.onclose = () => {
        if (epoch !== sessionEpoch) return;
        syncEncryption();
        emitState();
      };
      syncEncryption();
      emitState();
    };

    nextPc.onicecandidate = (event) => {
      if (
        epoch !== sessionEpoch ||
        !event.candidate ||
        !event.candidate.candidate ||
        !roomId ||
        !hostPeerId ||
        !signaling
      ) {
        return;
      }
      signaling.sendIceCandidate(roomId, hostPeerId, {
        candidate: event.candidate.candidate,
        ...(event.candidate.sdpMid !== undefined
          ? { sdpMid: event.candidate.sdpMid }
          : {}),
        ...(event.candidate.sdpMLineIndex !== undefined
          ? { sdpMLineIndex: event.candidate.sdpMLineIndex }
          : {}),
        ...(event.candidate.usernameFragment !== undefined
          ? { usernameFragment: event.candidate.usernameFragment }
          : {}),
      });
    };

    nextPc.onconnectionstatechange = () => {
      if (epoch !== sessionEpoch) return;
      if (nextPc.connectionState === "connected") {
        connectionStatus = "connected";
      } else if (nextPc.connectionState === "failed") {
        connectionStatus = "error";
        error = "WebRTC peer connection failed.";
      } else if (nextPc.connectionState === "closed") {
        connectionStatus = "disconnected";
      }
      syncEncryption();
      emitState();
    };

    try {
      await nextPc.setRemoteDescription({ type: "offer", sdp });
      if (epoch !== sessionEpoch) return;
      hasRemoteDescription = true;
      const queued = queuedIceCandidates.splice(0);
      for (const candidate of queued) {
        await nextPc.addIceCandidate(candidate);
      }
      const answer = await nextPc.createAnswer();
      if (epoch !== sessionEpoch) return;
      await nextPc.setLocalDescription(answer);
      if (epoch !== sessionEpoch) return;
      if (!answer.sdp || !hostPeerId || !signaling) {
        throw new Error("Generated WebRTC answer missing SDP.");
      }
      signaling.sendAnswer(roomId, hostPeerId, answer.sdp);
    } catch (err) {
      if (epoch !== sessionEpoch) return;
      teardown(false);
      connectionStatus = "error";
      error =
        err instanceof Error
          ? err.message
          : "Failed to process host WebRTC offer.";
      emitState();
    }
  }

  function handleServerMessage(msg: ServerMessage, epoch: number): void {
    if (epoch !== sessionEpoch) return;

    switch (msg.type) {
      case "guest-joined": {
        if (msg.roomId !== roomId) return;
        hostPeerId = msg.hostPeerId;
        guestPeerId = msg.guestPeerId;
        connectionStatus = "connecting";
        error = null;
        emitState();
        return;
      }
      case "offer": {
        if (msg.roomId !== roomId) return;
        void handleOffer(msg.fromPeerId, msg.sdp, epoch);
        return;
      }
      case "ice-candidate": {
        if (
          msg.roomId !== roomId ||
          (hostPeerId !== null && msg.fromPeerId !== hostPeerId)
        ) {
          return;
        }
        if (pc && hasRemoteDescription) {
          void pc.addIceCandidate(msg.candidate).catch(() => undefined);
        } else {
          queuedIceCandidates.push(msg.candidate);
        }
        return;
      }
      case "room-closed": {
        if (msg.roomId !== roomId) return;
        teardown(false);
        connectionStatus = "disconnected";
        error = `Room closed (${msg.reason}).`;
        emitState();
        return;
      }
      case "room-error": {
        teardown(false);
        connectionStatus = "error";
        error = msg.message ?? `Signaling error: ${msg.code}`;
        emitState();
        return;
      }
      default:
        return;
    }
  }

  async function join(params: JoinRoomParams): Promise<void> {
    const validRoomId = RoomIdSchema.safeParse(params.roomId.trim());
    if (!validRoomId.success) {
      connectionStatus = "error";
      error = "Invalid Room ID (must be UUID v4).";
      emitState();
      return;
    }

    teardown(true);
    const epoch = sessionEpoch;
    roomId = validRoomId.data;
    connectionStatus = "connecting";
    error = null;
    emitState();

    try {
      iceServers = await fetchIceServers(params.signalingUrl, params.token);
    } catch (err) {
      if (epoch !== sessionEpoch) return;
      connectionStatus = "error";
      error =
        err instanceof Error
          ? err.message
          : "Failed to fetch ICE server configuration.";
      emitState();
      return;
    }

    if (epoch !== sessionEpoch) return;

    const targetRoomId = validRoomId.data;
    const client = createSignalingClient({
      signalingUrl: params.signalingUrl,
      token: params.token,
      ...(deps.socketFactory ? { socketFactory: deps.socketFactory } : {}),
      handlers: {
        onConnect: () => {
          if (epoch !== sessionEpoch) return;
          connectionStatus = "waiting-approval";
          client.joinRoom(targetRoomId);
          emitState();
        },
        onDisconnect: (reason) => {
          if (epoch !== sessionEpoch) return;
          teardown(false);
          connectionStatus = "disconnected";
          if (reason !== "io client disconnect") {
            error = `Signaling disconnected (${reason}).`;
          }
          emitState();
        },
        onConnectError: (err) => {
          if (epoch !== sessionEpoch) return;
          teardown(false);
          connectionStatus = "error";
          error = err.message;
          emitState();
        },
        onMessage: (message) => handleServerMessage(message, epoch),
      },
    });

    signaling = client;
    if (client.isConnected()) {
      connectionStatus = "waiting-approval";
      client.joinRoom(targetRoomId);
      emitState();
    }
  }

  /**
   * Validate a DOM input event against the strict `@tab-swarm/shared` allowlist
   * and transmit it over the DTLS-encrypted RTCDataChannel.
   */
  function sendInputEvent(rawInput: InputEvent | unknown): boolean {
    if (dc?.readyState !== "open" || connectionStatus !== "connected") {
      return false;
    }
    const parsed = parseInputEvent(rawInput);
    if (!parsed.success) {
      return false;
    }
    dc.send(JSON.stringify(parsed.data));
    return true;
  }

  function leave(): void {
    teardown(true);
    roomId = null;
    connectionStatus = "disconnected";
    error = null;
    emitState();
  }

  return {
    getSnapshot,
    join,
    leave,
    sendInputEvent,
  };
}
