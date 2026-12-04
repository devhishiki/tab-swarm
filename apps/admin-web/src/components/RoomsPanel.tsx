import { type AdminStore, useAdminStore } from "../store/adminStore.js";

interface RoomsPanelProps {
  store: AdminStore;
}

export function RoomsPanel({ store }: RoomsPanelProps) {
  const rooms = useAdminStore((s) => s.rooms, store);
  const roomsStatus = useAdminStore((s) => s.roomsStatus, store);
  const roomsError = useAdminStore((s) => s.roomsError, store);
  const roomActionError = useAdminStore((s) => s.roomActionError, store);
  const revokingRoomId = useAdminStore((s) => s.revokingRoomId, store);
  const refreshRooms = useAdminStore((s) => s.refreshRooms, store);
  const revokeRoom = useAdminStore((s) => s.revokeRoom, store);
  const setSelectedRoomId = useAdminStore((s) => s.setSelectedRoomId, store);

  return (
    <section
      aria-labelledby="rooms-heading"
      className="rounded-xl border border-slate-800 bg-slate-900 p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="rooms-heading" className="text-lg font-semibold text-white">
            Active Rooms
          </h2>
          <p className="mt-1 text-sm text-slate-300">
            Inspect active tab-sharing sessions and revoke rooms immediately.
          </p>
        </div>

        <button
          type="button"
          disabled={roomsStatus === "loading"}
          onClick={() => {
            void refreshRooms();
          }}
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
        >
          {roomsStatus === "loading" ? "Refreshing..." : "Refresh Rooms"}
        </button>
      </div>

      {roomsError && (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-200"
        >
          {roomsError}
        </div>
      )}

      {roomActionError && (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-200"
        >
          {roomActionError}
        </div>
      )}

      {roomsStatus === "loaded" && rooms.length === 0 && (
        <div className="mt-4 rounded-lg border border-dashed border-slate-700 p-6 text-center text-sm text-slate-400">
          No active rooms on the signaling server.
        </div>
      )}

      {rooms.length > 0 && (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-800 text-xs uppercase text-slate-400">
              <tr>
                <th className="py-2 pr-4">Room ID</th>
                <th className="py-2 pr-4">Host</th>
                <th className="py-2 pr-4">Participants</th>
                <th className="py-2 pr-4">Created</th>
                <th className="py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {rooms.map((room) => {
                const count =
                  room.participantCount ??
                  (room.guestCount !== undefined
                    ? room.guestCount + 1
                    : undefined);
                const isRevoking = revokingRoomId === room.roomId;

                return (
                  <tr key={room.roomId} className="text-slate-200">
                    <td className="py-2.5 pr-4 font-mono text-xs">
                      {room.roomId}
                    </td>
                    <td className="py-2.5 pr-4 text-xs">
                      {room.hostEmail ?? room.hostPeerId ?? "—"}
                    </td>
                    <td className="py-2.5 pr-4 text-xs">
                      {count !== undefined ? count : "—"}
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-xs text-slate-400">
                      {room.createdAt ?? "—"}
                    </td>
                    <td className="py-2.5 text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setSelectedRoomId(room.roomId)}
                          className="rounded border border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
                        >
                          Use for URL
                        </button>
                        <button
                          type="button"
                          disabled={isRevoking}
                          onClick={() => {
                            void revokeRoom(room.roomId);
                          }}
                          className="rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-xs font-medium text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-50"
                        >
                          {isRevoking ? "Revoking..." : "Revoke"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
