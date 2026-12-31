import { decodeJwt } from "jose";
import type { GatewardClaims } from "../core/types.js";

/** Decode claims WITHOUT verifying — never trust these for authorization.
 *  Used internally to read `exp` for refresh scheduling. */
export function decodeClaims(token: string): GatewardClaims {
  return decodeJwt(token) as unknown as GatewardClaims;
}
