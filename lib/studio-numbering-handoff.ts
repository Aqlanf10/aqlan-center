import type { DbPool } from "./db";
import { resolveClientLineage, sealStudioNumberingSource, type StudioNumberingWitness } from "./patient-numbering-authority";
import { studioPrivacyReceipts } from "./experimental-migration-lineage";

/** Maintenance operation against the original Studio database and its independent
 * external record. Archives cannot release their own number writer through this path. */
export async function handoffStudioNumbering(pool: Pick<DbPool, "connect">, expected: StudioNumberingWitness): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('patient_numbering'))");
    const { rows: [writer] } = await client.query(`SELECT w.instance_id::text AS id
      FROM patient_number_writer w WHERE singleton AND state='restored'
        AND archive_writer=instance_id AND successor IS NULL
        AND EXISTS (SELECT 1 FROM schema_migrations WHERE version='0095'
          AND name='ortho_privacy_permissions' AND NOT adopted AND checksum=ANY($1::text[]))
      FOR UPDATE`, [studioPrivacyReceipts]);
    if (!writer || expected.lineage !== await resolveClientLineage(client)) throw new Error("STUDIO_NUMBERING_WRITER_MISMATCH");
    const { rows: [policy] } = await client.query("SELECT value FROM settings WHERE key='__owner.patient_numbering'");
    const source = await sealStudioNumberingSource(expected, writer.id, policy?.value ?? null);
    for (const [prefix,start] of Object.entries(source.startNumbers)) {
      const issued = source.reservedThrough[prefix] ?? "0";
      if (prefix === "P") {
        const floor = BigInt(start) - 1n > BigInt(issued) ? BigInt(start) - 1n : BigInt(issued);
        if (floor > 0n) await client.query(`SELECT setval('patient_number_seq', greatest(last_value,$1::bigint),
          is_called OR last_value <= $1::bigint) FROM patient_number_seq`, [floor.toString()]);
      } else {
        await client.query(`INSERT INTO patient_number_series(prefix,starting_number,last_issued) VALUES($1,$2,$3)
          ON CONFLICT(prefix) DO UPDATE SET starting_number=greatest(patient_number_series.starting_number,excluded.starting_number),
          last_issued=greatest(patient_number_series.last_issued,excluded.last_issued)`, [prefix,start,issued]);
      }
    }
    await client.query(`INSERT INTO patient_numbering_policy(singleton,minimum_next,version,prefix)
      VALUES(true,greatest(7000,$1::bigint),2,$2) ON CONFLICT(singleton) DO UPDATE SET
      minimum_next=greatest(patient_numbering_policy.minimum_next,excluded.minimum_next),version=patient_numbering_policy.version+1,
      prefix=excluded.prefix WHERE patient_numbering_policy.prefix<>excluded.prefix
        OR patient_numbering_policy.minimum_next<excluded.minimum_next`, [source.startNumbers.P ?? "7000", source.activePrefix]);
    await client.query("UPDATE patient_number_writer SET state='active', archive_writer=NULL WHERE instance_id=$1", [writer.id]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  } finally { client.release(); }
}
