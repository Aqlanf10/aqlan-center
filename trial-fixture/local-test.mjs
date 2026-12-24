import pg from 'pg';
import {installSyntheticFixture,validateRailwayTarget} from './fixture.mjs';
import assert from 'node:assert/strict';
const p=new pg.Pool({connectionString:'postgresql://postgres@127.0.0.1:55473/postgres',max:1}); const c=await p.connect();
try {
 assert.throws(()=>validateRailwayTarget({}),/TARGET/);
 await c.query('INSERT INTO patients DEFAULT VALUES');
 await assert.rejects(installSyntheticFixture(c,'test-only-password-0123456789'),/NONEMPTY_patients/);
 assert.equal((await c.query("SELECT to_regclass('staff_authority_control') AS r")).rows[0].r,null);
 await c.query('DELETE FROM patients');
 const res=await installSyntheticFixture(c,'test-only-password-0123456789');
 assert.equal(res.ready,true);
 const repeat=await installSyntheticFixture(c,'test-only-password-0123456789');
 assert.equal(repeat.alreadyReady,true);
 const r=(await c.query("SELECT state,status FROM staff_authority_control CROSS JOIN staff_identity_state")).rows[0];
 assert.deepEqual(r,{state:'active',status:'ready'});
 assert.equal((await c.query("SELECT count(*)::int AS n FROM users WHERE authorization_mode='canonical'")).rows[0].n,2);
 assert.equal((await c.query("SELECT password_hash FROM users WHERE username='claude_trial'")).rows[0].password_hash,'test-only');
 await assert.rejects(c.query("UPDATE users SET is_active=false WHERE username='claude_trial'"),/owner account cannot be disabled/);
 console.log('SYNTHETIC_LOCAL_PASS 8 assertions: target rejection, nonempty rollback, activation, idempotence, exact state, owner credential preservation, protected owner');
} finally { c.release(); await p.end(); }
