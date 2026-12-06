import {
  type AccessAuditEntry,
  type AuditEntry,
  parseAuditEntry,
  type RoomAuditEntry,
} from "@tab-swarm/shared";
import type { FastifyBaseLogger, FastifyServerOptions } from "fastify";

export type RoomAuditInput = Omit<RoomAuditEntry, "timestamp">;
export type AccessAuditInput = Omit<AccessAuditEntry, "timestamp">;

export type AuditLogger = {
  room(input: RoomAuditInput): void;
  access(input: AccessAuditInput): void;
};

export const noopAuditLogger: AuditLogger = {
  room: () => {},
  access: () => {},
};

export type AuditSink = (entry: AuditEntry) => void;

/**
 * Pino redaction paths ensuring `Authorization` headers, `Cookie` headers,
 * validation error payloads, raw tokens, keystrokes, DOM contents, and SDP/ICE
 * secrets are never written to stdout or error logs.
 */
export const AUDIT_REDACT_PATHS: readonly string[] = [
  "req.headers.authorization",
  "req.headers.cookie",
  'req.headers["set-cookie"]',
  "headers.authorization",
  "headers.cookie",
  'headers["set-cookie"]',
  "*.headers.authorization",
  "*.headers.cookie",
  "err.validation",
  "err.issues",
  "err.input",
  "err.body",
  "err.payload",
  "err.data",
  "validation",
  "issues",
  "input",
  "body",
  "payload",
  "token",
  "accessToken",
  "idToken",
  "refreshToken",
  "authorization",
  "cookie",
  "sdp",
  "candidate",
  "iceCandidate",
  "key",
  "keystroke",
  "text",
  "domContent",
  "domContents",
  "*.token",
  "*.accessToken",
  "*.idToken",
  "*.refreshToken",
  "*.authorization",
  "*.cookie",
  "*.sdp",
  "*.candidate",
  "*.iceCandidate",
  "*.key",
  "*.keystroke",
  "*.text",
  "*.domContent",
  "*.domContents",
];

function scrubSensitiveText(text: string): string {
  return text
    .replace(/\bBearer\s+[^\s]+/gi, "Bearer [Redacted]")
    .replace(
      /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*\b/g,
      "[Redacted]",
    )
    .replace(/\bcandidate:[^\s]+/gi, "candidate:[Redacted]")
    .replace(/\ba=(?:ice-[^\s]+|fingerprint:[^\s]+)/gi, "a=[Redacted]")
    .replace(/\bv=0[\r\n][\s\S]*/g, "v=0 [Redacted]");
}

type ErrorLike = {
  name?: unknown;
  message?: unknown;
  stack?: unknown;
  code?: unknown;
  statusCode?: unknown;
  validation?: unknown;
};

/**
 * Safe error serializer for Fastify/Pino that drops validation payloads and
 * scrubs bearer/JWT/ICE strings from error messages and stack traces.
 */
export function serializeSafeError(error: unknown): {
  type: string;
  message: string;
  stack: string;
  code?: string;
  statusCode?: number;
  validation?: string;
} {
  const err = (
    typeof error === "object" && error !== null ? error : {}
  ) as ErrorLike;
  const type = typeof err.name === "string" ? err.name : "Error";
  const message =
    typeof err.message === "string"
      ? scrubSensitiveText(err.message)
      : "internal-error";
  const stack =
    typeof err.stack === "string" ? scrubSensitiveText(err.stack) : "";
  const result: {
    type: string;
    message: string;
    stack: string;
    code?: string;
    statusCode?: number;
    validation?: string;
  } = { type, message, stack };
  if (typeof err.code === "string") result.code = err.code;
  if (typeof err.statusCode === "number") result.statusCode = err.statusCode;
  if (err.validation !== undefined) result.validation = "[Redacted]";
  return result;
}

type LoggerOptionObj = Exclude<
  NonNullable<FastifyServerOptions["logger"]>,
  boolean
>;

/**
 * Merge mandatory Pino redaction and safe error serialization onto any enabled
 * Fastify `logger` configuration so callers cannot accidentally expose secrets.
 */
export function withSafeLoggerOptions(
  loggerOption: FastifyServerOptions["logger"],
): FastifyServerOptions["logger"] {
  if (!loggerOption) return false;
  const base: LoggerOptionObj = loggerOption === true ? {} : loggerOption;

  const existingRedact = base.redact;
  const existingPaths = Array.isArray(existingRedact)
    ? existingRedact
    : (existingRedact?.paths ?? []);
  const mergedPaths = Array.from(
    new Set([...AUDIT_REDACT_PATHS, ...existingPaths]),
  );
  const redact =
    typeof existingRedact === "object" &&
    existingRedact !== null &&
    !Array.isArray(existingRedact)
      ? { ...existingRedact, paths: mergedPaths, censor: "[Redacted]" }
      : { paths: mergedPaths, censor: "[Redacted]" };

  const existingErrSerializer = base.serializers?.err;
  const serializers = {
    ...base.serializers,
    err: (err: Parameters<NonNullable<typeof existingErrSerializer>>[0]) => {
      const safe = serializeSafeError(err);
      return existingErrSerializer
        ? { ...existingErrSerializer(err), ...safe }
        : safe;
    },
  };

  return {
    ...base,
    redact,
    serializers,
  };
}

/**
 * Build an `AuditLogger` that validates every entry against `@tab-swarm/shared`
 * (`AuditEntrySchema`, `z.strictObject`) before forwarding to `sink`.
 */
export function createAuditLoggerFromSink(
  sink: AuditSink,
  now: () => Date = () => new Date(),
): AuditLogger {
  const emit = (candidate: unknown): void => {
    const parsed = parseAuditEntry(candidate);
    if (parsed.success) {
      sink(parsed.data);
    }
  };

  return {
    room(input) {
      emit({
        timestamp: now().toISOString(),
        actorEmail: input.actorEmail,
        roomId: input.roomId,
        eventType: input.eventType,
      });
    },
    access(input) {
      emit({
        timestamp: now().toISOString(),
        eventType: input.eventType,
        ...(input.actorEmail === undefined
          ? {}
          : { actorEmail: input.actorEmail }),
        ...(input.roomId === undefined ? {} : { roomId: input.roomId }),
        ...(input.reason === undefined ? {} : { reason: input.reason }),
      });
    },
  };
}

/**
 * Structured JSON line audit logger writing to `stream` (defaults to `process.stdout`).
 */
export function createAuditLogger(
  stream: Pick<NodeJS.WritableStream, "write"> = process.stdout,
  now?: () => Date,
): AuditLogger {
  return createAuditLoggerFromSink((entry) => {
    stream.write(`${JSON.stringify(entry)}\n`);
  }, now);
}

/**
 * Audit logger backed by Fastify's Pino logger (`app.log.info`), sharing its
 * structured JSON output stream and redaction pipeline.
 */
export function createPinoAuditLogger(
  log: Pick<FastifyBaseLogger, "info">,
  now?: () => Date,
): AuditLogger {
  return createAuditLoggerFromSink((entry) => {
    log.info(entry, "audit");
  }, now);
}
