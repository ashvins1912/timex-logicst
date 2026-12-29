import {workbookAudit} from "./workbook-audit.js";
import { databaseUrl } from "./transport.js";
import pg from 'pg';
import {SCHEMA_VERSION} from '../schema-version.js';

// A production build without an approved migration must never publish code
// expecting an incompatible database. This probe performs no writes.
export async function verifyReleaseSchema(query, expected=SCHEMA_VERSION){
  let rows;
  try{({rows}=await query('SELECT version FROM timex_meta'));}
  catch{throw Error('Production database schema could not be verified. Keep the current deployment; check the database connection and initialize only if approved.');}
  if(rows.length!==1||Number(rows[0].version)!==expected)
    throw Error('Production database schema is not '+expected+'. Release blocked until a verified backup and approved migration are complete.');
  return expected;
}
export async function verifyProductionDatabase(connectionString){
  if(!connectionString?.trim())throw Error('Production database is not configured. Release blocked.');
  const client=new pg.Client({connectionString:databaseUrl(connectionString),connectionTimeoutMillis:10000,statement_timeout:10000});
  try{await client.connect();const version=await verifyReleaseSchema(q=>client.query(q));
    await workbookAudit(client);return version;}
  catch(e){if(e.message.startsWith('Production database'))throw e;throw Error('Production database connection could not be verified. Release blocked.');}
  finally{await client.end().catch(()=>{});}
}
