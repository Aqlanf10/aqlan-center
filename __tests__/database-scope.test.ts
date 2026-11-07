import { describe, expect, it } from "vitest";

import {
  AQLAN_CENTER_MINI_DATABASE_NAME,
  AQLAN_CENTER_MINI_RAILWAY_PROJECT_ID,
  AQLAN_CENTER_STAGING_DATABASE_NAME,
  AQLAN_CENTER_STAGING_RAILWAY_PROJECT_ID,
  assertCorrectDatabaseProject,
  databaseUrlForProject,
  databaseProjectScope,
  effectiveDatabaseNameForProject,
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
    expect(effectiveDatabaseNameForProject(environment)).toBe(AQLAN_CENTER_MINI_DATABASE_NAME);
    expect(() => assertCorrectDatabaseProject(environment)).not.toThrow();
  });

  it("allows the approved experimental Aqlan Center Railway project on its isolated database only", () => {
    const environment = {
      RAILWAY_PROJECT_ID: AQLAN_CENTER_STAGING_RAILWAY_PROJECT_ID,
    };

    expect(databaseProjectScope(environment)).toBe("staging-project");
    expect(effectiveDatabaseNameForProject(environment)).toBe(AQLAN_CENTER_STAGING_DATABASE_NAME);
    expect(AQLAN_CENTER_STAGING_DATABASE_NAME).not.toBe(AQLAN_CENTER_MINI_DATABASE_NAME);
    expect(AQLAN_CENTER_STAGING_DATABASE_NAME).not.toBe("railway");
    expect(() => assertCorrectDatabaseProject(environment)).not.toThrow();

    const routed = new URL(
      databaseUrlForProject(
        "postgresql://user:password@postgres.railway.internal:5432/railway?sslmode=disable",
        environment,
      ),
    );
    expect(routed.pathname).toBe(`/${AQLAN_CENTER_STAGING_DATABASE_NAME}`);
  });

  it("blocks every unrecognized Railway project", () => {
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

  it("rejects cross-project and unauthorized database URLs before any connection, without leaking secrets", () => {
    const secret = "s3cr3t-pass-never-log";
    // Staging project must never accept Mini's database name.
    expect(() =>
      databaseUrlForProject(
        `postgresql://postgres:${secret}@postgres.railway.internal:5432/${AQLAN_CENTER_MINI_DATABASE_NAME}`,
        { RAILWAY_PROJECT_ID: AQLAN_CENTER_STAGING_RAILWAY_PROJECT_ID },
      ),
    ).toThrow(/غير معتمد/);

    // Mini project must never accept staging's database name.
    expect(() =>
      databaseUrlForProject(
        `postgresql://postgres:${secret}@postgres.railway.internal:5432/${AQLAN_CENTER_STAGING_DATABASE_NAME}`,
        { RAILWAY_PROJECT_ID: AQLAN_CENTER_MINI_RAILWAY_PROJECT_ID },
      ),
    ).toThrow(/غير معتمد/);

    // Arbitrary unrecognized database names inside Railway are rejected.
    expect(() =>
      databaseUrlForProject(
        `postgresql://postgres:${secret}@postgres.railway.internal:5432/unexpected_clinic_db`,
        { RAILWAY_PROJECT_ID: AQLAN_CENTER_STAGING_RAILWAY_PROJECT_ID },
      ),
    ).toThrow(/غير معتمد/);

    // Malformed URLs with embedded credentials never leak the raw string or password.
    let caughtMessage = "";
    try {
      databaseUrlForProject(`not-a-url-with-${secret}`, {
        RAILWAY_PROJECT_ID: AQLAN_CENTER_STAGING_RAILWAY_PROJECT_ID,
      });
    } catch (error) {
      caughtMessage = error instanceof Error ? error.message : String(error);
    }
    expect(caughtMessage).toMatch(/PostgreSQL/);
    expect(caughtMessage).not.toContain(secret);
  });
});
