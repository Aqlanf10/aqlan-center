/** Isolated loopback PostgreSQL/TLS only. Never opens Railway or live SSH. */
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Client } from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ENROLLMENT_TARGET } from '../../scripts/staff-enrollment/approval.mjs';
import { resolvePrivateEnrollmentTarget, withPrivateEnrollmentClient } from '../../scripts/staff-enrollment/private-transport.mjs';

const name = `synthetic-enrollment-tls-${randomUUID()}`;
const hostname = 'synthetic-pg.railway.internal';
const password = randomBytes(32).toString('hex');
const directory = mkdtempSync(join(tmpdir(), 'synthetic-enrollment-tls-'));
let port = 0, ca = '', wrongCa = '';
const docker = (...args: string[]) => execFileSync('docker', args, { encoding:'utf8', stdio:['ignore','pipe','pipe'] }).trim();
beforeAll(async () => {
  const openssl = (...args: string[]) => execFileSync('openssl', args, { cwd:directory, stdio:'pipe' });
  for (const prefix of ['ca','wrong']) openssl('req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj',`/CN=synthetic-${prefix}`,'-keyout',`${prefix}.key`,'-out',`${prefix}.crt`);
  openssl('req','-newkey','rsa:2048','-nodes','-subj',`/CN=${hostname}`,'-keyout','server.key','-out','server.csr');
  writeFileSync(join(directory,'server.ext'),`subjectAltName=DNS:${hostname}\nextendedKeyUsage=serverAuth\n`);
  openssl('x509','-req','-in','server.csr','-CA','ca.crt','-CAkey','ca.key','-CAcreateserial','-days','1',
    '-extfile','server.ext','-out','server.crt');
  ca = readFileSync(join(directory,'ca.crt'),'utf8'); wrongCa = readFileSync(join(directory,'wrong.crt'),'utf8');
  execFileSync('docker',['create','--name',name,'-p','127.0.0.1::5432',
    '-e','POSTGRES_PASSWORD','-e','POSTGRES_DB=aqlan_center_trial','--entrypoint','/bin/bash','postgres:18.6','-ceu',
    'cp /synthetic-certs/server.crt /synthetic-certs/server.key /tmp/; chown postgres:postgres /tmp/server.key /tmp/server.crt; chmod 600 /tmp/server.key; exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/server.crt -c ssl_key_file=/tmp/server.key'],
  { env:{...process.env,POSTGRES_PASSWORD:password}, stdio:'pipe' });
  docker('cp',directory,`${name}:/synthetic-certs`); docker('start',name);
  port = Number(docker('port',name,'5432/tcp').split(':').at(-1));
  for (let i=0;i<80;i++) {
    try { docker('exec',name,'pg_isready','-h','127.0.0.1','-U','postgres','-d','aqlan_center_trial'); return; }
    catch { await delay(250); }
  }
  const logs = spawnSync('docker',['logs',name],{encoding:'utf8'});
  const diagnostic = `${logs.stdout} ${logs.stderr}`;
  throw new Error(`Synthetic PostgreSQL did not start: ${diagnostic.replaceAll(password,'[redacted]').slice(-2000)}`);
},60_000);
afterAll(() => {
  try { docker('rm','-fv',name); } finally { rmSync(directory,{recursive:true,force:true}); }
});

function evidence() {
  const input = {serviceId:'00000000-0000-4000-8000-000000000001',databaseServiceId:'00000000-0000-4000-8000-000000000002'};
  const common = { RAILWAY_PROJECT_ID:ENROLLMENT_TARGET.projectId,RAILWAY_ENVIRONMENT_ID:String(ENROLLMENT_TARGET.environmentId) };
  const db = {...common,RAILWAY_SERVICE_ID:input.databaseServiceId,RAILWAY_PRIVATE_DOMAIN:hostname,
    DATABASE_URL:`postgresql://postgres:${password}@${hostname}:5432/railway`};
  const app = {...common,RAILWAY_SERVICE_ID:input.serviceId,AQLAN_TRIAL_RAILWAY_PROJECT_ID:ENROLLMENT_TARGET.projectId,
    AQLAN_TRIAL_DATABASE_NAME:'aqlan_center_trial',DATABASE_URL:db.DATABASE_URL,PGSSL_ROOT_CERT_PEM:ca};
  return {input,actor:{email:'synthetic@example.invalid',workspaces:[]},app,db};
}
function handle(change: (e: ReturnType<typeof evidence>) => void = () => {}) {
  const e=evidence(); change(e); return resolvePrivateEnrollmentTarget(e.input,e.actor,e.app,e.db);
}
function transport(options: { endpointHost?:string; upstreamHost?:string; failOpen?:boolean; failClose?:boolean } = {}) {
  const sockets = new Set<Socket>();
  const server = createServer(incoming => {
    const outgoing = connect({host:'127.0.0.1',port});
    for (const socket of [incoming,outgoing]) {
      sockets.add(socket); socket.on('close',()=>sockets.delete(socket)); socket.on('error',()=>{incoming.destroy();outgoing.destroy();});
    }
    incoming.pipe(outgoing); outgoing.pipe(incoming);
  });
  let closed = 0, requested: unknown;
  const driver = {
    async open(upstream: { hostname:string;port:number }) {
      requested=upstream;
      await new Promise<void>((resolve,reject) => { server.once('error',reject); server.listen(0,'127.0.0.1',resolve); });
      if (options.failOpen) throw new Error('synthetic partially opened transport');
      const address=server.address(); if (!address || typeof address==='string') throw new Error('synthetic listener');
      return {host:options.endpointHost ?? '127.0.0.1',port:address.port,upstreamHost:options.upstreamHost ?? upstream.hostname,upstreamPort:upstream.port};
    },
    async close() {
      closed++;
      for (const socket of sockets) socket.destroy();
      if (server.listening) await new Promise<void>(resolve=>server.close(()=>resolve()));
      if (options.failClose) throw new Error('synthetic sensitive cleanup diagnostic');
    },
  };
  return {driver, drop:()=>{for(const socket of sockets) socket.destroy();}, get closed(){return closed;},get listening(){return server.listening;},get requested(){return requested;}};
}

it('authenticates real PostgreSQL through an owned loopback tunnel using the upstream DNS SAN and CA',async()=>{
  const tunnel=transport();
  const result=await withPrivateEnrollmentClient(handle(),tunnel.driver,async (client: Client)=>(await client.query(
    'SELECT current_database() AS name, ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()')).rows[0]);
  expect(result).toEqual({name:'aqlan_center_trial',ssl:true});
  expect(tunnel.requested).toEqual({hostname,port:5432}); expect(tunnel.closed).toBe(1); expect(tunnel.listening).toBe(false);
});
it('rejects a forged connection handle before opening a transport',async()=>{
  const tunnel=transport(); await expect(withPrivateEnrollmentClient({connectionString:'ignored'},tunnel.driver,async()=>{})).rejects.toThrow('PRIVATE_TARGET_REQUIRED');
  expect(tunnel.requested).toBeUndefined();
});
for (const [label, mutate] of [
  ['wrong CA',(e:ReturnType<typeof evidence>)=>{e.app.PGSSL_ROOT_CERT_PEM=wrongCa;}],
  ['wrong upstream TLS name',(e:ReturnType<typeof evidence>)=>{e.db.RAILWAY_PRIVATE_DOMAIN='other.railway.internal';e.db.DATABASE_URL=e.db.DATABASE_URL.replace(hostname,'other.railway.internal');e.app.DATABASE_URL=e.db.DATABASE_URL;}],
] as const) it(`refuses ${label} with real TLS and closes the tunnel`,async()=>{
  const tunnel=transport(); let entered=false;
  await expect(withPrivateEnrollmentClient(handle(mutate),tunnel.driver,async()=>{entered=true;})).rejects.toThrow('PRIVATE_TLS_REQUIRED');
  expect(entered).toBe(false);expect(tunnel.closed).toBe(1);expect(tunnel.listening).toBe(false);
});
for (const options of [{endpointHost:'example.invalid'},{upstreamHost:'other.railway.internal'},{failOpen:true}])
  it(`closes rejected or partially opened transport ${JSON.stringify(options)}`,async()=>{
    const tunnel=transport(options);
    await expect(withPrivateEnrollmentClient(handle(),tunnel.driver,async()=>{})).rejects.toThrow('PRIVATE_TRANSPORT_FAILED');
    expect(tunnel.closed).toBe(1);expect(tunnel.listening).toBe(false);
  });
it('closes client and transport when the administrative action fails',async()=>{
  const tunnel=transport(); await expect(withPrivateEnrollmentClient(handle(),tunnel.driver,async()=>{throw new Error('synthetic action');})).rejects.toThrow('PRIVATE_TRANSPORT_FAILED');
  expect(tunnel.closed).toBe(1);expect(tunnel.listening).toBe(false);
});
for (const [label, mutate] of [
  ['unverified reset target',(e:ReturnType<typeof evidence>)=>{e.app.AQLAN_TRIAL_DATABASE_NAME='aqlan_center_trial_reset';}],
  ['DNS mismatch',(e:ReturnType<typeof evidence>)=>{e.db.RAILWAY_PRIVATE_DOMAIN='other.railway.internal';}],
  ['URL redirect',(e:ReturnType<typeof evidence>)=>{e.app.DATABASE_URL+='?host=other';}],
  ['another environment',(e:ReturnType<typeof evidence>)=>{e.db.RAILWAY_ENVIRONMENT_ID='other';}],
] as const) it(`keeps the hard block for ${label}`,()=>expect(()=>handle(mutate)).toThrow('PRIVATE_TARGET_REQUIRED'));

it('does not report success or expose driver diagnostics when teardown fails',async()=>{
  const tunnel=transport({failClose:true});
  await expect(withPrivateEnrollmentClient(handle(),tunnel.driver,async()=>42)).rejects.toThrow('ENROLLMENT_PRIVATE_TRANSPORT_CLOSE_FAILED');
  expect(tunnel.closed).toBe(1);expect(tunnel.listening).toBe(false);
});

it('owns cleanup after an in-flight loopback transport loss',async()=>{
  const tunnel=transport();
  await expect(withPrivateEnrollmentClient(handle(),tunnel.driver,async (client:Client)=>{
    const pending=client.query('SELECT pg_sleep(10)'); tunnel.drop(); return await pending;
  })).rejects.toThrow('PRIVATE_TRANSPORT_FAILED');
  expect(tunnel.closed).toBe(1);expect(tunnel.listening).toBe(false);
});
