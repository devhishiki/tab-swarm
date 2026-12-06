import {
  type ClientMessage,
  type IceCandidate,
  parseClientMessage,
  parseServerMessage,
  type ServerMessage,
} from "@tab-swarm/shared";
import { io } from "socket.io-client";

export const SIGNALING_EVENT = "message";

export interface SignalingSocketLike {
  readonly connected: boolean;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  off?(event: string, listener: (...args: unknown[]) => void): unknown;
  emit(event: string, payload: unknown): unknown;
  disconnect(): unknown;
}

export type SignalingSocketFactory = (
  signalingUrl: string,
  token: string,
) => SignalingSocketLike;

export function createSocketIoFactory(): SignalingSocketFactory {
  return (signalingUrl: string, token: string) =>
    io(signalingUrl, {
      auth: { token },
      transports: ["websocket"],
      reconnection: false,
    }) as unknown as SignalingSocketLike;
}

export interface SignalingClientHandlers {
  onConnect?: () => void;
  onDisconnect?: (reason: string) => void;
  onConnectError?: (error: Error) => void;
  onMessage: (message: ServerMessage) => void;
  onInvalidServerMessage?: () => void;
}

export interface SignalingClient {
  isConnected(): boolean;
  send(message: ClientMessage): void;
  createRoom(): void;
  joinRoom(roomId: string): void;
  approveGuest(roomId: string, guestPeerId: string): void;
  rejectGuest(roomId: string, guestPeerId: string): void;
  kickGuest(roomId: string, guestPeerId: string): void;
  leaveRoom(roomId: string): void;
  sendOffer(roomId: string, toPeerId: string, sdp: string): void;
  sendAnswer(roomId: string, toPeerId: string, sdp: string): void;
  sendIceCandidate(
    roomId: string,
    toPeerId: string,
    candidate: IceCandidate,
  ): void;
  disconnect(): void;
}

export function createSignalingClient(params: {
  signalingUrl: string;
  token: string;
  socketFactory?: SignalingSocketFactory;
  handlers: SignalingClientHandlers;
}): SignalingClient {
  const socketFactory = params.socketFactory ?? createSocketIoFactory();
  const socket = socketFactory(params.signalingUrl, params.token);

  const handleConnect = () => {
    params.handlers.onConnect?.();
  };

  const handleDisconnect = (reason: unknown) => {
    params.handlers.onDisconnect?.(
      typeof reason === "string" ? reason : "disconnected",
    );
  };

  const handleConnectError = (err: unknown) => {
    params.handlers.onConnectError?.(
      err instanceof Error ? err : new Error("Signaling connection error"),
    );
  };

  const handleMessage = (raw: unknown) => {
    const parsed = parseServerMessage(raw);
    if (!parsed.success) {
      params.handlers.onInvalidServerMessage?.();
      return;
    }
    params.handlers.onMessage(parsed.data);
  };

  socket.on("connect", handleConnect);
  socket.on("disconnect", handleDisconnect);
  socket.on("connect_error", handleConnectError);
  socket.on(SIGNALING_EVENT, handleMessage);

  function send(message: ClientMessage): void {
    const validated = parseClientMessage(message);
    if (!validated.success) {
      throw new Error(`Invalid signaling message: ${validated.error}`);
    }
    socket.emit(SIGNALING_EVENT, validated.data);
  }

  return {
    isConnected: () => socket.connected,
    send,
    createRoom: () => send({ type: "create-room" }),
    joinRoom: (roomId) => send({ type: "join-room", roomId }),
    approveGuest: (roomId, guestPeerId) =>
      send({ type: "approve-guest", roomId, guestPeerId }),
    rejectGuest: (roomId, guestPeerId) =>
      send({ type: "reject-guest", roomId, guestPeerId }),
    kickGuest: (roomId, guestPeerId) =>
      send({ type: "kick-guest", roomId, guestPeerId }),
    leaveRoom: (roomId) => send({ type: "leave-room", roomId }),
    sendOffer: (roomId, toPeerId, sdp) =>
      send({ type: "offer", roomId, toPeerId, sdp }),
    sendAnswer: (roomId, toPeerId, sdp) =>
      send({ type: "answer", roomId, toPeerId, sdp }),
    sendIceCandidate: (roomId, toPeerId, candidate) =>
      send({ type: "ice-candidate", roomId, toPeerId, candidate }),
    disconnect: () => {
      socket.off?.("connect", handleConnect);
      socket.off?.("disconnect", handleDisconnect);
      socket.off?.("connect_error", handleConnectError);
      socket.off?.(SIGNALING_EVENT, handleMessage);
      socket.disconnect();
    },
  };
}
