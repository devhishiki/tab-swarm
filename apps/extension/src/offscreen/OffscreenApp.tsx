import { useEffect, useRef, useState } from "react";
import type {
  ExtensionRuntimeMessage,
  ExtensionRuntimeResponse,
  ExtensionStateSnapshot,
} from "../shared/messages.js";
import {
  createHostMeshManager,
  type HostMeshStateSnapshot,
  type HostMeshStatus,
} from "../webrtc/hostMeshManager.js";

function toRuntimeSnapshot(
  mesh: HostMeshStateSnapshot,
): ExtensionStateSnapshot {
  return {
    panicLocked: mesh.panicLocked,
    lastPanicSource: null,
    offscreenStatus: mesh.status,
    roomId: mesh.roomId,
    hostPeerId: mesh.hostPeerId,
    connectionStatus: mesh.connectionStatus,
    encryptionStatus: mesh.encryptionStatus,
    connectedPeers: mesh.connectedPeers,
    pendingJoinRequests: mesh.pendingJoinRequests,
    sessionError: mesh.error,
  };
}

async function acquireTabCaptureStream(
  streamId: string,
): Promise<MediaStream | undefined> {
  if (
    typeof navigator === "undefined" ||
    !navigator.mediaDevices?.getUserMedia
  ) {
    return undefined;
  }
  const constraints = {
    audio: false,
    video: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: streamId,
      },
    },
  } as unknown as MediaStreamConstraints;
  return navigator.mediaDevices.getUserMedia(constraints);
}

export interface OffscreenAppProps {
  hostMeshFactory?: typeof createHostMeshManager;
}

export function OffscreenApp({
  hostMeshFactory = createHostMeshManager,
}: OffscreenAppProps) {
  const [status, setStatus] = useState<HostMeshStatus>("idle");
  const [roomId, setRoomId] = useState<string | null>(null);
  const [connectedPeers, setConnectedPeers] = useState(0);

  const meshRef = useRef<ReturnType<typeof createHostMeshManager> | null>(null);
  const originLockReasonRef = useRef<string | null>(null);

  useEffect(() => {
    const runtime = globalThis.chrome?.runtime;

    const mesh = hostMeshFactory({
      onDataChannelMessage: (guestPeerId, data) => {
        if (typeof data !== "string" || !runtime?.sendMessage) {
          return;
        }
        void runtime
          .sendMessage({
            type: "host-input-event",
            guestPeerId,
            raw: data,
          })
          .catch(() => undefined);
      },
      onStateChange: (snapshot) => {
        setStatus(snapshot.status);
        setRoomId(snapshot.roomId);
        setConnectedPeers(snapshot.connectedPeers);

        const originLocked =
          originLockReasonRef.current !== null && !snapshot.panicLocked;
        const effectiveError =
          snapshot.error ?? (originLocked ? originLockReasonRef.current : null);
        if (runtime?.sendMessage) {
          void runtime
            .sendMessage({
              type: "offscreen-status",
              status: snapshot.status,
              roomId: snapshot.roomId,
              hostPeerId: snapshot.hostPeerId,
              connectionStatus: snapshot.connectionStatus,
              encryptionStatus: snapshot.encryptionStatus,
              connectedPeers: snapshot.connectedPeers,
              pendingJoinRequests: snapshot.pendingJoinRequests,
              originLocked,
              error: effectiveError,
            })
            .catch(() => {
              // Popup or service worker may be temporarily unavailable.
            });
        }
      },
    });
    meshRef.current = mesh;

    if (!runtime?.onMessage) {
      return () => {
        mesh.stop();
        meshRef.current = null;
      };
    }

    const listener = (
      message: ExtensionRuntimeMessage,
      _sender: chrome.runtime.MessageSender,
      sendResponse: (response: ExtensionRuntimeResponse) => void,
    ): boolean | undefined => {
      if (!message || typeof message !== "object" || !("type" in message)) {
        return false;
      }

      switch (message.type) {
        case "host-start": {
          originLockReasonRef.current = null;
          void (async () => {
            const mediaStream = message.streamId
              ? await acquireTabCaptureStream(message.streamId)
              : undefined;
            await mesh.start({
              signalingUrl: message.signalingUrl,
              token: message.token,
              ...(mediaStream ? { mediaStream } : {}),
            });
            const snapshot = toRuntimeSnapshot(mesh.getSnapshot());
            if (
              snapshot.offscreenStatus === "error" ||
              snapshot.panicLocked ||
              snapshot.sessionError
            ) {
              sendResponse({
                ok: false,
                error:
                  snapshot.sessionError ??
                  (snapshot.panicLocked
                    ? "Panic Lock is active. Reset Panic Lock before sharing."
                    : "Failed to start host capture."),
                state: snapshot,
              });
              return;
            }
            sendResponse({
              ok: true,
              state: snapshot,
            });
          })().catch((err: unknown) => {
            const errorMsg =
              err instanceof Error
                ? err.message
                : "Failed to start host capture.";
            setStatus("error");
            if (runtime?.sendMessage) {
              void runtime
                .sendMessage({
                  type: "offscreen-status",
                  status: "error",
                  roomId: null,
                  hostPeerId: null,
                  connectionStatus: "error",
                  encryptionStatus: {
                    media: "inactive",
                    dataChannel: "inactive",
                  },
                  connectedPeers: 0,
                  pendingJoinRequests: [],
                  originLocked: false,
                  error: errorMsg,
                })
                .catch(() => undefined);
            }
            sendResponse({
              ok: false,
              error: errorMsg,
            });
          });
          return true;
        }
        case "host-stop": {
          originLockReasonRef.current = null;
          mesh.stop();
          sendResponse({
            ok: true,
            state: toRuntimeSnapshot(mesh.getSnapshot()),
          });
          return false;
        }
        case "host-approve-guest": {
          mesh.approveGuest(message.guestPeerId);
          sendResponse({
            ok: true,
            state: toRuntimeSnapshot(mesh.getSnapshot()),
          });
          return false;
        }
        case "host-reject-guest": {
          mesh.rejectGuest(message.guestPeerId);
          sendResponse({
            ok: true,
            state: toRuntimeSnapshot(mesh.getSnapshot()),
          });
          return false;
        }
        case "host-kick-guest": {
          mesh.kickGuest(message.guestPeerId);
          sendResponse({
            ok: true,
            state: toRuntimeSnapshot(mesh.getSnapshot()),
          });
          return false;
        }
        case "origin-lock": {
          originLockReasonRef.current = message.reason;
          mesh.muteOutgoingTracks();
          sendResponse({
            ok: true,
            state: {
              ...toRuntimeSnapshot(mesh.getSnapshot()),
              originLocked: true,
              sessionError: message.reason,
            },
          });
          return false;
        }
        case "panic-lock": {
          originLockReasonRef.current = null;
          mesh.engagePanicLock();
          sendResponse({
            ok: true,
            state: {
              ...toRuntimeSnapshot(mesh.getSnapshot()),
              lastPanicSource: message.source,
            },
          });
          return false;
        }
        case "reset-panic-lock": {
          originLockReasonRef.current = null;
          mesh.resetPanicLock();
          sendResponse({
            ok: true,
            state: toRuntimeSnapshot(mesh.getSnapshot()),
          });
          return false;
        }
        default:
          return false;
      }
    };

    runtime.onMessage.addListener(listener);
    return () => {
      runtime.onMessage.removeListener(listener);
      mesh.stop();
      meshRef.current = null;
    };
  }, [hostMeshFactory]);

  return (
    <main className="p-4 font-sans text-sm text-slate-200">
      <h1>tab-swarm Offscreen Host</h1>
      <p data-testid="offscreen-status">Status: {status}</p>
      {roomId ? <p data-testid="offscreen-room">Room: {roomId}</p> : null}
      <p data-testid="offscreen-peers">Peers: {connectedPeers}</p>
    </main>
  );
}
