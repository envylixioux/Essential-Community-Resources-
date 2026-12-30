#!/usr/bin/env node
/*
 * Saves a copy of every directory table as one JSON file.
 *
 *   SUPABASE_URL=… SUPABASE_SECRET_KEY=… node tools/backup-directory.mjs FILE.json
 *   node tools/backup-directory.mjs --restore FILE.json RESTORE.sql
 *
 * The free Supabase plan keeps no backups, so .github/workflows/weekly-backup.yml
 * runs this every week. The file holds team notes and contact names: keep it
 * private. --restore turns a backup into SQL that adds back missing rows and
 * leaves rows that still exist alone.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { insertSql } from "./lib/directory.mjs";

const TABLES = { categories: "kind,id", areas: "id", zip_codes: "zip_from,zip_to", resources: "id" };
const args = process.argv.slice(2);

if (args[0] === "--restore") {
  const b = JSON.parse(readFileSync(args[1], "utf8"));
  writeFileSync(args[2], "begin;\n" + Object.entries(TABLES).map(([t, k]) => insertSql(t, b.tables[t], `on conflict (${k.replace(",", ", ")}) do nothing`)).join("") + "commit;\n");
  console.log("Wrote " + args[2]);
} else {
  const base = (process.env.SUPABASE_URL || "").replace(/\/+$/, ""), key = process.env.SUPABASE_SECRET_KEY || "";
  if (!base || !key || !args[0]) { console.error("Set SUPABASE_URL and SUPABASE_SECRET_KEY, and give a file name."); process.exit(1); }
  const tables = {};
  for (const [t, order] of Object.entries(TABLES)) {
    tables[t] = [];
    for (let from = 0; ; from += 1000) {
      const res = await fetch(`${base}/rest/v1/${t}?select=*&order=${order}&limit=1000&offset=${from}`, { headers: { apikey: key } });
      if (!res.ok) { console.error(`Could not read ${t}: HTTP ${res.status}`); process.exit(1); }
      const rows = await res.json();
      tables[t].push(...rows);
      if (rows.length < 1000) break;
    }
  }
  if (!tables.resources.length) { console.error("The resources table is empty. Not saving an empty backup."); process.exit(1); }
  writeFileSync(args[0], JSON.stringify({ saved: new Date().toISOString(), tables }));
  console.log(Object.entries(tables).map(([t, r]) => `${t}: ${r.length}`).join(", "));
}
