import type { IncomingMessage } from "node:http";
import { TLSSocket } from "node:tls";

import proxyaddr from "@fastify/proxy-addr";

export function proxyTrust() {
  const value = process.env.TRUST_PROXY?.trim();
  if (!value || value === "false") return () => false;
  if (value === "true") return () => true;
  if (/^\d+$/.test(value)) return (_address: string, hop: number) => hop < Number(value);
  return proxyaddr.compile(value.split(",").map((s) => s.trim()));
}
export function originPolicy(trust: ReturnType<typeof proxyTrust>) {
  const allowed = new Set(
    (process.env.ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
  return (request: IncomingMessage) => {
    const { origin, host } = request.headers;
    if (origin === undefined || allowed.has(origin)) return true;
    const forwarded = (key: string) => {
      const value = request.headers[key];
      return (
        trust(request.socket.remoteAddress ?? "", 0) &&
        typeof value === "string" &&
        value.split(",")[0].trim()
      );
    };
    const protocol =
      forwarded("x-forwarded-proto") || (request.socket instanceof TLSSocket ? "https" : "http");
    const authority = forwarded("x-forwarded-host") || host;
    if (!authority || /[\s/@?#\\]/.test(authority) || !["http", "https"].includes(protocol))
      return false;
    try {
      return origin === new URL(`${protocol}://${authority}`).origin;
    } catch {
      return false;
    }
  };
}
