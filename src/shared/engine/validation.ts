export class EngineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EngineError';
  }
}

export function requireCondition(
  condition: boolean,
  message: string,
): asserts condition {
  if (!condition) throw new EngineError(message);
}

export function finite(value: number, name: string): number {
  requireCondition(
    typeof value === 'number' && Number.isFinite(value),
    `${name} must be finite`,
  );
  return value;
}

export function shareCount(value: number, name: string): number {
  requireCondition(
    Number.isSafeInteger(value) && value >= 0,
    `${name} must be a nonnegative safe integer`,
  );
  return value;
}

export function identifier(value: string, name: string): void {
  requireCondition(
    typeof value === 'string' && value.trim().length > 0,
    `${name} is required`,
  );
}

export function timestamp(value: string, name: string): number {
  requireCondition(
    typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value),
    `${name} must include a time zone`,
  );
  return finite(Date.parse(value), name);
}

export const clip = (value: number, lower: number, upper: number): number =>
  Math.min(upper, Math.max(lower, value));
