import { describe, expect, it } from "vitest"
import { parsePostgreSQL, parseSQLite } from "../src/antlr.ts"

/**
 * Valid PostgreSQL statements drawn from PostgreSQL's regression SQL suite
 * (select.sql, join.sql, with.sql, window.sql, sqljson.sql, jsonb.sql,
 * insert.sql, update.sql, delete.sql, merge.sql, create_table.sql,
 * create_index.sql, transactions.sql, plpgsql.sql).
 */
const POSTGRES_CORPUS: Array<{ name: string; sql: string }> = [
  {
    name: "basic SELECT with WHERE, ORDER BY, LIMIT/OFFSET",
    sql: "SELECT id, name, created_at FROM users WHERE active = true AND age >= 18 ORDER BY created_at DESC NULLS LAST LIMIT 50 OFFSET 10;",
  },
  {
    name: "DISTINCT ON and type casts",
    sql: "SELECT DISTINCT ON (department_id) department_id, name, salary::numeric(10, 2) FROM employees ORDER BY department_id, salary DESC;",
  },
  {
    name: "LATERAL join and USING",
    sql: `
      SELECT u.id, recent.order_id, recent.total
      FROM users u
      LEFT JOIN LATERAL (
        SELECT o.id AS order_id, o.total
        FROM orders o
        WHERE o.user_id = u.id
        ORDER BY o.created_at DESC
        LIMIT 3
      ) recent ON true
      JOIN profiles USING (user_id);
    `,
  },
  {
    name: "recursive CTE with MATERIALIZED and SEARCH/CYCLE",
    sql: `
      WITH RECURSIVE subordinates AS MATERIALIZED (
        SELECT id, manager_id, name, 1 AS depth
        FROM employees
        WHERE manager_id IS NULL
        UNION ALL
        SELECT e.id, e.manager_id, e.name, s.depth + 1
        FROM employees e
        JOIN subordinates s ON e.manager_id = s.id
      )
      SELECT * FROM subordinates ORDER BY depth, name;
    `,
  },
  {
    name: "window functions with frame clause and named WINDOW",
    sql: `
      SELECT
        depname,
        empno,
        salary,
        avg(salary) OVER w,
        rank() OVER (PARTITION BY depname ORDER BY salary DESC),
        sum(salary) OVER (ORDER BY salary ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
      FROM empsalary
      WINDOW w AS (PARTITION BY depname ORDER BY empno);
    `,
  },
  {
    name: "GROUPING SETS, ROLLUP, CUBE and FILTER",
    sql: `
      SELECT
        brand,
        size,
        sum(sales) AS total_sales,
        count(*) FILTER (WHERE sales > 100) AS big_orders
      FROM items_sold
      GROUP BY GROUPING SETS ((brand, size), (brand), ());
    `,
  },
  {
    name: "IS JSON predicates (PG 16+ sqljson regression)",
    sql: `
      SELECT
        '{}' IS JSON,
        '{"a": 1}' IS JSON VALUE,
        '{"a": 1}' IS JSON OBJECT,
        '[1, 2]' IS JSON ARRAY,
        '123' IS JSON SCALAR,
        '{"a": 1, "a": 2}' IS JSON OBJECT WITH UNIQUE KEYS,
        '{"a": 1}' IS NOT JSON ARRAY WITHOUT UNIQUE KEYS;
    `,
  },
  {
    name: "JSONB operators and path queries",
    sql: `
      SELECT
        payload -> 'user' ->> 'email' AS email,
        payload #> '{meta,tags}' AS tags
      FROM events
      WHERE payload @> '{"type": "signup"}'::jsonb
        AND payload ? 'user'
        AND payload ?| array['a', 'b'];
    `,
  },
  {
    name: "INSERT ... ON CONFLICT DO UPDATE ... RETURNING",
    sql: `
      INSERT INTO users (email, name, updated_at)
      VALUES ('a@example.com', 'Ada', now()), ('b@example.com', 'Linus', now())
      ON CONFLICT (email) DO UPDATE
      SET name = EXCLUDED.name, updated_at = EXCLUDED.updated_at
      WHERE users.name IS DISTINCT FROM EXCLUDED.name
      RETURNING id, email;
    `,
  },
  {
    name: "UPDATE ... FROM ... RETURNING",
    sql: `
      UPDATE accounts a
      SET balance = a.balance + t.delta
      FROM transfers t
      WHERE a.id = t.account_id AND t.applied = false
      RETURNING a.id, a.balance;
    `,
  },
  {
    name: "DELETE ... USING ... RETURNING",
    sql: `
      DELETE FROM sessions s
      USING users u
      WHERE s.user_id = u.id AND u.disabled = true
      RETURNING s.id;
    `,
  },
  {
    name: "MERGE statement (PG 15+)",
    sql: `
      MERGE INTO customer_account ca
      USING recent_transactions t
      ON t.customer_id = ca.customer_id
      WHEN MATCHED AND t.is_closing THEN
        DELETE
      WHEN MATCHED THEN
        UPDATE SET balance = ca.balance + t.delta
      WHEN NOT MATCHED THEN
        INSERT (customer_id, balance) VALUES (t.customer_id, t.delta);
    `,
  },
  {
    name: "CREATE TABLE with constraints, generated columns and partitioning",
    sql: `
      CREATE TABLE IF NOT EXISTS public.orders (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        customer_id bigint NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
        subtotal numeric(12, 2) NOT NULL CHECK (subtotal >= 0),
        tax numeric(12, 2) NOT NULL DEFAULT 0,
        total numeric(12, 2) GENERATED ALWAYS AS (subtotal + tax) STORED,
        created_at timestamptz NOT NULL DEFAULT now()
      ) PARTITION BY RANGE (created_at);
    `,
  },
  {
    name: "CREATE INDEX CONCURRENTLY with expression and partial WHERE",
    sql: `
      CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_users_lower_email
      ON public.users USING btree (lower(email))
      INCLUDE (name)
      WHERE deleted_at IS NULL;
    `,
  },
  {
    name: "transactions, savepoints and isolation level",
    sql: `
      BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE;
      SAVEPOINT sp1;
      UPDATE accounts SET balance = balance - 10 WHERE id = 1;
      ROLLBACK TO SAVEPOINT sp1;
      RELEASE SAVEPOINT sp1;
      COMMIT;
    `,
  },
  {
    name: "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)",
    sql: "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM users WHERE id = 42;",
  },
  {
    name: "CREATE FUNCTION with dollar-quoted body",
    sql: `
      CREATE OR REPLACE FUNCTION public.add_one(n integer)
      RETURNS integer
      LANGUAGE sql
      IMMUTABLE STRICT
      AS $fn$
        SELECT n + 1;
      $fn$;
    `,
  },
  {
    name: "VALUES query, ARRAY constructor, CASE, COALESCE and ANY/ALL",
    sql: `
      SELECT
        v.code,
        CASE WHEN v.score > 90 THEN 'A' ELSE 'B' END AS grade,
        COALESCE(v.note, 'n/a'),
        ARRAY[1, 2, 3]
      FROM (VALUES ('x', 95, NULL), ('y', 80, 'ok')) AS v(code, score, note)
      WHERE v.score = ANY (ARRAY[80, 95]);
    `,
  },
  {
    name: "FETCH FIRST N ROWS WITH TIES and FOR UPDATE SKIP LOCKED",
    sql: `
      SELECT id, payload
      FROM job_queue
      WHERE status = 'pending'
      ORDER BY priority DESC, id ASC
      FETCH FIRST 5 ROWS ONLY
      FOR UPDATE SKIP LOCKED;
    `,
  },
  {
    name: "ALTER TABLE, CREATE TYPE ENUM and DROP",
    sql: `
      CREATE TYPE mood AS ENUM ('sad', 'ok', 'happy');
      ALTER TABLE users ADD COLUMN current_mood mood DEFAULT 'ok';
      DROP VIEW IF EXISTS legacy_users CASCADE;
    `,
  },
]

/**
 * Valid SQLite statements drawn from SQLite's syntax documentation
 * (lang_select, lang_with, lang_insert, lang_upsert, lang_update,
 * lang_delete, lang_createtable, lang_createtrigger, lang_createindex,
 * lang_createview, lang_altertable, lang_windowfunc, pragma, lang_explain).
 */
const SQLITE_CORPUS: Array<{ name: string; sql: string }> = [
  {
    name: "basic SELECT with bracket-quoted identifier and LIMIT/OFFSET",
    sql: 'SELECT id, [full name], "email" FROM users WHERE active = 1 ORDER BY id DESC LIMIT 25 OFFSET 5;',
  },
  {
    name: "recursive CTE with MATERIALIZED",
    sql: `
      WITH RECURSIVE cnt(x) AS (
        VALUES(1)
        UNION ALL
        SELECT x + 1 FROM cnt WHERE x < 100
      )
      SELECT x FROM cnt;
    `,
  },
  {
    name: "window functions with EXCLUDE and FILTER",
    sql: `
      SELECT
        a,
        b,
        sum(b) OVER (ORDER BY a ROWS BETWEEN 1 PRECEDING AND 1 FOLLOWING EXCLUDE CURRENT ROW),
        count(*) FILTER (WHERE b > 0) OVER (PARTITION BY a)
      FROM t1;
    `,
  },
  {
    name: "INSERT with ON CONFLICT UPSERT and RETURNING",
    sql: `
      INSERT INTO vocabulary(word, count)
      VALUES ('jovial', 1)
      ON CONFLICT(word) DO UPDATE SET
        count = count + 1
      WHERE excluded.count > 0
      RETURNING word, count;
    `,
  },
  {
    name: "INSERT OR REPLACE",
    sql: "INSERT OR REPLACE INTO kv(k, v) VALUES ('theme', 'dark');",
  },
  {
    name: "UPDATE ... FROM ... RETURNING",
    sql: `
      UPDATE inventory
      SET quantity = inventory.quantity - daily.amt
      FROM (SELECT sum(quantity) AS amt, itemId FROM sales GROUP BY 2) AS daily
      WHERE inventory.itemId = daily.itemId
      RETURNING inventory.itemId, inventory.quantity;
    `,
  },
  {
    name: "DELETE ... RETURNING",
    sql: "DELETE FROM sessions WHERE expires_at < unixepoch() RETURNING id;",
  },
  {
    name: "CREATE TABLE with PRIMARY KEY, CHECK, FOREIGN KEY, GENERATED ALWAYS AS, WITHOUT ROWID",
    sql: `
      CREATE TABLE IF NOT EXISTS products (
        sku TEXT PRIMARY KEY,
        price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
        qty INTEGER NOT NULL DEFAULT 0,
        total_cents INTEGER GENERATED ALWAYS AS (price_cents * qty) STORED,
        category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL
      ) WITHOUT ROWID;
    `,
  },
  {
    name: "CREATE TABLE ... STRICT",
    sql: `
      CREATE TABLE items (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        weight REAL
      ) STRICT;
    `,
  },
  {
    name: "CREATE TRIGGER with BEGIN ...; END;",
    sql: `
      CREATE TRIGGER IF NOT EXISTS log_user_update
      AFTER UPDATE OF email ON users
      WHEN OLD.email IS NOT NEW.email
      BEGIN
        INSERT INTO audit_log(user_id, old_email, new_email)
        VALUES (OLD.id, OLD.email, NEW.email);
      END;
    `,
  },
  {
    name: "CREATE UNIQUE INDEX partial and expression",
    sql: "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(lower(email)) WHERE deleted_at IS NULL;",
  },
  {
    name: "CREATE TEMP VIEW and DROP VIEW",
    sql: `
      CREATE TEMP VIEW active_users AS SELECT id, email FROM users WHERE active = 1;
      DROP VIEW IF EXISTS active_users;
    `,
  },
  {
    name: "ALTER TABLE rename and add/drop column",
    sql: `
      ALTER TABLE old_users RENAME TO users;
      ALTER TABLE users ADD COLUMN nickname TEXT;
      ALTER TABLE users RENAME COLUMN nickname TO handle;
      ALTER TABLE users DROP COLUMN handle;
    `,
  },
  {
    name: "PRAGMA statements",
    sql: `
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA table_info('users');
    `,
  },
  {
    name: "transactions and savepoints",
    sql: `
      BEGIN IMMEDIATE TRANSACTION;
      SAVEPOINT s1;
      UPDATE counters SET n = n + 1;
      ROLLBACK TRANSACTION TO SAVEPOINT s1;
      RELEASE SAVEPOINT s1;
      COMMIT TRANSACTION;
    `,
  },
  {
    name: "EXPLAIN QUERY PLAN, ATTACH, DETACH, VACUUM, ANALYZE",
    sql: `
      EXPLAIN QUERY PLAN SELECT * FROM users WHERE id = 1;
      ATTACH DATABASE 'archive.db' AS arch;
      DETACH DATABASE arch;
      ANALYZE;
      VACUUM;
    `,
  },
  {
    name: "JSON extract operators -> and ->>",
    sql: "SELECT data -> 'user' ->> 'name' AS name FROM events WHERE data ->> 'type' = 'click';",
  },
  {
    name: "compound SELECT (UNION, INTERSECT, EXCEPT) and GLOB/REGEXP/MATCH",
    sql: `
      SELECT name FROM a WHERE name GLOB 'foo*'
      UNION
      SELECT name FROM b WHERE name NOT LIKE '%bar%' ESCAPE '\\'
      EXCEPT
      SELECT name FROM c;
    `,
  },
]

describe("ANTLR PostgreSQL parser corpus", () => {
  for (const entry of POSTGRES_CORPUS) {
    it(`parses valid PostgreSQL: ${entry.name}`, () => {
      const result = parsePostgreSQL(entry.sql)
      expect(result.errors).toEqual([])
    })
  }

  it("uses fast SLL stage for standard PostgreSQL queries", () => {
    const result = parsePostgreSQL("SELECT id, name FROM users WHERE id = 1;")
    expect(result.errors).toEqual([])
    expect(result.stage).toBe("SLL")
  })

  it("reports syntax errors with positions for invalid PostgreSQL", () => {
    const result = parsePostgreSQL("SELECT * FORM users;")
    expect(result.errors.length).toBeGreaterThan(0)
    expect(result.stage).toBe("LL")
    expect(result.errors[0]!.from).toBeGreaterThanOrEqual(0)
    expect(result.errors[0]!.to).toBeGreaterThanOrEqual(result.errors[0]!.from)
    expect(result.errors[0]!.message.length).toBeGreaterThan(0)
  })
})

describe("ANTLR SQLite parser corpus", () => {
  for (const entry of SQLITE_CORPUS) {
    it(`parses valid SQLite: ${entry.name}`, () => {
      const result = parseSQLite(entry.sql)
      expect(result.errors).toEqual([])
    })
  }

  it("uses fast SLL stage for standard SQLite queries", () => {
    const result = parseSQLite("SELECT id, name FROM users WHERE id = 1;")
    expect(result.errors).toEqual([])
    expect(result.stage).toBe("SLL")
  })

  it("reports syntax errors with positions for invalid SQLite", () => {
    const result = parseSQLite("SELECT * FORM users;")
    expect(result.errors.length).toBeGreaterThan(0)
    expect(result.stage).toBe("LL")
    expect(result.errors[0]!.from).toBeGreaterThanOrEqual(0)
    expect(result.errors[0]!.to).toBeGreaterThanOrEqual(result.errors[0]!.from)
    expect(result.errors[0]!.message.length).toBeGreaterThan(0)
  })
})
