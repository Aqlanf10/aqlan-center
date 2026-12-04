import { Pool } from "pg";
import { handoffStudioNumbering } from "../lib/studio-numbering-handoff";
import { validateLocalVerificationTarget } from "../lib/verification-target-policy.mjs";

async function main() {
  if (process.argv.slice(2).join(" ") !== "--handoff" || !process.env.PATIENT_NUMBERING_AUTHORITY_DIR) {
    throw new Error("Provide the stopped Studio authority directory and pass --handoff.");
  }
  const url=validateLocalVerificationTarget(process.env.NUMBERING_SOURCE_URL,process.env,{varName:"NUMBERING_SOURCE_URL"});
  const pool=new Pool({connectionString:url.toString(),ssl:false,max:1});
  try {
    await handoffStudioNumbering(pool,{
      lineage:process.env.STUDIO_WITNESS_LINEAGE ?? "",
      generation:process.env.STUDIO_WITNESS_GENERATION ?? "",
      sha256:process.env.STUDIO_WITNESS_SHA256 ?? "",
    });
    console.log("Sealed the Studio source and enabled the original PostgreSQL writer.");
  } finally { await pool.end(); }
}
main().catch(error=>{console.error(error instanceof Error?error.message:"Numbering handoff failed");process.exitCode=1;});
