import { Pool as NeonPool, neonConfig } from '@neondatabase/serverless';
import { drizzle as drizzleNeon } from 'drizzle-orm/neon-serverless';
import { Pool as PostgresPool } from 'pg';
import { drizzle as drizzlePostgres } from 'drizzle-orm/node-postgres';
import ws from "ws";
import * as schema from "@shared/schema";

neonConfig.webSocketConstructor = ws;

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

const databaseHost = new URL(connectionString).hostname;
const usesDirectPostgres = ["localhost", "127.0.0.1", "::1"].includes(databaseHost);

const postgresPool = usesDirectPostgres
  ? new PostgresPool({ connectionString })
  : undefined;
const neonPool = usesDirectPostgres
  ? undefined
  : new NeonPool({ connectionString });

type DatabasePool = {
  query<T = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: T[]; rowCount: number | null }>;
  end(): Promise<void>;
};

export const pool = (postgresPool ?? neonPool!) as DatabasePool;
export const db = postgresPool
  ? drizzlePostgres({ client: postgresPool, schema })
  : drizzleNeon({ client: neonPool!, schema });

// Drizzle wraps driver errors, so the Postgres code may sit on `cause`.
export function isUniqueViolation(error: unknown): boolean {
  const err = error as { code?: unknown; cause?: { code?: unknown } } | null | undefined;
  return (err?.cause?.code ?? err?.code) === "23505";
}
