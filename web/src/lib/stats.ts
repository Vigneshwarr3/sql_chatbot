import { Pool } from 'pg'

let pool: Pool | null = null
function getPool(): Pool {
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
      max: 2,
      idleTimeoutMillis: 20000,
      connectionTimeoutMillis: 5000,
    })
  }
  return pool
}

export type DatasetStats = {
  lastIncidentDate: Date
  totalRows: number
}

export async function getDatasetStats(): Promise<DatasetStats> {
  const client = await getPool().connect()
  try {
    const { rows } = await client.query(
      `SELECT MAX("INCIDENT_DATE") AS last_incident_date, COUNT(*) AS total_rows FROM crime_incidents`,
    )
    return {
      lastIncidentDate: rows[0].last_incident_date as Date,
      totalRows: Number(rows[0].total_rows),
    }
  } finally {
    client.release()
  }
}
