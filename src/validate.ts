import { ApiError } from "./api.js";

// Many clients send null for an option they do not use. Null means "not given".

export function expectString(val: unknown, field: string): string {
  if (typeof val !== "string" || !val.trim()) {
    throw new ApiError(`${field} must be a non-empty string`, 400);
  }
  return val.trim();
}

export function expectOptionalString(val: unknown, field: string): string | undefined {
  if (val == null) return undefined;
  if (typeof val !== "string") {
    throw new ApiError(`${field} must be a string`, 400);
  }
  return val.trim();
}

export function expectOptionalBoolean(val: unknown, field: string): boolean | undefined {
  if (val == null) return undefined;
  if (typeof val !== "boolean") {
    throw new ApiError(`${field} must be a boolean`, 400);
  }
  return val;
}

export function expectNameservers(val: unknown): string[] {
  if (!Array.isArray(val) || val.length < 2) {
    throw new ApiError("nameservers must be an array of at least 2 hostnames", 400);
  }
  const out: string[] = [];
  for (const item of val) {
    if (typeof item !== "string" || !item.trim()) {
      throw new ApiError("each nameserver must be a non-empty string", 400);
    }
    out.push(item.trim());
  }
  return out;
}

export function expectInterval(val: unknown): "month" | "year" {
  if (val == null) return "month";
  if (val === "month" || val === "year") return val;
  throw new ApiError("interval must be 'month' or 'year'", 400);
}
