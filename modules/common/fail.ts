import type { ConvertErrorCode } from "../contract";

export function fail(code: ConvertErrorCode, message: string): never {
  throw Object.assign(new Error(message), { code });
}
