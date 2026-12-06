import {
  MAX_INPUT_MESSAGE_BYTES,
  type ServerMessage,
  utf8ByteLength,
} from "@tab-swarm/shared";
import {
  createSignalingClient,
  type SignalingClient,
  type SignalingSocketFactory,
} from "../signaling/signalingClient.js";
import type {
  ConnectionStatus,
  EncryptionStatus,
  PendingJoinRequest,
} from "../state/useExtensionStore.js";
import { fetchIceServers as defaultFetchIceServers } from "./iceServers.js";
import {
  createBrowserPeerConnectionFactory,
  type DataChannelLike,
  INPUT_DATA_CHANNEL_LABEL,
  type PeerConnectionFactory,
  type PeerConnectionLike,
} from "./types.js";

export type HostMeshStatus =
  | "idle"
  | "connecting"
  | "capturing"
  | "locked"
  | "error";

export interface HostMeshStateSnapshot {
  status: HostMeshStatus;
  roomId: string | null;
  hostPeerId: string | null;
  connectionStatus: ConnectionStatus;
  encryptionStatus: EncryptionStatus;
  connectedPeers: number;
  pendingJoinRequests: PendingJoinRequest[];
  error: string | null;
  panicLocked: boolean;
}

interface HostPeerEntry {
  readonly guestPeerId: string;
  readonly pc: PeerConnectionLike;
  readonly dc: DataChannelLike;
  hasRemoteDescription: boolean;
  queuedIceCandidates: RTCIceCandidateInit[];
}

export interface HostMeshManagerDeps {
  fetchIceServers?: typeof defaultFetchIceServers;
  socketFactory?: SignalingSocketFactory;
  peerConnectionFactory?: PeerConnectionFactory;
  onStateChange?: (state: HostMeshStateSnapshot) => void;
  onDataChannelMessage?: (guestPeerId: string, data: unknown) => void;
}

export interface StartHostingParams {
  signalingUrl: string;
  token: string;
  mediaStream?: MediaStream;
}

export function createHostMeshManager(deps: HostMeshManagerDeps = {}) {
  const fetchIceServers = deps.fetchIceServers ?? defaultFetchIceServers;
  const peerConnectionFactory =
    deps.peerConnectionFactory ?? createBrowserPeerConnectionFactory();

  let status: HostMeshStatus = "idle";
  let roomId: string | null = null;
  let hostPeerId: string | null = null;
  let connectionStatus: ConnectionStatus = "disconnected";
  let encryptionStatus: EncryptionStatus = {
    media: "inactive",
    dataChannel: "inactive",
  };
  let connectedPeers = 0;
  let pendingJoinRequests: PendingJoinRequest[] = [];
  let error: string | null = null;
  let panicLocked = false;
  let mediaMuted = false;

  let signaling: SignalingClient | null = null;
  let iceServers: RTCIceServer[] = [];
  let activeStream: MediaStream | undefined;
  let sessionEpoch = 0;
  const peers = new Map<string, HostPeerEntry>();

  function getSnapshot(): HostMeshStateSnapshot {
    return {
      status,
      roomId,
      hostPeerId,
      connectionStatus,
      encryptionStatus: { ...encryptionStatus },
      connectedPeers,
      pendingJoinRequests: [...pendingJoinRequests],
      error,
      panicLocked,
    };
  }

  function emitState(): void {
    deps.onStateChange?.(getSnapshot());
  }

  function recomputePeerMetrics(): void {
    let connected = 0;
    let hasOpenDataChannel = false;

    for (const entry of peers.values()) {
      if (entry.pc.connectionState === "connected") {
        connected += 1;
      }
      if (entry.dc.readyState === "open") {
        hasOpenDataChannel = true;
      }
    }

    connectedPeers = connected;
    encryptionStatus = {
      media: connected > 0 && !mediaMuted ? "srtp" : "inactive",
      dataChannel: hasOpenDataChannel ? "dtls" : "inactive",
    };
  }

  function closePeer(guestPeerId: string): void {
    const entry = peers.get(guestPeerId);
    if (!entry) {
      return;
    }
    peers.delete(guestPeerId);
    try {
      entry.dc.close();
    } catch {
      // Ignore close errors during teardown.
    }
    try {
      entry.pc.close();
    } catch {
      // Ignore close errors during teardown.
    }
    recomputePeerMetrics();
  }

  function teardownSession(sendLeave: boolean): void {
    sessionEpoch += 1;
    for (const guestPeerId of [...peers.keys()]) {
      closePeer(guestPeerId);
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
    roomId = null;
    hostPeerId = null;
    pendingJoinRequests = [];
    recomputePeerMetrics();
  }

  function createPeerForGuest(guestPeerId: string, epoch: number): void {
    if (!roomId || !signaling || epoch !== sessionEpoch || panicLocked) {
      return;
    }

    closePeer(guestPeerId);
    const pc = peerConnectionFactory({ iceServers });

    if (activeStream) {
      for (const track of activeStream.getTracks()) {
        pc.addTrack(track, activeStream);
      }
    }

    const dc = pc.createDataChannel(INPUT_DATA_CHANNEL_LABEL, {
      ordered: true,
    });

    const entry: HostPeerEntry = {
      guestPeerId,
      pc,
      dc,
      hasRemoteDescription: false,
      queuedIceCandidates: [],
    };
    peers.set(guestPeerId, entry);

    dc.onopen = () => {
      if (epoch !== sessionEpoch) return;
      recomputePeerMetrics();
      emitState();
    };

    dc.onclose = () => {
      if (epoch !== sessionEpoch) return;
      recomputePeerMetrics();
      emitState();
    };

    dc.onmessage = (event) => {
      if (epoch !== sessionEpoch || panicLocked) return;
      if (
        typeof event.data === "string" &&
        utf8ByteLength(event.data) > MAX_INPUT_MESSAGE_BYTES
      ) {
        return;
      }
      deps.onDataChannelMessage?.(guestPeerId, event.data);
    };

    pc.onicecandidate = (event) => {
      if (
        epoch !== sessionEpoch ||
        !event.candidate ||
        !event.candidate.candidate ||
        !roomId ||
        !signaling
      ) {
        return;
      }
      signaling.sendIceCandidate(roomId, guestPeerId, {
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

    pc.onconnectionstatechange = () => {
      if (epoch !== sessionEpoch) return;
      if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        closePeer(guestPeerId);
      } else {
        recomputePeerMetrics();
      }
      emitState();
    };

    void negotiateOffer(entry, epoch);
  }

  async function negotiateOffer(
    entry: HostPeerEntry,
    epoch: number,
  ): Promise<void> {
    try {
      const offer = await entry.pc.createOffer();
      if (epoch !== sessionEpoch || panicLocked) return;
      await entry.pc.setLocalDescription(offer);
      if (epoch !== sessionEpoch || panicLocked) return;
      if (!offer.sdp || !roomId || !signaling) {
        throw new Error("Generated WebRTC offer missing SDP.");
      }
      signaling.sendOffer(roomId, entry.guestPeerId, offer.sdp);
    } catch (err) {
      if (epoch !== sessionEpoch) return;
      closePeer(entry.guestPeerId);
      error =
        err instanceof Error
          ? err.message
          : "Failed to negotiate WebRTC offer.";
      emitState();
    }
  }

  async function handleAnswer(
    fromPeerId: string,
    sdp: string,
    epoch: number,
  ): Promise<void> {
    const entry = peers.get(fromPeerId);
    if (!entry || epoch !== sessionEpoch) return;
    try {
      await entry.pc.setRemoteDescription({ type: "answer", sdp });
      if (epoch !== sessionEpoch) return;
      entry.hasRemoteDescription = true;
      const queued = entry.queuedIceCandidates.splice(0);
      for (const candidate of queued) {
        await entry.pc.addIceCandidate(candidate);
      }
    } catch (err) {
      if (epoch !== sessionEpoch) return;
      closePeer(fromPeerId);
      error =
        err instanceof Error
          ? err.message
          : "Failed to apply guest WebRTC answer.";
      emitState();
    }
  }

  function handleRemoteIceCandidate(
    fromPeerId: string,
    candidate: RTCIceCandidateInit,
  ): void {
    const entry = peers.get(fromPeerId);
    if (!entry) return;
    if (entry.hasRemoteDescription) {
      void entry.pc.addIceCandidate(candidate).catch(() => undefined);
    } else {
      entry.queuedIceCandidates.push(candidate);
    }
  }

  function handleServerMessage(msg: ServerMessage, epoch: number): void {
    if (epoch !== sessionEpoch || panicLocked) return;

    switch (msg.type) {
      case "room-created": {
        roomId = msg.roomId;
        hostPeerId = msg.hostPeerId;
        status = "capturing";
        connectionStatus = "connected";
        error = null;
        emitState();
        return;
      }
      case "join-request": {
        if (msg.roomId !== roomId) return;
        if (
          !pendingJoinRequests.some(
            (req) => req.guestPeerId === msg.guestPeerId,
          )
        ) {
          pendingJoinRequests = [
            ...pendingJoinRequests,
            { guestPeerId: msg.guestPeerId, guestEmail: msg.guestEmail },
          ];
          emitState();
        }
        return;
      }
      case "guest-joined": {
        if (msg.roomId !== roomId) return;
        pendingJoinRequests = pendingJoinRequests.filter(
          (req) => req.guestPeerId !== msg.guestPeerId,
        );
        createPeerForGuest(msg.guestPeerId, epoch);
        emitState();
        return;
      }
      case "answer": {
        if (msg.roomId !== roomId) return;
        void handleAnswer(msg.fromPeerId, msg.sdp, epoch);
        return;
      }
      case "ice-candidate": {
        if (msg.roomId !== roomId) return;
        handleRemoteIceCandidate(msg.fromPeerId, msg.candidate);
        return;
      }
      case "leave-room": {
        if (msg.roomId !== roomId) return;
        pendingJoinRequests = pendingJoinRequests.filter(
          (req) => req.guestPeerId !== msg.fromPeerId,
        );
        closePeer(msg.fromPeerId);
        emitState();
        return;
      }
      case "room-closed": {
        if (msg.roomId !== roomId) return;
        teardownSession(false);
        status = "idle";
        connectionStatus = "disconnected";
        error = `Room closed (${msg.reason}).`;
        emitState();
        return;
      }
      case "room-error": {
        error = msg.message ?? `Signaling error: ${msg.code}`;
        if (
          msg.code === "unauthenticated" ||
          msg.code === "forbidden" ||
          msg.code === "room-not-found"
        ) {
          teardownSession(false);
          status = "error";
          connectionStatus = "error";
        }
        emitState();
        return;
      }
      default:
        return;
    }
  }

  async function start(params: StartHostingParams): Promise<void> {
    if (panicLocked) {
      error = "Panic Lock is active. Reset Panic Lock before sharing.";
      emitState();
      return;
    }

    teardownSession(true);
    const epoch = sessionEpoch;
    activeStream = params.mediaStream;
    mediaMuted = false;
    status = "connecting";
    connectionStatus = "connecting";
    error = null;
    emitState();

    try {
      iceServers = await fetchIceServers(params.signalingUrl, params.token);
    } catch (err) {
      if (epoch !== sessionEpoch || panicLocked) return;
      status = "error";
      connectionStatus = "error";
      error =
        err instanceof Error
          ? err.message
          : "Failed to fetch ICE server configuration.";
      emitState();
      return;
    }

    if (epoch !== sessionEpoch || panicLocked) return;

    const client = createSignalingClient({
      signalingUrl: params.signalingUrl,
      token: params.token,
      ...(deps.socketFactory ? { socketFactory: deps.socketFactory } : {}),
      handlers: {
        onConnect: () => {
          if (epoch !== sessionEpoch || panicLocked) return;
          client.createRoom();
        },
        onDisconnect: (reason) => {
          if (epoch !== sessionEpoch) return;
          teardownSession(false);
          status = panicLocked ? "locked" : "idle";
          connectionStatus = "disconnected";
          if (!panicLocked && reason !== "io client disconnect") {
            error = `Signaling disconnected (${reason}).`;
          }
          emitState();
        },
        onConnectError: (err) => {
          if (epoch !== sessionEpoch) return;
          teardownSession(false);
          status = "error";
          connectionStatus = "error";
          error = err.message;
          emitState();
        },
        onMessage: (message) => handleServerMessage(message, epoch),
      },
    });

    signaling = client;
    if (client.isConnected()) {
      client.createRoom();
    }
  }

  function approveGuest(guestPeerId: string): void {
    pendingJoinRequests = pendingJoinRequests.filter(
      (req) => req.guestPeerId !== guestPeerId,
    );
    if (roomId && signaling) {
      signaling.approveGuest(roomId, guestPeerId);
    }
    emitState();
  }

  function rejectGuest(guestPeerId: string): void {
    pendingJoinRequests = pendingJoinRequests.filter(
      (req) => req.guestPeerId !== guestPeerId,
    );
    if (roomId && signaling) {
      signaling.rejectGuest(roomId, guestPeerId);
    }
    emitState();
  }

  function kickGuest(guestPeerId: string): void {
    if (roomId && signaling) {
      signaling.kickGuest(roomId, guestPeerId);
    }
    closePeer(guestPeerId);
    emitState();
  }

  function attachMediaStream(stream: MediaStream): void {
    activeStream = stream;
    mediaMuted = false;
    for (const entry of peers.values()) {
      for (const track of stream.getTracks()) {
        entry.pc.addTrack(track, stream);
      }
    }
    recomputePeerMetrics();
    emitState();
  }

  function muteOutgoingTracks(): void {
    mediaMuted = true;
    if (activeStream) {
      for (const track of activeStream.getVideoTracks()) {
        track.enabled = false;
      }
    }
    recomputePeerMetrics();
    emitState();
  }

  function stop(): void {
    teardownSession(true);
    activeStream = undefined;
    status = panicLocked ? "locked" : "idle";
    connectionStatus = "disconnected";
    error = null;
    emitState();
  }

  function engagePanicLock(): void {
    panicLocked = true;
    muteOutgoingTracks();
    teardownSession(true);
    activeStream = undefined;
    status = "locked";
    connectionStatus = "disconnected";
    error = null;
    emitState();
  }

  function resetPanicLock(): void {
    panicLocked = false;
    if (status === "locked") {
      status = "idle";
    }
    emitState();
  }

  return {
    getSnapshot,
    start,
    stop,
    approveGuest,
    rejectGuest,
    kickGuest,
    attachMediaStream,
    muteOutgoingTracks,
    engagePanicLock,
    resetPanicLock,
  };
}
