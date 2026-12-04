// Built-server rehearsal. The fixture only allocates and drops databases it owns on a local PG test service.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Pool } from "pg";
import { openBackupTimestampFixture } from "../__tests__/postgres/_backup-timestamp-fixture";
import { prepareSyntheticReadyOwner } from "../__tests__/fixtures/experimental-registry/ready-owner";
import { hashPassword } from "../lib/auth";
import { checksumOf, loadMigrationFiles, migrate, type MigrationFile } from "../lib/migrations";
import { verifyMigratedStartup } from "../lib/migrated-schema-startup";

type Lineage = "fresh" | "53c4be78" | "dc281da6";
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const registry = async (pool: Pool) => (await pool.query("SELECT version,name,checksum,adopted FROM public.schema_migrations ORDER BY version")).rows;
const history = async (pool: Pool) => Promise.all(["staff_owner_bindings","staff_access_profiles","staff_access_audit"]
  .map(async table => (await pool.query(`SELECT * FROM public.${table} ORDER BY 1`)).rows));

async function historicalFiles(lineage: Exclude<Lineage, "fresh">, files: MigrationFile[]) {
  const manifest = (await readFile("docs/security/staff-cutover/EXPERIMENTAL_MIGRATION_LINEAGE.tsv", "utf8")).trim().split("\n");
  const index = manifest[0].split("\t").indexOf(lineage);
  assert.ok(index > 2);
  const checked: MigrationFile[] = [];
  for (const line of manifest.slice(1)) {
    const fields = line.split("\t");
    if (fields[index] !== "file") continue;
    const [version,name,checksum] = fields;
    const filename = version + "_" + name + ".sql";
    const sql = files.find(file => file.checksum === checksum)?.sql ??
      await readFile(join("__tests__/fixtures/experimental-registry", filename), "utf8");
    assert.equal(checksumOf(sql), checksum, filename);
    checked.push({version,name,filename,checksum,sql});
  }
  assert.equal(checked.length, lineage === "53c4be78" ? 72 : 83);
  return checked;
}

async function bootStudio(pool: Pool) {
  const checkout = process.env.STUDIO_TEST_CHECKOUT;
  assert.ok(checkout, "Supply the pinned 53c4be78 checkout for the historical runtime proof");
  assert.equal(checksumOf(await readFile(join(checkout,"lib/db.ts"),"utf8")),"8432b99255638d92147531da7a46812807bfed2f716103f562ff468f587b7760");
  await promisify(execFile)(process.execPath,["--require",require.resolve("tsx/cjs"),"-e",
    'const db=require("./lib/db.ts");db.ensureSchema().finally(()=>db.resetPoolForTesting()).catch(()=>{process.exitCode=1})'],
    {cwd:checkout,env:{...process.env,NODE_ENV:"production",SKIP_SEED:"true",USE_LOCAL_DB:"false",CLINIC_TIME_ZONE:"Asia/Aden",
      DATABASE_URL:pool.options.connectionString,TEST_DATABASE_URL:pool.options.connectionString}});
}

async function withBuiltServer(pool: Pool, check: (base: string) => Promise<void>) {
  const socket = createServer().listen(0,"127.0.0.1");
  await once(socket,"listening");
  const address = socket.address();
  assert.ok(address && typeof address === "object");
  await new Promise<void>((resolve,reject) => socket.close(error => error ? reject(error) : resolve()));
  const base = "http://127.0.0.1:" + address.port;
  const storage = await mkdtemp(join(process.cwd(),".next","aqlan-login-proof-"));
  const child = spawn(process.execPath, [".next/standalone/server.js"], {
    env: { ...process.env, HOSTNAME:"127.0.0.1", PORT:String(address.port), APP_ORIGIN:base,
      NODE_ENV:"production", USE_LOCAL_DB:"false", SKIP_SEED:"true", CLINIC_TIME_ZONE:"Asia/Aden",
      TEST_DATABASE_URL:pool.options.connectionString, DATABASE_URL:pool.options.connectionString,
      SESSION_SECRET:randomBytes(48).toString("hex"), DURABLE_STORAGE_ROOT:storage, DOCUMENTS_DIR:join(storage,"documents") },
    stdio:"ignore",
  });
  const exit = once(child,"exit");
  try {
    const deadline = Date.now()+60_000;
    for (;;) {
      assert.equal(child.exitCode,null,"built server exited early");
      const response = await fetch(base+"/api/health").catch(()=>null);
      if (response?.ok) break;
      assert.ok(Date.now()<deadline,"built health timed out");
      await delay(200);
    }
    assert.equal((await fetch(base+"/login")).status,200,"login page");
    await check(base);
  } finally {
    child.kill("SIGTERM");
    const timeout = setTimeout(()=>child.kill("SIGKILL"),5000);
    try { await exit; } finally { clearTimeout(timeout); await rm(storage,{recursive:true,force:true}); }
  }
}

async function login(base: string, username: string, password: string, expected: number) {
  const response = await fetch(base+"/api/auth/login",{method:"POST",redirect:"manual",
    headers:{"Content-Type":"application/json",Origin:base},body:JSON.stringify({username,password})});
  assert.equal(response.status, expected, "POST /api/auth/login");
  const cookie = response.headers.get("set-cookie");
  if (expected===401) { assert.ok(!cookie,"credential cookie on denied login"); return ""; }
  assert.ok(cookie);
  return cookie.split(";")[0];
}

async function runLineage(pool: Pool, lineage: Lineage, files: MigrationFile[]) {
  assert.equal((await pool.query("SHOW server_version_num")).rows[0].server_version_num,"180006");
  const accounts = ["employee","verified","flagged"].map(key=>({username:key+"-"+randomUUID().slice(0,8),
    password:randomBytes(24).toString("hex"), id:0}));
  const insertAccounts = async () => {
    for (const [i,account] of accounts.entries()) {
      const permissions = JSON.stringify({canDeletePatient:false});
      account.id=(await pool.query("INSERT INTO users(username,display_name,password_hash,role,is_active,permissions) VALUES($1,$1,$2,$3,true,$4) RETURNING id",
        [account.username,await hashPassword(account.password),i===0?"reception":"admin",permissions])).rows[0].id;
    }
  };
  let previous: Awaited<ReturnType<typeof registry>> = [];
  let historicRows: unknown, originalWriter: unknown;
  if (lineage!=="fresh") {
    const old = await historicalFiles(lineage,files);
    await migrate(pool,{files:old,apply:true});
    previous=await registry(pool);
    assert.deepEqual(previous,old.map(({version,name,checksum})=>({version,name,checksum,adopted:false})));
    if (lineage==="53c4be78") {
      await bootStudio(pool);
      assert.deepEqual(await registry(pool),previous);
    }
    await insertAccounts();
    await pool.query("INSERT INTO patients(patient_number,full_name) VALUES('P-00087','Synthetic pre-upgrade')");
    if (lineage==="53c4be78") {
      await pool.query("UPDATE users SET is_owner=true WHERE id=$1",[accounts[2].id]);
      await pool.query("INSERT INTO staff_owner_bindings(singleton_id,owner_user_id,verified_by) VALUES(1,$1,'operator:synthetic-review')",[accounts[1].id]);
      await pool.query("INSERT INTO staff_access_profiles(user_id,version,grants_json) VALUES($1,2,$2)",[accounts[0].id,'{"settings.view":false}']);
      await pool.query("INSERT INTO staff_access_audit(target_user_id,target_username,actor_username,actor_role,version_before,version_after) VALUES($1,$2,'Synthetic historical actor','admin',1,2)",[accounts[0].id,accounts[0].username]);
      historicRows=await history(pool);
    } else {
      originalWriter=(await pool.query("SELECT * FROM patient_number_writer")).rows;
    }
  }
  const checkAccounts = async (base: string, canonical: boolean) => {
    await login(base,"absent-"+randomUUID(),randomBytes(24).toString("hex"),401);
    await login(base,accounts[0].username,randomBytes(24).toString("hex"),401);
    for (const [i,account] of accounts.entries()) {
      const cookie=await login(base,account.username,account.password,200);
      const headers={cookie,Origin:base};
      const me=await fetch(base+"/api/auth/me",{headers});
      assert.equal(me.status,200);
      const view=await me.json();
      assert.equal(view.username,account.username);
      assert.equal(view.role,i===0?"reception":"admin");
      if (canonical) assert.equal(view.isOwner,i===1);
      assert.equal((await fetch(base+"/api/settings/patient-numbering",{headers})).status,canonical && i===1?200:403);
    }
  };
  await withBuiltServer(pool,async base=>{
    // This request triggers the real legacy startup against a pristine or historical database.
    await login(base,"absent-"+randomUUID(),randomBytes(24).toString("hex"),401);
    if (lineage==="fresh") await insertAccounts();
    await checkAccounts(base,false);
  });
  const runtime=await registry(pool);
  const evidence = (await readFile("docs/security/staff-cutover/EXPERIMENTAL_MIGRATION_LINEAGE.tsv","utf8")).trim().split("\n");
  const column = evidence[0].split("\t").indexOf(lineage==="fresh"?"empty_ensure_schema":"upgraded_"+lineage);
  assert.ok(column>0);
  const expectedRegistry = evidence.slice(1).map(line=>line.split("\t")).filter(row=>row[column]!=="-")
    .map(([version,name,checksum])=>({version,name,checksum,adopted:false}));
  assert.deepEqual(runtime,expectedRegistry);
  assert.deepEqual(runtime.filter(row=>previous.some(old=>old.version===row.version)),previous);
  if (historicRows) assert.deepEqual(await history(pool),historicRows);
  if (originalWriter) assert.deepEqual((await pool.query("SELECT * FROM patient_number_writer")).rows,originalWriter);
  if (lineage!=="fresh") assert.deepEqual((await pool.query("SELECT patient_number FROM patients")).rows,[{patient_number:"P-00087"}]);
  const issued=await Promise.all([1,2].map(()=>pool.query("INSERT INTO patients(patient_number,full_name) VALUES(aqlan_allocate_patient_number(),'Synthetic after upgrade') RETURNING patient_number")));
  assert.equal(new Set(issued.map(result=>result.rows[0].patient_number)).size,2);
  await withBuiltServer(pool,base=>checkAccounts(base,false));
  assert.deepEqual(await registry(pool),runtime);
  await migrate(pool,{files,apply:true});
  await verifyMigratedStartup(pool);
  const explicit=await registry(pool);
  assert.equal(explicit.length,files.length);
  assert.deepEqual(explicit.filter(row=>previous.some(old=>old.version===row.version)),previous);
  const client=await pool.connect();
  try {
    // Only the trusted-ready test fixture converts legacy permission documents.
    await client.query("UPDATE users SET permissions=$1", [JSON.stringify({
      schemaVersion:2,confirmation:"owner",revision:1,grants:{},patientScope:"none",appointmentScope:"none",
    })]);
    await prepareSyntheticReadyOwner(client,accounts[1].id);
  } finally { client.release(); }
  await withBuiltServer(pool,base=>checkAccounts(base,true));
  assert.deepEqual(await registry(pool),explicit);
  console.log(JSON.stringify({lineage,pg:"18.6",before:previous.length,beforeSha256:digest(previous),
    builtRuntime:runtime.length,runtimeSha256:digest(runtime),explicit:explicit.length,explicitSha256:digest(explicit),
    launches:3,health:200,loginPage:200,valid:200,wrong:401,unknown:401,owner:200,employee:403,unboundAdmin:403}));
}

async function main() {
  const files=await loadMigrationFiles();
  const fx=await openBackupTimestampFixture(process.env);
  try {
    await runLineage(fx.source,"fresh",files);
    await runLineage(fx.sqlTarget,"53c4be78",files);
    await runLineage(fx.archiveTarget,"dc281da6",files);
  } finally { await fx.close(); }
}
main().catch(error=>{ console.error(error); process.exitCode=1; });
