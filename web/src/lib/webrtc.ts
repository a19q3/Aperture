import type { SignalPayload } from '@aperture/shared';

export type VideoState = 'idle' | 'offering' | 'answering' | 'connected' | 'failed';

export interface RenterVideoOptions {
  iceServers: RTCIceServer[];
  /** Sends signalling through the renter WebSocket; the server relays it to the agent. */
  sendSignal: (payload: SignalPayload) => void;
  onStream: (stream: MediaStream) => void;
  onState: (state: VideoState, detail?: string) => void;
}

export interface RenterVideo {
  /** Feed in whatever the machine's agent sent back. */
  handleSignal(payload: SignalPayload): Promise<void>;
  close(): void;
}

/**
 * The renter's side of the media path.
 *
 * The machine offers — it is the one holding the camera, and it starts the
 * exchange the moment the lease is granted, so a renter that opens the cockpit
 * late is handed the offer the server kept for them. The renter only ever
 * answers: the browser publishes nothing, it watches. SDP and ICE travel over
 * the renter WebSocket; the media itself is peer to peer and never touches the
 * server.
 */
export function createRenterVideo(options: RenterVideoOptions): RenterVideo & { start(): Promise<void> } {
  const connection = new RTCPeerConnection({ iceServers: options.iceServers });

  // Candidates can arrive before the offer does; hold them until it lands.
  const pending: RTCIceCandidateInit[] = [];
  let remoteSet = false;
  let closed = false;
  let streamSeen = false;

  const setState = (state: VideoState, detail?: string) => {
    if (!closed) options.onState(state, detail);
  };

  connection.addEventListener('track', (event) => {
    streamSeen = true;
    const stream = event.streams[0] ?? new MediaStream([event.track]);
    options.onStream(stream);
    setState('connected');
  });

  connection.addEventListener('icecandidate', (event) => {
    if (event.candidate) options.sendSignal({ kind: 'candidate', candidate: event.candidate.toJSON() });
  });

  connection.addEventListener('connectionstatechange', () => {
    if (connection.connectionState === 'failed') {
      setState('failed', 'The video connection could not be established.');
    } else if (connection.connectionState === 'connected' && streamSeen) {
      setState('connected');
    }
  });

  return {
    async start() {
      // Nothing to send: the offer comes from the machine.
      setState('offering');
    },

    async handleSignal(payload: SignalPayload) {
      if (closed) return;
      try {
        if (payload.kind === 'offer') {
          await connection.setRemoteDescription({ type: 'offer', sdp: payload.sdp });
          remoteSet = true;
          const answer = await connection.createAnswer();
          await connection.setLocalDescription(answer);
          options.sendSignal({ kind: 'answer', sdp: answer.sdp ?? '' });
          // The track can arrive while the answer is being made, so never walk
          // the state backwards over an image that is already on screen.
          setState(streamSeen ? 'connected' : 'answering');
          for (const candidate of pending.splice(0)) {
            await connection.addIceCandidate(candidate);
          }
        } else if (payload.kind === 'candidate') {
          if (remoteSet) await connection.addIceCandidate(payload.candidate);
          else pending.push(payload.candidate);
        }
        // An `answer` is not part of this exchange: the machine offers.
      } catch (error) {
        setState('failed', error instanceof Error ? error.message : 'Signalling failed.');
      }
    },

    close() {
      closed = true;
      pending.length = 0;
      connection.getSenders().forEach((sender) => sender.track?.stop());
      connection.close();
    },
  };
}
