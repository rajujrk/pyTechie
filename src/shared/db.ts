/** Database tool: data-source model, driver catalog and SQL statement splitting (shared by all processes). */

export interface DataSource {
  id: string
  name: string
  kind: string
  scope: 'project' | 'global'
  host?: string
  port?: number
  user?: string
  database?: string
  /** embedded databases (SQLite, DuckDB) */
  file?: string
  /** connection URL (SQLAlchemy / MongoDB URI); overrides host fields when set */
  url?: string
  auth?: 'password' | 'none'
  savePassword?: 'forever' | 'never'
  readOnly?: boolean
  autoCommit?: boolean
  startup?: string
  rowLimit?: number
  color?: string
  comment?: string
  ssh?: { enabled: boolean; host: string; port?: number; user: string; keyFile?: string }
  sslMode?: string
  /** visible schemas; empty = all */
  schemas?: string[]
  /** extra driver keyword arguments */
  props?: Record<string, string>
}

export type DbFamily =
  | 'sqlite' | 'duckdb' | 'postgres' | 'mysql' | 'mssql' | 'oracle' | 'clickhouse' | 'snowflake' | 'bigquery' | 'trino'
  | 'databricks' | 'cassandra' | 'mongo' | 'redis' | 'exasol' | 'vertica' | 'db2' | 'hana' | 'teradata' | 'firebird' | 'sqlalchemy'

export interface DbKind {
  kind: string
  name: string
  family: DbFamily
  port?: number
  database?: string
  /** file-based: shows a File field instead of host/port */
  embedded?: boolean
  /** pip requirement(s) installed into PyTechie's private driver environment */
  pip: string[]
  /** import name used to check the driver is present */
  module: string
  color: string
  /** shown in the "Create Data Source" shortlist */
  popular?: boolean
  /** extra connection fields shown under General */
  fields?: Array<{ key: string; label: string; placeholder?: string }>
  /** label for the database field (e.g. Service name, Project, Catalog) */
  databaseLabel?: string
  hostLabel?: string
  noSql?: boolean
}

export const DB_KINDS: DbKind[] = [
  { kind: 'postgresql', name: 'PostgreSQL', family: 'postgres', port: 5432, database: 'postgres', pip: ['psycopg[binary]'], module: 'psycopg', color: '#5b8fd6', popular: true },
  { kind: 'mysql', name: 'MySQL', family: 'mysql', port: 3306, pip: ['PyMySQL'], module: 'pymysql', color: '#e48e00', popular: true },
  { kind: 'mssql', name: 'Microsoft SQL Server', family: 'mssql', port: 1433, database: 'master', pip: ['pymssql'], module: 'pymssql', color: '#d24939', popular: true },
  { kind: 'sqlite', name: 'SQLite', family: 'sqlite', embedded: true, pip: [], module: 'sqlite3', color: '#4aa3df' },
  { kind: 'duckdb', name: 'DuckDB', family: 'duckdb', embedded: true, pip: ['duckdb'], module: 'duckdb', color: '#e6c229' },
  { kind: 'mariadb', name: 'MariaDB', family: 'mysql', port: 3306, pip: ['PyMySQL'], module: 'pymysql', color: '#c0765a' },
  { kind: 'oracle', name: 'Oracle', family: 'oracle', port: 1521, database: 'FREEPDB1', databaseLabel: 'Service name', pip: ['oracledb'], module: 'oracledb', color: '#e2231a' },
  { kind: 'clickhouse', name: 'ClickHouse', family: 'clickhouse', port: 8123, database: 'default', pip: ['clickhouse-connect'], module: 'clickhouse_connect', color: '#f5d300' },
  { kind: 'cockroach', name: 'CockroachDB', family: 'postgres', port: 26257, database: 'defaultdb', pip: ['psycopg[binary]'], module: 'psycopg', color: '#6933ff' },
  { kind: 'redshift', name: 'Amazon Redshift', family: 'postgres', port: 5439, database: 'dev', pip: ['psycopg[binary]'], module: 'psycopg', color: '#c7254e' },
  { kind: 'aurora-mysql', name: 'Amazon Aurora MySQL', family: 'mysql', port: 3306, pip: ['PyMySQL'], module: 'pymysql', color: '#ff9900' },
  { kind: 'aurora-postgres', name: 'Amazon Aurora PostgreSQL', family: 'postgres', port: 5432, database: 'postgres', pip: ['psycopg[binary]'], module: 'psycopg', color: '#ff9900' },
  { kind: 'azuresql', name: 'Azure SQL Database', family: 'mssql', port: 1433, pip: ['pymssql'], module: 'pymssql', color: '#0089d6' },
  { kind: 'yugabyte', name: 'YugabyteDB', family: 'postgres', port: 5433, database: 'yugabyte', pip: ['psycopg[binary]'], module: 'psycopg', color: '#ff6e42' },
  { kind: 'greenplum', name: 'Greenplum', family: 'postgres', port: 5432, database: 'postgres', pip: ['psycopg[binary]'], module: 'psycopg', color: '#3bb273' },
  { kind: 'timescale', name: 'TimescaleDB', family: 'postgres', port: 5432, database: 'postgres', pip: ['psycopg[binary]'], module: 'psycopg', color: '#fdb515' },
  { kind: 'tidb', name: 'TiDB', family: 'mysql', port: 4000, pip: ['PyMySQL'], module: 'pymysql', color: '#e30c34' },
  { kind: 'snowflake', name: 'Snowflake', family: 'snowflake', hostLabel: 'Account', pip: ['snowflake-connector-python'], module: 'snowflake.connector', color: '#29b5e8', fields: [{ key: 'warehouse', label: 'Warehouse' }, { key: 'role', label: 'Role' }] },
  { kind: 'bigquery', name: 'Google BigQuery', family: 'bigquery', databaseLabel: 'Project ID', pip: ['google-cloud-bigquery'], module: 'google.cloud.bigquery', color: '#4386fa' },
  { kind: 'trino', name: 'Trino', family: 'trino', port: 8080, databaseLabel: 'Catalog', pip: ['trino'], module: 'trino', color: '#dd00a1' },
  { kind: 'presto', name: 'Presto', family: 'trino', port: 8080, databaseLabel: 'Catalog', pip: ['trino'], module: 'trino', color: '#5890ff' },
  { kind: 'databricks', name: 'Databricks', family: 'databricks', port: 443, databaseLabel: 'Catalog', pip: ['databricks-sql-connector'], module: 'databricks.sql', color: '#ff3621', fields: [{ key: 'httpPath', label: 'HTTP path', placeholder: '/sql/1.0/warehouses/…' }] },
  { kind: 'cassandra', name: 'Apache Cassandra', family: 'cassandra', port: 9042, databaseLabel: 'Keyspace', pip: ['cassandra-driver'], module: 'cassandra', color: '#1287b1', noSql: true },
  { kind: 'mongodb', name: 'MongoDB', family: 'mongo', port: 27017, pip: ['pymongo'], module: 'pymongo', color: '#47a248', noSql: true, fields: [{ key: 'authSource', label: 'Auth database', placeholder: 'admin' }] },
  { kind: 'redis', name: 'Redis', family: 'redis', port: 6379, database: '0', databaseLabel: 'Database index', pip: ['redis'], module: 'redis', color: '#dc382d', noSql: true },
  { kind: 'exasol', name: 'Exasol', family: 'exasol', port: 8563, databaseLabel: 'Schema', pip: ['pyexasol'], module: 'pyexasol', color: '#7fbc42' },
  { kind: 'vertica', name: 'Vertica', family: 'vertica', port: 5433, pip: ['vertica-python'], module: 'vertica_python', color: '#1e90ff' },
  { kind: 'db2', name: 'IBM Db2', family: 'db2', port: 50000, pip: ['ibm_db'], module: 'ibm_db_dbi', color: '#054ada' },
  { kind: 'hana', name: 'SAP HANA', family: 'hana', port: 30015, pip: ['hdbcli'], module: 'hdbcli', color: '#0faaff' },
  { kind: 'teradata', name: 'Teradata Vantage', family: 'teradata', port: 1025, pip: ['teradatasql'], module: 'teradatasql', color: '#f37440' },
  { kind: 'firebird', name: 'Firebird', family: 'firebird', port: 3050, databaseLabel: 'Database path', pip: ['firebird-driver'], module: 'firebird.driver', color: '#f26422' },
  { kind: 'sqlalchemy', name: 'Other (SQLAlchemy URL)', family: 'sqlalchemy', pip: ['SQLAlchemy'], module: 'sqlalchemy', color: '#d71f00' }
]

export const dbKind = (kind: string): DbKind => DB_KINDS.find((k) => k.kind === kind) ?? DB_KINDS[DB_KINDS.length - 1]

/** Display URL for a data source (never includes the password). */
export function dataSourceUrl(ds: DataSource): string {
  const k = dbKind(ds.kind)
  if (ds.url) return ds.url
  if (k.embedded) return `${k.kind}:${ds.file ?? ''}`
  const user = ds.user ? `${ds.user}@` : ''
  const port = ds.port ?? k.port
  return `${k.kind}://${user}${ds.host ?? 'localhost'}${port ? `:${port}` : ''}${ds.database ? `/${ds.database}` : ''}`
}

export interface SqlStatement {
  text: string
  start: number
  end: number
}

/**
 * Splits a script into statements on `;`, ignoring semicolons inside quotes, comments and
 * PostgreSQL dollar-quoted bodies. Offsets let the console run "the statement at the caret".
 */
export function splitStatements(sql: string): SqlStatement[] {
  const out: SqlStatement[] = []
  let start = 0
  let i = 0
  const push = (end: number): void => {
    const raw = sql.slice(start, end)
    const lead = raw.length - raw.trimStart().length
    const text = raw.trim()
    if (text && !/^(--[^\n]*\n?|\/\*[\s\S]*?\*\/|\s)*$/.test(text)) out.push({ text, start: start + lead, end: start + lead + text.length })
  }
  while (i < sql.length) {
    const c = sql[i]
    const n = sql[i + 1]
    if (c === '-' && n === '-') {
      const e = sql.indexOf('\n', i)
      i = e < 0 ? sql.length : e + 1
    } else if (c === '/' && n === '*') {
      const e = sql.indexOf('*/', i + 2)
      i = e < 0 ? sql.length : e + 2
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1
      while (j < sql.length) {
        if (sql[j] === c && sql[j + 1] === c) j += 2
        else if (sql[j] === c) break
        else if (sql[j] === '\\' && c === "'") j += 2
        else j++
      }
      i = j + 1
    } else if (c === '[') {
      const e = sql.indexOf(']', i + 1)
      i = e < 0 ? sql.length : e + 1
    } else if (c === '$') {
      const m = /^\$[A-Za-z_]*\$/.exec(sql.slice(i))
      if (m) {
        const e = sql.indexOf(m[0], i + m[0].length)
        i = e < 0 ? sql.length : e + m[0].length
      } else i++
    } else if (c === ';') {
      push(i)
      start = i + 1
      i++
    } else i++
  }
  push(sql.length)
  return out
}

/** The statement that contains (or ends right before) the caret offset. */
export function statementAt(sql: string, offset: number): SqlStatement | null {
  const all = splitStatements(sql)
  return all.find((s) => offset >= s.start && offset <= s.end + 1) ?? [...all].reverse().find((s) => s.end <= offset) ?? all[0] ?? null
}

/** Quotes an identifier the way the data source's dialect expects. */
export function quoteIdent(family: DbFamily, name: string): string {
  if (family === 'mysql' || family === 'clickhouse' || family === 'databricks' || family === 'bigquery') return '`' + name.replace(/`/g, '``') + '`'
  if (family === 'mssql') return '[' + name.replace(/]/g, ']]') + ']'
  return '"' + name.replace(/"/g, '""') + '"'
}

export type RowFormat = 'tsv' | 'csv' | 'json' | 'markdown' | 'sql'

/** Grid copy/export formats (the worker streams whole tables; this formats what is on screen). */
export function formatRows(fmt: RowFormat, columns: string[], rows: unknown[][], table = 'my_table'): string {
  const text = (v: unknown): string => (v === null || v === undefined ? '' : String(v))
  if (fmt === 'tsv') return [columns, ...rows.map((r) => r.map((v) => text(v).replace(/[\t\n]/g, ' ')))].map((r) => r.join('\t')).join('\n')
  if (fmt === 'csv') {
    const q = (v: unknown): string => (/[",\n]/.test(text(v)) ? `"${text(v).replace(/"/g, '""')}"` : text(v))
    return [columns.map(q), ...rows.map((r) => r.map(q))].map((r) => r.join(',')).join('\n')
  }
  if (fmt === 'json') return JSON.stringify(rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i] ?? null]))), null, 2)
  if (fmt === 'markdown') {
    const cellText = (v: unknown): string => (v === null ? 'NULL' : text(v)).replace(/\|/g, '\\|').replace(/\n/g, ' ')
    return [`| ${columns.join(' | ')} |`, `|${columns.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map(cellText).join(' | ')} |`)].join('\n')
  }
  const lit = (v: unknown): string => (v === null || v === undefined ? 'NULL' : typeof v === 'number' || typeof v === 'boolean' ? String(v) : `'${String(v).replace(/'/g, "''")}'`)
  return rows.map((r) => `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${r.map(lit).join(', ')});`).join('\n')
}

const READ_ONLY_OK =/^\s*(select|with|show|explain|describe|desc|pragma|values|table|use|set\s+search_path)\b/i
/** Client-side guard for read-only data sources (drivers without a native read-only mode). */
export const isReadOnlyStatement = (sql: string): boolean => READ_ONLY_OK.test(sql.replace(/^(\s*(--[^\n]*\n|\/\*[\s\S]*?\*\/))*/, ''))
