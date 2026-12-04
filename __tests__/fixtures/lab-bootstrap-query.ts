// These lab unit suites emulate the SQL boundary. Preserve receipts across the
// separate migration connections used by the real schema initializer.
export function labBootstrapQuery() {
  const receipts = new Map<string, {version:string;name:string;checksum:string;adopted:boolean;applied_at:Date}>();
  let registered = false;
  return async (sql: string, values: unknown[] = []) => {
    if (sql.includes("AS markers")) return {rows:[{markers:"0",users_kind:null,parties_kind:null}]};
    if (sql.includes("AS present")) return {rows:[{present:false}]};
    if (sql.includes("to_regclass('public.schema_migrations') IS NOT NULL AS exists")) return {rows:[{exists:registered}]};
    if (sql.includes("CREATE TABLE IF NOT EXISTS schema_migrations")) registered=true;
    if (sql.includes("SELECT version, name, checksum, applied_at, adopted FROM schema_migrations")) {
      return {rows:[...receipts.values()].sort((a,b)=>a.version.localeCompare(b.version))};
    }
    if (sql.includes("INSERT INTO schema_migrations (version, name, checksum, adopted)")) {
      const [version,name,checksum,adopted] = values;
      receipts.set(String(version),{version:String(version),name:String(name),checksum:String(checksum),adopted:adopted===true,applied_at:new Date(0)});
    }
    return {rows:[]};
  };
}
