import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export const CORE_URL = process.env.GATEWARD_CORE_URL ?? "http://localhost:8080";

/** It creates apps and users, and its mail arrives at this machine. */
if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(CORE_URL).hostname)) {
  throw new Error("test:live only runs against a Core on this machine");
}

const ADMIN = {
  email: process.env.GATEWARD_DEV_ADMIN_EMAIL ?? "admin@gateward.local",
  password: process.env.GATEWARD_DEV_ADMIN_PASSWORD ?? "",
};

export interface Mail {
  kind: string;
  to: string;
  token: string;
}

/** Stands in for the app's mail provider and keeps what the Core sends. */
export class Mailbox {
  private readonly mails: Mail[] = [];
  private readonly server: Server;

  constructor() {
    this.server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        this.mails.push(JSON.parse(body) as Mail);
        res.end("{}");
      });
    });
  }

  async open(): Promise<string> {
    await new Promise<void>((done) => this.server.listen(0, "127.0.0.1", done));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/`;
  }

  close(): void {
    this.server.close();
  }

  /** Mail leaves after the response, so the answer comes before it does. */
  async token(kind: string, to: string): Promise<string> {
    for (let i = 0; i < 100; i++) {
      const at = this.mails.findIndex((m) => m.kind === kind && m.to === to);
      const mail = at < 0 ? undefined : this.mails.splice(at, 1)[0];
      if (mail) return mail.token;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`no ${kind} mail for ${to}`);
  }
}

export type Admin = (
  method: string,
  path: string,
  body?: unknown,
) => Promise<Record<string, string>>;

export async function signInAsAdmin(): Promise<Admin> {
  let token: string | undefined;
  const call: Admin = async (method, path, body) => {
    const res = await fetch(CORE_URL + path, {
      method,
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`);
    return text ? JSON.parse(text) : {};
  };
  token = (await call("POST", "/v1/auth/platform-login", ADMIN)).access_token;
  return call;
}

/** The code an authenticator app shows (RFC 6238), `ahead` steps from now. */
export function totp(secret: string, ahead = 0): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret]
    .map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from(
    (bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)),
  );
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + ahead));
  const mac = createHmac("sha1", key).update(step).digest();
  const at = mac.readUInt8(mac.length - 1) & 15;
  const code = (mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, "0");
}
