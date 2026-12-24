import pg from 'pg';
import { validateRailwayTarget, installSyntheticFixture } from './fixture.mjs';
let pool,c;
try {
  validateRailwayTarget(process.env);
  pool=new pg.Pool({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:false},max:1,connectionTimeoutMillis:10000});
  c=await pool.connect();
  const {rows:[r]}=await c.query("SELECT current_database() AS db,current_setting('server_version_num')::int AS version,NOT pg_is_in_recovery() AS writable,(SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()) AS tls");
  if(r.db!=='aqlan_center_mini_v2'||r.version<180000||r.version>=190000||!r.writable||!r.tls) throw Error('SYNTHETIC_FIXTURE_DATABASE_PROOF');
  const result=await installSyntheticFixture(c,process.env.SYNTHETIC_RECEPTION_PASSWORD);
  console.log('SYNTHETIC_CLAUDE_FIXTURE_VERIFIED',JSON.stringify(result));
} catch(e) {
  // Error codes only; no connection string, hash, password, or patient data.
  console.error('SYNTHETIC_CLAUDE_FIXTURE_REFUSED',typeof e?.message==='string'&&/^SYNTHETIC_FIXTURE_[A-Z0-9_a-z]+$/.test(e.message)?e.message:e?.code||'UNEXPECTED');
  process.exitCode=1;
} finally { c?.release(); await pool?.end(); }
