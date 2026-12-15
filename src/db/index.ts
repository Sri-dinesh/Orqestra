import { neon } from '@neondatabase/serverless';
import { Pool as NeonPool } from '@neondatabase/serverless';
import { drizzle as drizzleNeonHttp } from 'drizzle-orm/neon-http';
import { drizzle as drizzleNodePg } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';

/**
 * The app runs on Neon in production (HTTP driver), but a plain `pg` driver
 * is used for non-Neon hosts (local Postgres) so the production build can be
 * smoke-tested and debugged against a local database. Host detection: Neon
 * pooler hosts end in `.neon.tech` / `.aws.neon.tech`; everything else
 * (localhost, 127.0.0.1, docker services) uses node-postgres.
 */
type AppDatabase = ReturnType<typeof drizzleNeonHttp<typeof schema>>;
type TransactionalDatabase = ReturnType<typeof drizzleNodePg<typeof schema>>;

let database: AppDatabase | null = null;
let transactionalDatabase: TransactionalDatabase | null = null;

export function isNeonDatabaseUrl(databaseUrl: string): boolean {
  try {
    const { hostname } = new URL(databaseUrl);
    return hostname.endsWith('.neon.tech') || hostname.endsWith('.aws.neon.tech');
  } catch {
    return false;
  }
}

export function getDatabase() {
  if (database) return database;

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not configured.');
  }

  if (isNeonDatabaseUrl(databaseUrl)) {
    database = drizzleNeonHttp({ client: neon(databaseUrl), schema });
  } else {
    const pool = new Pool({ connectionString: databaseUrl, max: 5 });
    database = drizzleNodePg({ client: pool, schema }) as unknown as AppDatabase;
  }
  return database;
}

/**
 * The Neon HTTP driver cannot keep a transaction open across the full workspace
 * replacement. Use Neon serverless' WebSocket pool for writes that must be
 * atomic; ordinary reads continue to use the lower-latency HTTP driver.
 */
export function getTransactionalDatabase(): TransactionalDatabase {
  if (transactionalDatabase) return transactionalDatabase;

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not configured.');
  }

  if (isNeonDatabaseUrl(databaseUrl)) {
    const pool = new NeonPool({ connectionString: databaseUrl, max: 5 });
    transactionalDatabase = drizzleNodePg({ client: pool as unknown as Pool, schema });
  } else {
    const pool = new Pool({ connectionString: databaseUrl, max: 5 });
    transactionalDatabase = drizzleNodePg({ client: pool, schema });
  }

  return transactionalDatabase;
}
