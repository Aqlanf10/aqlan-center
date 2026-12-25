import { randomBytes } from "node:crypto";
import { mkdtemp,mkdir,writeFile,readFile,readdir,rm,unlink,symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll,afterAll,expect,it,vi } from "vitest";
import { assertRealPostgresUrl,stubPostgresEnv } from "./_setup";
import { openCanonicalInventoryDatabase,type CanonicalInventoryDatabase } from "./_canonical-inventory-fixture";
vi.mock("server-only",()=>({}));
assertRealPostgresUrl();stubPostgresEnv();
vi.stubEnv("SESSION_SECRET",randomBytes(32).toString("hex"));
const db=await import("../../lib/db");
const {readCanonicalBackupStatus}=await import("../../lib/canonical-backup-status");
const accounts={
 owner:{username:"SYN-BACKUP-OWNER",role:"admin"},
 admin:{username:"SYN-BACKUP-ADMIN",role:"admin",grants:{"settings.view":true,"settings.operational.edit":true}},
 zero:{username:"SYN-BACKUP-ZERO",role:"admin"},
 doctor:{username:"SYN-BACKUP-DOCTOR",role:"doctor",doctor:true,patientScope:"own",grants:{"settings.view":true}}
} as const;
let fx:CanonicalInventoryDatabase<keyof typeof accounts>;
let root:string;
const id="production-backup-20261225-010203-001-abcdefab-1234abcd.tar.gz";
const config=JSON.stringify({backupEnabled:true,scheduleEnabled:true,scheduleTime:"03:00",scheduleTimeZone:"Asia/Aden"});
const history=JSON.stringify({records:[{backupId:id,createdAt:"2026-12-25T01:02:03.000Z",status:"verified",archiveBytes:4,archiveSha256:"a".repeat(64),documentCount:2,destinations:[{providerFileId:"SYN-PRIVATE-PROVIDER-ID",detail:"SYN-PRIVATE-DETAIL"}]}]});
beforeAll(async()=>{
 fx=await openCanonicalInventoryDatabase(db,accounts,"owner");
 root=await mkdtemp(path.join(tmpdir(),"syn-canonical-backup-status-"));
 await mkdir(path.join(root,"backups",".backup-state"),{recursive:true});
 await mkdir(path.join(root,"documents"));
 await writeFile(path.join(root,"backups",".backup-state","history.json"),history);
 await writeFile(path.join(root,"backups",".backup-state","backup-config.json"),config);
 await writeFile(path.join(root,"backups",id),"fake");
 vi.stubEnv("RAILWAY_VOLUME_MOUNT_PATH",root);vi.stubEnv("DOCUMENTS_DIR",path.join(root,"documents"));
},180000);
afterAll(async()=>{await fx?.close();if(root)await rm(root,{recursive:true,force:true});});
it("reads only bounded redacted owner metadata; recorded evidence is not current verification or restore",async()=>{
 const status=await readCanonicalBackupStatus(await fx.session("owner"));
 expect(status).toMatchObject({mode:"canonical-status-only",evidence:"recorded",volumeConfigured:true,documentsDirectoryPresent:true,recordedVerifiedCount:1,recordedTotalBytes:4,lastRecordedVerified:{archiveBytes:4,documentCount:2,matchesRecordedSize:true},restoreVerified:false,policy:{backupEnabled:true,scheduleEnabled:true,scheduleTime:"03:00"}});
 const serialized=JSON.stringify(status);
 for(const privateValue of [root,id,"SYN-PRIVATE-PROVIDER-ID","SYN-PRIVATE-DETAIL","a".repeat(64)])expect(serialized).not.toContain(privateValue);
 expect(await readdir(path.join(root,"documents"))).toEqual([]);
 expect(await readFile(path.join(root,"backups",".backup-state","history.json"),"utf8")).toBe(history);
 expect(await readFile(path.join(root,"backups",".backup-state","backup-config.json"),"utf8")).toBe(config);
});
it.each(["admin","zero","doctor"] as const)("rejects %s even with admin role or settings grants",async key=>{
 await expect(readCanonicalBackupStatus(await fx.session(key))).rejects.toThrow("CAPABILITY_DENIED");
});
it("denies stale owner and a revoked nonowner capability before status publication",async()=>{
 const stale=await fx.session("owner",1500);
 await new Promise(resolve=>setTimeout(resolve,1600));
 await expect(readCanonicalBackupStatus(stale)).rejects.toThrow(/SESSION|EXPIRED/);
 const prior=await fx.session("admin");await fx.setGrants("admin",{});
 await expect(readCanonicalBackupStatus(prior)).rejects.toThrow(/STALE|PERMISSIONS|ACCOUNT|SESSION/);
});
it("missing archive, symlink and corrupt history never claim verified availability",async()=>{
 const handle=await fx.session("owner");
 await unlink(path.join(root,"backups",id));
 expect((await readCanonicalBackupStatus(handle)).lastRecordedVerified?.matchesRecordedSize).toBe(false);
 await symlink(path.join(root,"backups",".backup-state","backup-config.json"),path.join(root,"backups",id));
 expect((await readCanonicalBackupStatus(handle)).lastRecordedVerified?.matchesRecordedSize).toBe(false);
 const historyPath=path.join(root,"backups",".backup-state","history.json");
 await writeFile(historyPath,'{"records":[{"backupId":"../secret"}]}');
 expect(await readCanonicalBackupStatus(handle)).toMatchObject({evidence:"unavailable",recordedVerifiedCount:null,lastRecordedVerified:null,restoreVerified:false});
 await writeFile(historyPath,history);
 const configPath=path.join(root,"backups",".backup-state","backup-config.json");
 await writeFile(configPath,'{"backupEnabled":"bad"}');
 expect((await readCanonicalBackupStatus(handle)).policy).toBeNull();
 await writeFile(configPath,config);
});
