/** Three small apps as people bring them: made without this platform in mind. Texts and not files, so no tool takes them for apps of this repository. */
export type Files = Readonly<Record<string, string>>;

export const PYTHON: Files = {
  "requirements.txt": "fastapi==0.135.0\nuvicorn==0.44.0\npsycopg[binary]==3.3.3\npsycopg-pool==3.3.0\n",
  "main.py": `import os
from fastapi import FastAPI
from psycopg_pool import ConnectionPool

pool = ConnectionPool(os.environ["DATABASE_URL"], open=False)
app = FastAPI()


@app.on_event("startup")
def start():
    with pool.connection() as conn:
        conn.execute("""create table if not exists entries (id bigint, title text)""")
`,
};

export const NEXT: Files = {
  "package.json": JSON.stringify({ scripts: { build: "next build", start: "next start" }, dependencies: { next: "16.5.3", pg: "8.23.1", react: "19.3.1" } }),
  "next.config.ts": 'import type { NextConfig } from "next";\nconst nextConfig: NextConfig = {};\nexport default nextConfig;\n',
  "lib/db.ts": 'import { Pool } from "pg";\nexport const pool = new Pool({ connectionString: process.env.DATABASE_URL });\nexport const ensureTable = () => pool.query(`create table if not exists entries (id bigint)`);\n',
  "app/page.tsx": 'import { pool } from "@/lib/db";\nexport default async function Home() {\n  return <p>{(await pool.query("select 1")).rowCount}</p>;\n}\n',
  ".gitignore": "node_modules\n.next\n.env*.local\n",
};

/** What stands in its `.env`: nothing of it may ever be shown. */
export const IN_ITS_ENV = "made-up-value-that-must-not-be-shown";

export const VITE_SUPABASE: Files = {
  "package.json": JSON.stringify({ scripts: { dev: "vite", build: "vite build" }, dependencies: { "@supabase/supabase-js": "2.121.0", react: "19.3.1" }, devDependencies: { vite: "8.4.3" } }),
  "index.html": '<!doctype html><div id="root"></div><script type="module" src="/src/main.tsx"></script>\n',
  "vite.config.ts": 'import { defineConfig } from "vite";\nexport default defineConfig({ server: { host: "::", port: 8080 } });\n',
  "src/main.tsx": 'import { createClient } from "@supabase/supabase-js";\nexport const supabase = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY);\n',
  "supabase/migrations/20261201120000_entries.sql": "create table public.entries (user_id uuid default auth.uid());\n",
  ".gitignore": "node_modules\ndist\n*.local\n",
  ".env": `VITE_SUPABASE_URL=https://${IN_ITS_ENV}.example\nVITE_SUPABASE_PUBLISHABLE_KEY=${IN_ITS_ENV}\n`,
};
