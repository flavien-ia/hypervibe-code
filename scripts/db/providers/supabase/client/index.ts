import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { env } from "~/env.js";
import * as schema from "./schema";
import { supabaseSsl, withoutSslMode } from "./supabase-tls";

// One pool per server instance, kept between requests (and between reloads in development):
// a serverless host starts many instances, each one holding only a few connections. The
// connection goes through Supabase's pooler, in transaction mode, and checks its certificate
// with Supabase's authority (./supabase-tls.ts).
const globalForDb = globalThis as unknown as { pool: Pool | undefined };

const pool =
  globalForDb.pool ??
  new Pool({ connectionString: withoutSslMode(env.DATABASE_URL), ssl: supabaseSsl, max: 3, idleTimeoutMillis: 10_000 });
if (env.NODE_ENV !== "production") globalForDb.pool = pool;

export const db = drizzle(pool, { schema });
