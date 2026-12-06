import type { ClientMessage, ServerMessage } from "@tab-swarm/shared";
import { describe, expect, it, vi } from "vitest";
import {
  SIGNALING_EVENT,
  type SignalingSocketLike,
} from "../signaling/signalingClient.js";
import { createGuestPeerManager } from "./guestPeerManager.js";
import { createHostMeshManager } from "./hostMeshManager.js";
import type {
  DataChannelLike,
  PeerConnectionFactory,
  PeerConnectionLike,
} from "./types.js";

class FakeDataChannel implements DataChannelLike {
  readonly label: string;
  readyState: RTCDataChannelState = "connecting";
  onopen: ((event: Event) => void) | null = null;
  onclose: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  readonly sent: string[] = [];
  peerChannel: FakeDataChannel | null = null;

  constructor(label: string) {
    this.label = label;
  }

  openPair(): void {
    this.readyState = "open";
    this.onopen?.(new Event("open"));
    if (this.peerChannel) {
      this.peerChannel.readyState = "open";
      this.peerChannel.onopen?.(new Event("open"));
    }
  }

  send(data: string): void {
    this.sent.push(data);
    this.peerChannel?.onmessage?.(new MessageEvent("message", { data }));
  }

  close(): void {
    this.readyState = "closed";
    this.onclose?.(new Event("close"));
  }
}

class FakePeerConnection implements PeerConnectionLike {
  connectionState: RTCPeerConnectionState = "new";
  iceConnectionState: RTCIceConnectionState = "new";
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  onicecandidate: PeerConnectionLike["onicecandidate"] = null;
  onconnectionstatechange: PeerConnectionLike["onconnectionstatechange"] = null;
  ondatachannel: PeerConnectionLike["ondatachannel"] = null;
  ontrack: PeerConnectionLike["ontrack"] = null;
  readonly addedIceCandidates: RTCIceCandidateInit[] = [];
  readonly createdChannels: FakeDataChannel[] = [];
  closed = false;

  addTrack(): unknown {
    return {};
  }

  createDataChannel(label: string): DataChannelLike {
    const ch = new FakeDataChannel(label);
    this.createdChannels.push(ch);
    return ch;
  }

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    return { type: "offer", sdp: "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n" };
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    return { type: "answer", sdp: "v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\n" };
  }

  async setLocalDescription(desc: RTCSessionDescriptionInit): Promise<void> {
    this.localDescription = desc;
  }

  async setRemoteDescription(desc: RTCSessionDescriptionInit): Promise<void> {
    this.remoteDescription = desc;
  }

  async addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    this.addedIceCandidates.push(candidate);
  }

  setConnected(): void {
    this.connectionState = "connected";
    this.iceConnectionState = "connected";
    this.onconnectionstatechange?.(new Event("connectionstatechange"));
  }

  close(): void {
    this.closed = true;
    this.connectionState = "closed";
    for (const ch of this.createdChannels) {
      ch.close();
    }
    this.onconnectionstatechange?.(new Event("connectionstatechange"));
  }
}

function createFakeSignalingHub() {
  const roomId = "550e8400-e29b-41d4-a716-446655440000";
  const sockets = new Map<
    string,
    {
      peerId: string;
      listeners: Map<string, Set<(...args: unknown[]) => void>>;
      deliver: (msg: ServerMessage) => void;
    }
  >();
  let hostPeerId: string | null = null;
  let seq = 0;

  function makeSocket(peerId: string): SignalingSocketLike {
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const entry = {
      peerId,
      listeners,
      deliver(msg: ServerMessage) {
        for (const fn of listeners.get(SIGNALING_EVENT) ?? []) {
          fn(msg);
        }
      },
    };
    sockets.set(peerId, entry);

    return {
      connected: true,
      on(event, listener) {
        let set = listeners.get(event);
        if (!set) {
          set = new Set();
          listeners.set(event, set);
        }
        set.add(listener);
        return this;
      },
      off(event, listener) {
        listeners.get(event)?.delete(listener);
        return this;
      },
      emit(event, payload) {
        if (event !== SIGNALING_EVENT) return this;
        const msg = payload as ClientMessage;
        if (msg.type === "create-room") {
          hostPeerId = peerId;
          entry.deliver({ type: "room-created", roomId, hostPeerId });
        } else if (msg.type === "join-room" && hostPeerId) {
          sockets.get(hostPeerId)?.deliver({
            type: "join-request",
            roomId,
            guestPeerId: peerId,
            guestEmail: `${peerId}@example.com`,
          });
        } else if (msg.type === "approve-guest" && hostPeerId) {
          const joined: ServerMessage = {
            type: "guest-joined",
            roomId,
            hostPeerId,
            guestPeerId: msg.guestPeerId,
          };
          sockets.get(hostPeerId)?.deliver(joined);
          sockets.get(msg.guestPeerId)?.deliver(joined);
        } else if (msg.type === "reject-guest") {
          sockets.get(msg.guestPeerId)?.deliver({
            type: "room-error",
            code: "join-rejected",
            roomId,
          });
        } else if (msg.type === "leave-room" && hostPeerId) {
          sockets.get(hostPeerId)?.deliver({
            type: "leave-room",
            roomId,
            fromPeerId: peerId,
          });
        } else if (msg.type === "offer") {
          sockets.get(msg.toPeerId)?.deliver({
            type: "offer",
            roomId,
            fromPeerId: peerId,
            sdp: msg.sdp,
          });
        } else if (msg.type === "answer") {
          sockets.get(msg.toPeerId)?.deliver({
            type: "answer",
            roomId,
            fromPeerId: peerId,
            sdp: msg.sdp,
          });
        } else if (msg.type === "ice-candidate") {
          sockets.get(msg.toPeerId)?.deliver({
            type: "ice-candidate",
            roomId,
            fromPeerId: peerId,
            candidate: msg.candidate,
          });
        }
        return this;
      },
      disconnect: vi.fn(),
    };
  }

  return {
    roomId,
    socketFactory: () => {
      seq += 1;
      return makeSocket(`peer_${seq}`);
    },
  };
}

describe("Host 1-to-N WebRTC mesh & Guest RTCDataChannel flow", () => {
  it("establishes encrypted P2P media/data channel after host approval and halts on Panic Lock", async () => {
    const hub = createFakeSignalingHub();
    const hostPcs: FakePeerConnection[] = [];
    const guestPcs: FakePeerConnection[] = [];
    const receivedInputs: unknown[] = [];

    const iceServersMock = vi.fn(async () => [
      { urls: ["stun:stun.example.com:3478"] },
    ]);

    const hostPcFactory: PeerConnectionFactory = () => {
      const pc = new FakePeerConnection();
      hostPcs.push(pc);
      return pc;
    };

    const guestPcFactory: PeerConnectionFactory = () => {
      const pc = new FakePeerConnection();
      guestPcs.push(pc);
      return pc;
    };

    const videoTrack = { enabled: true } as MediaStreamTrack;
    const fakeMediaStream = {
      getTracks: () => [videoTrack],
      getVideoTracks: () => [videoTrack],
    } as unknown as MediaStream;

    const host = createHostMeshManager({
      fetchIceServers: iceServersMock,
      socketFactory: hub.socketFactory,
      peerConnectionFactory: hostPcFactory,
      onDataChannelMessage: (_guestPeerId, data) => {
        receivedInputs.push(data);
      },
    });

    const guest1 = createGuestPeerManager({
      fetchIceServers: iceServersMock,
      socketFactory: hub.socketFactory,
      peerConnectionFactory: guestPcFactory,
    });

    const guest2 = createGuestPeerManager({
      fetchIceServers: iceServersMock,
      socketFactory: hub.socketFactory,
      peerConnectionFactory: guestPcFactory,
    });

    await host.start({
      signalingUrl: "https://signal.example.com",
      token: "host-jwt",
      mediaStream: fakeMediaStream,
    });
    expect(host.getSnapshot().roomId).toBe(hub.roomId);
    expect(host.getSnapshot().status).toBe("capturing");

    await guest1.join({
      signalingUrl: "https://signal.example.com",
      token: "guest1-jwt",
      roomId: hub.roomId,
    });
    await guest2.join({
      signalingUrl: "https://signal.example.com",
      token: "guest2-jwt",
      roomId: hub.roomId,
    });

    expect(host.getSnapshot().pendingJoinRequests).toHaveLength(2);

    // Reject guest2 -> guest2 enters error state and gets no PeerConnection
    host.rejectGuest("peer_3");
    expect(guest2.getSnapshot().connectionStatus).toBe("error");
    expect(guest2.getSnapshot().error).toContain("join-rejected");
    expect(guestPcs).toHaveLength(0);

    // Approve guest1 -> offer/answer negotiated
    host.approveGuest("peer_2");
    await vi.waitFor(() => {
      expect(hostPcs).toHaveLength(1);
      expect(guestPcs).toHaveLength(1);
      expect(hostPcs[0]?.remoteDescription?.type).toBe("answer");
    });

    // Simulate ICE candidate & connected SRTP + DTLS DataChannel
    hostPcs[0]?.onicecandidate?.({
      candidate: {
        candidate: "candidate:1 1 UDP 2122252543 192.0.2.1 50000 typ host",
        sdpMid: "0",
        sdpMLineIndex: 0,
      } as RTCIceCandidate,
    });
    expect(guestPcs[0]?.addedIceCandidates).toHaveLength(1);

    const hostDc = hostPcs[0]?.createdChannels[0] as FakeDataChannel;
    const guestDc = new FakeDataChannel(hostDc.label);
    hostDc.peerChannel = guestDc;
    guestDc.peerChannel = hostDc;

    guestPcs[0]?.ondatachannel?.({ channel: guestDc });
    hostDc.openPair();
    hostPcs[0]?.setConnected();
    guestPcs[0]?.setConnected();

    expect(host.getSnapshot().connectedPeers).toBe(1);
    expect(host.getSnapshot().encryptionStatus).toEqual({
      media: "srtp",
      dataChannel: "dtls",
    });
    expect(guest1.getSnapshot().encryptionStatus).toEqual({
      media: "srtp",
      dataChannel: "dtls",
    });

    // Guest sends allowlisted key; disallowed shortcut is blocked
    expect(
      guest1.sendInputEvent({ type: "key", action: "down", key: "a" }),
    ).toBe(true);
    expect(
      guest1.sendInputEvent({
        type: "key",
        action: "down",
        key: "v",
        meta: true,
      }),
    ).toBe(false);
    expect(receivedInputs).toEqual([
      JSON.stringify({ type: "key", action: "down", key: "a" }),
    ]);

    // Oversized > 4 KB DataChannel payload is dropped before forwarding
    guestDc.send("x".repeat(5000));
    expect(receivedInputs).toHaveLength(1);

    // Engage Panic Lock -> mutes video track, closes PCs, drops encryption
    host.engagePanicLock();
    expect(videoTrack.enabled).toBe(false);
    expect(hostPcs[0]?.closed).toBe(true);
    expect(host.getSnapshot().status).toBe("locked");
    expect(host.getSnapshot().encryptionStatus).toEqual({
      media: "inactive",
      dataChannel: "inactive",
    });
  });

  it("removes pending join requests when a pending guest leaves before approval", async () => {
    const hub = createFakeSignalingHub();
    const iceServersMock = vi.fn(async () => [
      { urls: ["stun:stun.example.com:3478"] },
    ]);
    const videoTrack = { enabled: true } as MediaStreamTrack;
    const fakeMediaStream = {
      getTracks: () => [videoTrack],
      getVideoTracks: () => [videoTrack],
    } as unknown as MediaStream;

    const host = createHostMeshManager({
      fetchIceServers: iceServersMock,
      socketFactory: hub.socketFactory,
      peerConnectionFactory: () => new FakePeerConnection(),
    });
    const guest = createGuestPeerManager({
      fetchIceServers: iceServersMock,
      socketFactory: hub.socketFactory,
      peerConnectionFactory: () => new FakePeerConnection(),
    });

    await host.start({
      signalingUrl: "https://signal.example.com",
      token: "host-jwt",
      mediaStream: fakeMediaStream,
    });
    await guest.join({
      signalingUrl: "https://signal.example.com",
      token: "guest-jwt",
      roomId: hub.roomId,
    });

    expect(host.getSnapshot().pendingJoinRequests).toEqual([
      { guestPeerId: "peer_2", guestEmail: "peer_2@example.com" },
    ]);

    guest.leave();
    expect(host.getSnapshot().pendingJoinRequests).toEqual([]);

    host.stop();
  });
});
