/** Maximum UTF-8 size of an SDP offer/answer string (64 KB). */
export const MAX_SDP_BYTES = 64 * 1024;

/** Maximum UTF-8 size of a single ICE candidate string (4 KB). */
export const MAX_ICE_CANDIDATE_BYTES = 4 * 1024;

/** Maximum UTF-8 size of a `RTCDataChannel` input message, enforced before JSON parsing (4 KB). */
export const MAX_INPUT_MESSAGE_BYTES = 4 * 1024;

/** Maximum length of a server-stamped peer identifier. */
export const MAX_PEER_ID_LENGTH = 128;

/** Maximum length of a human-readable `room-error` message. */
export const MAX_ERROR_MESSAGE_LENGTH = 256;

/** Maximum length of an e-mail address (RFC 5321). */
export const MAX_EMAIL_LENGTH = 320;

/** Maximum absolute value of a normalized wheel delta (pixels per event). */
export const MAX_WHEEL_DELTA = 1000;
