import type { ZodType } from "zod";

/**
 * A single validation problem. Only the location and a machine-readable code are
 * reported: the offending value is never echoed, so errors are safe to log.
 */
export type ValidationIssue = {
  path: (string | number)[];
  code: string;
};

export type ValidationErrorCode =
  | "validation_failed"
  | "payload_too_large"
  | "invalid_json";

export type ValidationError = {
  code: ValidationErrorCode;
  issues: ValidationIssue[];
};

export type ValidationResult<T> =
  | { success: true; data: T }
  | { success: false; error: ValidationError };

/** Validate `input` and return a structured result that never contains input values. */
export function validate<T>(
  schema: ZodType<T>,
  input: unknown,
): ValidationResult<T> {
  const result = schema.safeParse(input);
  if (result.success) {
    return { success: true, data: result.data };
  }
  return {
    success: false,
    error: {
      code: "validation_failed",
      issues: result.error.issues.map((issue) => ({
        path: issue.path.map((segment) =>
          typeof segment === "number" ? segment : String(segment),
        ),
        code: issue.code,
      })),
    },
  };
}

/** UTF-8 byte length of a string. */
export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}
