import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createSessionToken } from "@/lib/auth";
import type { Role } from "@/lib/roles";
import { SESSION_COOKIE } from "@/lib/sessionCookie";
import { proxy } from "../proxy";

beforeEach(() => vi.stubEnv("SESSION_SECRET", "synthetic-ingress-only-secret-0123456789abcdef"));
afterEach(() => vi.unstubAllEnvs());

const signedRequest = (role: Role, path: string, method = "GET") => {
  const token = createSessionToken({ userId: 1, username: "synthetic", role, expiresAt: Date.now() + 60_000 });
  return new NextRequest("http://localhost" + path, { method, headers: {
    cookie: `${SESSION_COOKIE}=${token}`, origin: "http://localhost", "sec-fetch-site": "same-origin",
  } });
};

it.each([
  ["doctor", "/api/families", "GET"],
  ["reception", "/api/settings/patient-numbering", "GET"],
  ["reception", "/api/hr/schedules", "POST"],
] as const)("preserves the published ceiling for %s at %s", async (role, path, method) => {
  const response = await proxy(signedRequest(role, path, method));
  expect(response.status).toBe(403);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
});

it("passes the registered staff role to the handler without replacing its stricter checks", async () => {
  const response = await proxy(signedRequest("admin", "/api/settings/patient-numbering"));
  expect(response.headers.get("x-middleware-next")).toBe("1");
});

it("does not apply the staff matrix to the public health check", async () => {
  const response = await proxy(signedRequest("doctor", "/api/health"));
  expect(response.headers.get("x-middleware-next")).toBe("1");
});
