import { describe, expect, it } from "vitest";

import {
  AQLAN_CENTER_MINI_DATABASE_NAME,
  AQLAN_CENTER_MINI_RAILWAY_PROJECT_ID,
  assertCorrectDatabaseProject,
  databaseUrlForProject,
  databaseProjectScope,
} from "../lib/database-scope";

describe("Railway database project scope", () => {
  it("allows local and CI databases when Railway identity is absent", () => {
    expect(databaseProjectScope({})).toBe("local");
    expect(() => assertCorrectDatabaseProject({})).not.toThrow();
  });

  it("allows the Aqlan Center Mini Railway project", () => {
    const environment = {
      RAILWAY_PROJECT_ID: AQLAN_CENTER_MINI_RAILWAY_PROJECT_ID,
    };

    expect(databaseProjectScope(environment)).toBe("correct-project");
    expect(() => assertCorrectDatabaseProject(environment)).not.toThrow();
  });

  it("blocks Aqlan Center and every other Railway project", () => {
    const environment = {
      RAILWAY_PROJECT_ID: "existing-clinic-project",
    };
    expect(databaseProjectScope(environment)).toBe("wrong-project");
    expect(() => assertCorrectDatabaseProject(environment)).toThrow(/Aqlan Center Mini/);
  });

  it("routes Railway to the dedicated Mini v2 database", () => {
    const result = databaseUrlForProject(
      "postgresql://user:password@postgres.railway.internal:5432/railway?sslmode=disable",
      { RAILWAY_PROJECT_ID: AQLAN_CENTER_MINI_RAILWAY_PROJECT_ID },
    );

    const parsed = new URL(result);
    expect(parsed.pathname).toBe(`/${AQLAN_CENTER_MINI_DATABASE_NAME}`);
    expect(parsed.hostname).toBe("postgres.railway.internal");
    expect(parsed.searchParams.get("sslmode")).toBe("disable");
  });

  it("removes URI SSL overrides when a trusted Railway CA is configured", () => {
    const result = databaseUrlForProject(
      "postgresql://user:password@postgres.railway.internal:5432/railway?sslmode=require&sslrootcert=%2Ftmp%2Fother.crt&sslcert=%2Ftmp%2Fclient.crt&sslkey=%2Ftmp%2Fclient.key&application_name=test",
      {
        RAILWAY_PROJECT_ID: AQLAN_CENTER_MINI_RAILWAY_PROJECT_ID,
        PGSSL_ROOT_CERT_PEM: "-----BEGIN CERTIFICATE-----\nCA\n-----END CERTIFICATE-----",
      },
    );

    const parsed = new URL(result);
    expect(parsed.pathname).toBe(`/${AQLAN_CENTER_MINI_DATABASE_NAME}`);
    expect(parsed.searchParams.has("sslmode")).toBe(false);
    expect(parsed.searchParams.has("sslrootcert")).toBe(false);
    expect(parsed.searchParams.has("sslcert")).toBe(false);
    expect(parsed.searchParams.has("sslkey")).toBe(false);
    expect(parsed.searchParams.get("application_name")).toBe("test");
  });

  it("never strips sslmode=disable, so the production TLS guard can reject it", () => {
    const result = databaseUrlForProject(
      "postgresql://user:password@postgres.railway.internal:5432/railway?sslmode=disable&sslrootcert=%2Ftmp%2Fother.crt",
      {
        RAILWAY_PROJECT_ID: AQLAN_CENTER_MINI_RAILWAY_PROJECT_ID,
        PGSSL_ROOT_CERT_PEM: "-----BEGIN CERTIFICATE-----\nCA\n-----END CERTIFICATE-----",
      },
    );

    const parsed = new URL(result);
    expect(parsed.searchParams.get("sslmode")).toBe("disable");
    expect(parsed.searchParams.get("sslrootcert")).toBe("/tmp/other.crt");
  });

  it("does not rewrite disposable local and CI databases", () => {
    const local = "postgresql://localhost/aqlan_center_test";
    expect(databaseUrlForProject(local, {})).toBe(local);
  });
});

describe("Exact isolated Claude rehearsal", () => {
  const url = "postgresql://test:synthetic-password@postgres-8e0p.railway.internal:5432/aqlan_center_mini_v2";
  const environment = {
    RAILWAY_PROJECT_ID: "b10feae8-07db-461b-b898-1f73c2714d57",
    RAILWAY_ENVIRONMENT_ID: "2bf9b6b2-7837-42cf-bd35-6cecf9bac397",
    RAILWAY_SERVICE_ID: "58cc25ef-67ba-41b7-ab97-e3d9a1e8e7ae",
    DATABASE_ENVIRONMENT: "staging",
    DATABASE_URL: url,
  };
  it("allows only the approved isolated target at runtime", () => {
    expect(() => assertCorrectDatabaseProject(environment)).not.toThrow();
    expect(databaseUrlForProject(url, environment)).toBe(url);
    expect(() => assertCorrectDatabaseProject(environment, "provision")).toThrow();
  });
  it.each(["RAILWAY_PROJECT_ID", "RAILWAY_ENVIRONMENT_ID", "RAILWAY_SERVICE_ID", "DATABASE_ENVIRONMENT"] as const)(
    "fails closed for a mismatched or absent %s",
    (key) => {
      expect(() => databaseUrlForProject(url, { ...environment, [key]: "wrong" })).toThrow();
      expect(() => databaseUrlForProject(url, { ...environment, [key]: "" })).toThrow();
    },
  );
  it.each([
    url.replace("postgres-8e0p", "postgres"),
    url.replace("aqlan_center_mini_v2", "railway"),
    url.replace(":5432", ":5433"),
    url + "?sslmode=disable",
    url + "#unexpected",
    url.replace("postgresql:", "http:"),
  ])("rejects every other database target", (other) => {
    expect(() => databaseUrlForProject(other, environment)).toThrow();
    expect(() => assertCorrectDatabaseProject({ ...environment, DATABASE_URL: other })).toThrow();
  });
  it("does not accept a URL different from the configured isolated target", () => {
    expect(() => databaseUrlForProject(url.replace("synthetic-password", "other-password"), environment)).toThrow();
    expect(() => assertCorrectDatabaseProject({ ...environment, DATABASE_URL: undefined })).toThrow();
  });
});
