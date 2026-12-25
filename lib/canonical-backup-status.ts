import "server-only";
import path from "node:path";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { type VerifiedDurableSession } from "./staff-durable-session";
import { runCanonicalReadSnapshot } from "./canonical-read-snapshot";
import { withDefaults } from "./settings";
import { type BackupRunConfig, type VolumeBackupConfigPatch, mergeBackupRunConfig, parseVolumeBackupConfigPatch, resolveBackupRunConfig, VOLUME_BACKUP_CONFIG_FILE_NAME } from "./backupConfig";
import { isValidTimeZone, nextScheduledRunIso } from "./backupSchedule";
import { backupStateDir, isValidBackupArchiveId, resolveBackupArchivePath, resolveBackupDirectory } from "./backupVolume";
import { HISTORY_FILE_NAME } from "./backupHistory";

const KEYS = ["backup.enabled","backup.schedule_enabled","backup.schedule_time","backup.schedule_timezone","backup.retention_daily_count","backup.retention_weekly_count","backup.destination_railway_volume","backup.destination_google_drive","backup.destination_s3"];
const BOUND = 2 * 1024 * 1024;
type ReadState = "read" | "absent" | "unavailable";
type JsonResult = { state: "read"; value: unknown } | { state: "absent" | "unavailable" };
type HistoryRow = { backupId:string; createdAt:string; status:"verified"|"failed"|"deleted"; archiveBytes:number; documentCount:number; archiveSha256:string; deletedAt?:unknown };
export interface CanonicalBackupStatus {
  mode:"canonical-status-only";
  policy: (BackupRunConfig & {nextScheduledRun:string|null}) | null;
  evidence: "recorded"|"absent"|"unavailable";
  volumeConfigured:boolean;
  documentsDirectoryPresent:boolean|null;
  recordedVerifiedCount:number|null;
  recordedTotalBytes:number|null;
  lastAttempt:{createdAt:string;status:HistoryRow["status"]}|null;
  lastFailure:{createdAt:string}|null;
  lastRecordedVerified:{createdAt:string;archiveBytes:number;documentCount:number;matchesRecordedSize:boolean}|null;
  restoreVerified:false;
}
function missing(error: unknown) { return (error as NodeJS.ErrnoException)?.code === "ENOENT"; }
async function realDirectory(directory:string):Promise<boolean> {
  try { const info=await lstat(directory);return info.isDirectory()&&!info.isSymbolicLink()&&(await realpath(directory))===directory; }
  catch { return false; }
}
async function boundedJson(file:string):Promise<JsonResult> {
  const parent=path.dirname(file);
  if (!(await realDirectory(parent))) return {state:"unavailable"};
  try {
    const info=await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size>BOUND || await realpath(file)!==file) return {state:"unavailable"};
    // Nonblocking + NOFOLLOW prevents a substituted FIFO/symlink from becoming a data source.
    const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const stat=await handle.stat();
      if(!stat.isFile()||stat.size>BOUND||stat.dev!==info.dev||stat.ino!==info.ino) return {state:"unavailable"};
      const buffer=Buffer.alloc(stat.size+1);
      let n=0;
      while(n<buffer.length){const result=await handle.read(buffer,n,buffer.length-n,n);if(!result.bytesRead)break;n+=result.bytesRead;}
      if(n!==stat.size)return {state:"unavailable"};
      return {state:"read",value:JSON.parse(buffer.subarray(0,n).toString("utf8"))};
    }finally{await handle.close();}
  }catch(error){return {state:missing(error)?"absent":"unavailable"};}
}
function decodeHistory(value:unknown):HistoryRow[]|null {
  if(!value||typeof value!=="object")return null;
  const rows=(value as {records?:unknown}).records;
  if(!Array.isArray(rows)||rows.length>500)return null;
  const ids=new Set<string>();
  const out:HistoryRow[]=[];
  for(const row of rows){
    if(!row||typeof row!=="object"||!isValidBackupArchiveId(row.backupId)||ids.has(row.backupId)
      ||typeof row.createdAt!=="string"||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(row.createdAt)||!Number.isFinite(Date.parse(row.createdAt))
      ||!["verified","failed","deleted"].includes(row.status)||!Number.isSafeInteger(row.archiveBytes)||row.archiveBytes<0
      ||!Number.isSafeInteger(row.documentCount)||row.documentCount<0
      ||typeof row.archiveSha256!=="string"||!(row.status==="failed"||/^[a-f0-9]{64}$/.test(row.archiveSha256)))return null;
    ids.add(row.backupId);
    out.push({backupId:row.backupId,createdAt:new Date(row.createdAt).toISOString(),status:row.status,archiveBytes:row.archiveBytes,documentCount:row.documentCount,archiveSha256:row.archiveSha256,deletedAt:row.deletedAt});
  }
  return out.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
}
async function fileMatchesRecordedSize(backupDir:string,row:HistoryRow):Promise<boolean>{
  try{
    const file=resolveBackupArchivePath(backupDir,row.backupId);
    const stat=await lstat(file);
    return stat.isFile()&&!stat.isSymbolicLink()&&stat.size===row.archiveBytes&&(await realpath(file))===file;
  }catch{return false;}
}
interface FileStatus {
  history:HistoryRow[]|null; historyState:ReadState; patch:VolumeBackupConfigPatch|null; configState:ReadState;
  volumeConfigured:boolean; documentsDirectoryPresent:boolean|null; lastMatches:boolean;
}
async function readFileStatus():Promise<FileStatus>{
  const raw=process.env.RAILWAY_VOLUME_MOUNT_PATH?.trim()??"";
  const docs=process.env.DOCUMENTS_DIR?.trim()??"";
  const base:FileStatus={history:null,historyState:"unavailable",patch:null,configState:"unavailable",volumeConfigured:!!raw,documentsDirectoryPresent:null,lastMatches:false};
  if(!raw||!path.isAbsolute(raw))return base;
  const root=path.resolve(raw);
  if(!(await realDirectory(root)))return base;
  if(docs&&path.isAbsolute(docs)){
    const resolved=path.resolve(docs),relative=path.relative(root,resolved);
    base.documentsDirectoryPresent=relative!==""&&!relative.startsWith("..")&&!path.isAbsolute(relative)&&await realDirectory(resolved);
  }
  const dir=resolveBackupDirectory(root);
  if(!(await realDirectory(dir)))return base;
  const state=backupStateDir(dir);
  if(!(await realDirectory(state)))return base;
  const [history, config]=await Promise.all([boundedJson(path.join(state,HISTORY_FILE_NAME)),boundedJson(path.join(state,VOLUME_BACKUP_CONFIG_FILE_NAME))]);
  base.historyState=history.state; base.configState=config.state;
  if(history.state==="read"){
    base.history=decodeHistory(history.value);
    if(!base.history)base.historyState="unavailable";
  }
  if(config.state==="read"){
    const parsed=parseVolumeBackupConfigPatch(config.value);
    if(parsed.ok)base.patch=parsed.patch;else base.configState="unavailable";
  }else if(config.state==="absent")base.patch={};
  const verified=base.history?.find(row=>row.status==="verified"&&!row.deletedAt);
  if(verified)base.lastMatches=await fileMatchesRecordedSize(dir,verified);
  return base;
}
function ownerRequired(scope:{ownerMay(operation:"clinic.backup.manage"):boolean}) {
  if(!scope.ownerMay("clinic.backup.manage"))throw new Error("STAFF_OPERATION_CAPABILITY_DENIED");
}
/**
 * Two bounded admissions: before touching filesystem metadata and again before
 * publication. No authority lease/action/DB cursor survives across FS reads.
 * Metadata is a point-in-time observation, not a fresh archive verification.
 */
export async function readCanonicalBackupStatus(handle:VerifiedDurableSession):Promise<CanonicalBackupStatus> {
  const options={errorPrefix:"STAFF_READ_BACKUP_STATUS",maxBytes:16384};
  await runCanonicalReadSnapshot(handle,"settings.view",async(_q,scope)=>{ownerRequired(scope);return true;},options);
  const file=await readFileStatus();
  return runCanonicalReadSnapshot<CanonicalBackupStatus>(handle,"settings.view",async(q,scope)=>{
    ownerRequired(scope);
    const rows=await q.query<{key:string;value:string}>("SELECT key,value FROM settings WHERE key=ANY($1::text[])",[KEYS]);
    const stored=Object.fromEntries(rows.rows.map(row=>[row.key,row.value]));
    const policy=file.patch===null?null:mergeBackupRunConfig(resolveBackupRunConfig(withDefaults(stored)),file.patch);
    // Policy schedule is derived from persisted config only, never evidence of an operating job.
    const projectedPolicy=policy&&isValidTimeZone(policy.scheduleTimeZone)&&policy.scheduleTimeZone.length<=64?{...policy,nextScheduledRun:policy.backupEnabled?nextScheduledRunIso(policy):null}:null;
    const verified=file.history?.filter(row=>row.status==="verified"&&!row.deletedAt)??[];
    const bytes=verified.reduce((sum,row)=>sum+row.archiveBytes,0);
    const attempt=file.history?.[0],failure=file.history?.find(row=>row.status==="failed"),latest=verified[0];
    return {mode:"canonical-status-only",policy:projectedPolicy,
      evidence:file.historyState==="read"?"recorded":file.historyState==="absent"?"absent":"unavailable",
      volumeConfigured:file.volumeConfigured,documentsDirectoryPresent:file.documentsDirectoryPresent,
      recordedVerifiedCount:file.history===null?null:verified.length,
      recordedTotalBytes:file.history===null||!Number.isSafeInteger(bytes)?null:bytes,
      lastAttempt:attempt?{createdAt:attempt.createdAt,status:attempt.status}:null,
      lastFailure:failure?{createdAt:failure.createdAt}:null,
      lastRecordedVerified:latest?{createdAt:latest.createdAt,archiveBytes:latest.archiveBytes,documentCount:latest.documentCount,matchesRecordedSize:file.lastMatches}:null,
      restoreVerified:false};
  },options);
}
