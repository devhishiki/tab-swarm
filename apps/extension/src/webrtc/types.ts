export const INPUT_DATA_CHANNEL_LABEL = "tab-swarm-input";

export interface DataChannelLike {
  readonly label: string;
  readonly readyState: RTCDataChannelState;
  onopen: ((event: Event) => void) | null;
  onclose: ((event: Event) => void) | null;
  onerror: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  send(data: string): void;
  close(): void;
}

export interface PeerConnectionIceEventLike {
  readonly candidate: RTCIceCandidate | null;
}

export interface PeerConnectionDataChannelEventLike {
  readonly channel: DataChannelLike;
}

export interface PeerConnectionTrackEventLike {
  readonly track: MediaStreamTrack;
  readonly streams: readonly MediaStream[];
}

export interface PeerConnectionLike {
  readonly connectionState: RTCPeerConnectionState;
  readonly iceConnectionState: RTCIceConnectionState;
  readonly localDescription: RTCSessionDescriptionInit | null;
  readonly remoteDescription: RTCSessionDescriptionInit | null;
  onicecandidate: ((event: PeerConnectionIceEventLike) => void) | null;
  onconnectionstatechange: ((event: Event) => void) | null;
  ondatachannel: ((event: PeerConnectionDataChannelEventLike) => void) | null;
  ontrack: ((event: PeerConnectionTrackEventLike) => void) | null;
  addTrack(track: MediaStreamTrack, ...streams: MediaStream[]): unknown;
  createDataChannel(label: string, init?: RTCDataChannelInit): DataChannelLike;
  createOffer(): Promise<RTCSessionDescriptionInit>;
  createAnswer(): Promise<RTCSessionDescriptionInit>;
  setLocalDescription(description: RTCSessionDescriptionInit): Promise<void>;
  setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void>;
  addIceCandidate(candidate: RTCIceCandidateInit): Promise<void>;
  close(): void;
}

export type PeerConnectionFactory = (
  config: RTCConfiguration,
) => PeerConnectionLike;

export function createBrowserPeerConnectionFactory(): PeerConnectionFactory {
  return (config: RTCConfiguration) => {
    if (typeof RTCPeerConnection === "undefined") {
      throw new Error("RTCPeerConnection is unavailable in this environment.");
    }
    return new RTCPeerConnection(config) as unknown as PeerConnectionLike;
  };
}
