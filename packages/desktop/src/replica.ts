import { applyPatches, ClockSource, emptyState } from '@todoer/core';
import type { Patch, State } from '@todoer/core';
import type { SyncRequest, SyncResponse } from '@todoer/server';

/** Where changes go: the server in this process, or later one behind HTTP. */
export interface SyncPeer {
  sync(request: SyncRequest): SyncResponse | Promise<SyncResponse>;
  onChange(listener: (cursor: number) => void): () => void;
}

/** A full copy of the data in memory. */
export class Replica {
  state: State = emptyState();
  readonly clock: ClockSource;
  private cursor = 0;
  private readonly peer: SyncPeer;
  private readonly deviceId: string;

  constructor(peer: SyncPeer, deviceId: string, nowMs: () => number) {
    this.peer = peer;
    this.deviceId = deviceId;
    this.clock = new ClockSource(deviceId, nowMs);
  }

  /** Sends patches, if any, and takes in everything that is new. */
  async sync(patches: Patch[] = []): Promise<void> {
    const received: Patch[] = [];
    let cursor = this.cursor;
    let send = patches;
    for (;;) {
      const reply = await this.peer.sync({ deviceId: this.deviceId, cursor, patches: send });
      for (const patch of reply.patches) {
        this.clock.observe(patch.clock);
        received.push(patch);
      }
      cursor = reply.cursor;
      send = [];
      if (!reply.more) break;
    }
    if (received.length > 0) this.state = applyPatches(this.state, received);
    this.cursor = cursor;
  }
}
