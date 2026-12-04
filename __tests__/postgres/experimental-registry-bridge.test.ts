import { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openBackupTimestampFixture } from "./_backup-timestamp-fixture";
import { applyRuntimeMigrationFiles, loadMigrationFiles, migrate, migrationStatus } from "../../lib/migrations";
import { matchesNumbered0100 } from "../../lib/experimental-migration-lineage";
import { verifyMigratedStartup } from "../../lib/migrated-schema-startup";
import { prepareSyntheticReadyOwner } from "../fixtures/experimental-registry/ready-owner";
import { readFile } from "node:fs/promises";
import { checksumOf } from "../../lib/migration-files";

let fixture: Awaited<ReturnType<typeof openBackupTimestampFixture>>;
beforeAll(async () => { fixture = await openBackupTimestampFixture(process.env); });
afterAll(async () => { await fixture?.close(); });

it("preserves a held #52 writer, custom high water and an existing verified owner across competing migrators", async () => {
  const pool = fixture.source;
  const files = await loadMigrationFiles();
  const staff = files.find(f=>f.version==="0100")!;
  const series = files.find(f=>f.version==="0103")!;
  const oldSeries = {...series, version:"0100",filename:"0100_patient_number_series.sql"};
  await migrate(pool,{apply:true,files:files.filter(f=>f.version!=="0103").map(f=>f===staff?oldSeries:f)});
  const client = await pool.connect();
  try {
    const owner = (await client.query("INSERT INTO users(username,display_name,password_hash,role) VALUES('synthetic-owner','Synthetic','unused','admin') RETURNING id")).rows[0].id;
    await prepareSyntheticReadyOwner(client,owner);
    await client.query("INSERT INTO patient_number_series(prefix,starting_number,last_issued) VALUES('SYN',250,410)");
    await client.query("SELECT aqlan_hold_restored_numbering(gen_random_uuid())");
  } finally {client.release();}
  const persisted = async () => Promise.all([
    "SELECT * FROM schema_migrations WHERE version='0100'", "SELECT * FROM patient_number_writer",
    "SELECT * FROM patient_number_series", "SELECT * FROM staff_authority_control", "SELECT * FROM staff_identity_state",
  ].map(async sql => (await pool.query(sql)).rows));
  const before = await persisted();
  const original = before[0][0];
  expect(original.checksum).toBe(series.checksum);
  for (const bad of [{...original,adopted:true},{...original,name:staff.name},{...original,checksum:"0".repeat(64)}]) {
    expect(await matchesNumbered0100(pool,bad,staff)).toBe(false);
  }
  // A genuine receipt cannot bless an altered catalog. Roll back the synthetic change.
  const probe = await pool.connect();
  try {
    await probe.query("BEGIN");
    await probe.query("ALTER TABLE patient_number_series ADD COLUMN unexpected boolean");
    await expect(matchesNumbered0100(probe,original,staff)).rejects.toThrow("HISTORICAL_0100_NUMBERING_CATALOG_MISMATCH");
  } finally {await probe.query("ROLLBACK");probe.release();}
  const runtime = new Pool({connectionString:pool.options.connectionString,max:1});
  try {
    await Promise.all([migrate(pool,{apply:true,files}),applyRuntimeMigrationFiles(runtime,[staff,series])]);
  } finally { await runtime.end(); }
  await verifyMigratedStartup(pool);
  expect(await persisted()).toEqual(before);
  expect((await pool.query("SELECT version,name,checksum,adopted FROM schema_migrations WHERE version='0103'")).rows)
    .toEqual([{version:"0103",name:series.name,checksum:series.checksum,adopted:false}]);
  await expect(pool.query("SELECT aqlan_allocate_patient_number()")).rejects.toMatchObject({code:"55000"});
  expect((await pool.query("SELECT owner_user_id FROM staff_owner_bindings")).rows).toEqual([]);
},120_000);

it("requires the historical 0095 and staff catalogs as well as the reviewed SHA-256 on PostgreSQL", async () => {
  const pool = fixture.sqlTarget;
  const files = (await loadMigrationFiles()).filter(f=>f.version<="0095");
  const artifact = await readFile("__tests__/fixtures/experimental-registry/0095_ortho_privacy_permissions.sql","utf8");
  const old = files.map(file=>file.version==="0095"?{...file,sql:artifact,checksum:checksumOf(artifact)}:file);
  await migrate(pool,{apply:true,files:old});
  expect((await migrationStatus(pool,files)).consistent).toBe(true);
  const staff = (await loadMigrationFiles()).find(f=>f.version==="0100")!;
  await applyRuntimeMigrationFiles(pool,[staff]);
  await applyRuntimeMigrationFiles(pool,[staff]);
  await pool.query("ALTER TABLE staff_access_profiles ADD COLUMN unexpected boolean");
  await expect(applyRuntimeMigrationFiles(pool,[staff])).rejects.toThrow("HISTORICAL_0100_STAFF_CATALOG_MISMATCH");
  await pool.query("ALTER TABLE users ALTER COLUMN is_owner DROP NOT NULL");
  await expect(applyRuntimeMigrationFiles(pool,[files.at(-1)!])).rejects.toThrow("RUNTIME_MIGRATION_REGISTRY_MISMATCH: 0095");
  expect((await pool.query("SELECT checksum FROM schema_migrations WHERE version='0095'")).rows)
    .toEqual([{checksum:checksumOf(artifact)}]);
},120_000);
