import { AppError } from "@corekg/framework";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_READONLY_LIMITS,
  truncateRows,
  validateDatabaseConfigShape,
  validateDatabaseQuery,
} from "../src/source-connectors/index.js";

describe("validateDatabaseQuery", () => {
  it("accepts whitelisted readonly shapes", () => {
    expect(() =>
      validateDatabaseQuery("select * from orders where id = $1", ["orders"]),
    ).not.toThrow();
    expect(() =>
      validateDatabaseQuery("with x as (select * from orders) select * from x", ["orders"]),
    ).not.toThrow();
    expect(() => validateDatabaseQuery('select * from public."orders"', ["orders"])).not.toThrow();
    expect(() => validateDatabaseQuery("select * from `orders`", ["orders"])).not.toThrow();
    expect(() =>
      validateDatabaseQuery("select o.id from orders o where o.id = 1", ["orders"]),
    ).not.toThrow();
    expect(() => validateDatabaseQuery("SELECT * FROM ORDERS", ["orders"])).not.toThrow();
    expect(() =>
      validateDatabaseQuery(
        "with a as (select * from orders), b as (select * from a) select * from b",
        ["orders"],
      ),
    ).not.toThrow();
    expect(() =>
      validateDatabaseQuery("select t.id from (select id from orders) t", ["orders"]),
    ).not.toThrow();
    expect(() => validateDatabaseQuery("select set_col from orders", ["orders"])).not.toThrow();
  });

  it("rejects set_config side effects that persist across pooled sessions", () => {
    expect(() =>
      validateDatabaseQuery("select set_config('search_path', 'x', false)", ["orders"]),
    ).toThrow(/read_only/);
  });

  it("rejects writes and comments with read_only", () => {
    expect(() => validateDatabaseQuery("delete from orders", ["orders"])).toThrow(/read_only/);
    expect(() =>
      validateDatabaseQuery("select * from orders; drop table orders", ["orders"]),
    ).toThrow(/read_only/);
    expect(() => validateDatabaseQuery("select * from orders -- note", ["orders"])).toThrow(
      /read_only/,
    );
    expect(() => validateDatabaseQuery("select /* hidden */ id from orders", ["orders"])).toThrow(
      /read_only/,
    );
    expect(() => validateDatabaseQuery("select id from orders */", ["orders"])).toThrow(
      /read_only/,
    );
    expect(() =>
      validateDatabaseQuery("select id from orders union select 1; update t set a=1", ["orders"]),
    ).toThrow(/read_only/);
    expect(() => validateDatabaseQuery("insert into orders values (1)", ["orders"])).toThrow(
      /read_only/,
    );
    expect(() =>
      validateDatabaseQuery("select * from orders into outfile '/tmp/x'", ["orders"]),
    ).toThrow(/read_only/);
    expect(() =>
      validateDatabaseQuery("select * into new_table from orders", ["orders"]),
    ).toThrow(/read_only/);
    expect(() =>
      validateDatabaseQuery("select * from orders into dumpfile '/tmp/y'", ["orders"]),
    ).toThrow(/read_only/);
    expect(() =>
      validateDatabaseQuery("select * from orders where note = 'into outfile'", ["orders"]),
    ).not.toThrow();
  });

  it("rejects tables outside the whitelist", () => {
    expect(() => validateDatabaseQuery("select * from secret_table", ["orders"])).toThrow(
      /table_not_allowed/,
    );
    expect(() =>
      validateDatabaseQuery("select * from orders join users on users.id = orders.uid", [
        "orders",
      ]),
    ).toThrow(/table_not_allowed/);
    expect(() =>
      validateDatabaseQuery("with x as (select * from secret) select * from x", ["orders"]),
    ).toThrow(/table_not_allowed/);
  });

  it("validates every table in comma-separated FROM lists", () => {
    expect(() =>
      validateDatabaseQuery("select * from orders, secret_table", ["orders"]),
    ).toThrow(/table_not_allowed/);
    expect(() =>
      validateDatabaseQuery("select * from orders o, orders o2", ["orders"]),
    ).not.toThrow();
    expect(() =>
      validateDatabaseQuery(
        "select * from orders, users u join accounts a on a.id = u.id",
        ["orders", "users", "accounts"],
      ),
    ).not.toThrow();
  });

  it("treats string literals as opaque so they cannot poison parsing", () => {
    expect(() =>
      validateDatabaseQuery("select * from secret_table where 'with secret_table as (' is not null", [
        "orders",
      ]),
    ).toThrow(/table_not_allowed/);
    expect(() =>
      validateDatabaseQuery("select * from orders where name = 'with secret_table as ('", [
        "orders",
      ]),
    ).not.toThrow();
    expect(() =>
      validateDatabaseQuery("select * from orders where note = 'delete from x'", ["orders"]),
    ).not.toThrow();
    expect(() => validateDatabaseQuery("select * from orders where a = 'it''s'", ["orders"])).not.toThrow();
  });

  it("handles parenthesized table refs and subqueries", () => {
    expect(() => validateDatabaseQuery("select * from (secret_table)", ["orders"])).toThrow(
      /table_not_allowed/,
    );
    expect(() => validateDatabaseQuery("select * from(secret_table)", ["orders"])).toThrow(
      /table_not_allowed/,
    );
    expect(() =>
      validateDatabaseQuery("select * from (select * from orders) x", ["orders"]),
    ).not.toThrow();
    expect(() =>
      validateDatabaseQuery("select * from (select * from secret_table) x", ["orders"]),
    ).toThrow(/table_not_allowed/);
  });

  it("rejects MySQL join/hint constructs that would hide extra tables", () => {
    expect(() =>
      validateDatabaseQuery("select * from orders straight_join secret_table", ["orders"]),
    ).toThrow(/table_not_allowed/);
    expect(() =>
      validateDatabaseQuery("select * from orders use index (i), secret_table", ["orders"]),
    ).toThrow(/table_not_allowed/);
    expect(() =>
      validateDatabaseQuery("select * from orders partition (p1), secret_table", ["orders"]),
    ).toThrow(/table_not_allowed/);
    expect(() =>
      validateDatabaseQuery("select * from orders ignore index for order (i), secret_table", [
        "orders",
      ]),
    ).toThrow(/table_not_allowed/);
  });

  it("accepts legitimate aliases, hints, joins and mixed comma lists", () => {
    expect(() =>
      validateDatabaseQuery("select * from orders o use index (i), users u", ["orders", "users"]),
    ).not.toThrow();
    expect(() =>
      validateDatabaseQuery(
        "select * from orders partition (p1) o join users u on u.id = o.id",
        ["orders", "users"],
      ),
    ).not.toThrow();
    expect(() =>
      validateDatabaseQuery(
        "select * from orders straight_join users on users.id = orders.id",
        ["orders", "users"],
      ),
    ).not.toThrow();
    expect(() =>
      validateDatabaseQuery("select * from orders as o, orders b where o.id = b.id", ["orders"]),
    ).not.toThrow();
    expect(() =>
      validateDatabaseQuery("select * from orders o where o.a = 1 order by 1 limit 10", [
        "orders",
      ]),
    ).not.toThrow();
  });

  it("parses quoted identifiers with apostrophes and 3-part names", () => {
    expect(() =>
      validateDatabaseQuery("select * from orders where \"it's\" = 1", ["orders"]),
    ).not.toThrow();
    expect(() => validateDatabaseQuery("select * from db.public.orders", ["orders"])).not.toThrow();
    expect(() =>
      validateDatabaseQuery("select * from db.orders.secret_table", ["orders"]),
    ).toThrow(/table_not_allowed/);
  });

  it("rejects quote constructs that break lexical pairing (fail closed)", () => {
    const vectors = [
      "select $$x'$$ from secret_table where a = $$y'$$",
      "select E'a\\'' from secret_table where x = E'b\\''",
      "select 'a\\'b' from secret_table where x = 'c\\'d'",
      "select $é$x'$é$ from secret_table where a = $é$y'$é$",
      "select $中$x'$中$ from secret_table where a = $中$y'$中$",
    ];
    for (const sql of vectors) {
      expect(() => validateDatabaseQuery(sql, ["orders"])).toThrow(AppError);
      expect(() => validateDatabaseQuery(sql, ["orders"])).toThrow(/invalid_query/);
    }
    expect(() => validateDatabaseQuery("select * from orders where note = 'a$b$c'", ["orders"])).toThrow(
      /invalid_query/,
    );
  });

  it("keeps positional placeholders and doubled quotes working", () => {
    expect(() => validateDatabaseQuery("select * from orders where id = $1", ["orders"])).not.toThrow();
    expect(() =>
      validateDatabaseQuery("select * from orders where note = 'a''b' and x = $2", ["orders"]),
    ).not.toThrow();
    expect(() => validateDatabaseQuery("select * from orders where id = $12", ["orders"])).not.toThrow();
  });

  it("treats dots inside quoted identifiers as part of the name", () => {
    expect(() => validateDatabaseQuery('select * from "secret.orders"', ["orders"])).toThrow(
      /table_not_allowed/,
    );
    expect(() =>
      validateDatabaseQuery('select * from "secret.orders"', ["secret.orders"]),
    ).not.toThrow();
    expect(() => validateDatabaseQuery('select * from "public"."orders"', ["orders"])).not.toThrow();
    expect(() => validateDatabaseQuery("select * from `public`.`orders`", ["orders"])).not.toThrow();
    expect(() => validateDatabaseQuery("select E'plain' from secret_table", ["orders"])).toThrow(
      /table_not_allowed/,
    );
  });

  it("fails cheaply on absurd nesting instead of overflowing", () => {
    const deep = `select * from ${"(".repeat(5000)}orders${")".repeat(5000)}`;
    const run = () => validateDatabaseQuery(deep, ["orders"]);
    expect(run).toThrow(/invalid_query/);
    expect(run).toThrow(AppError);
    const unclosed = `select * from ${"(".repeat(5000)}orders`;
    expect(() => validateDatabaseQuery(unclosed, ["orders"])).toThrow(/invalid_query/);
  });

  it("rejects malformed queries", () => {
    expect(() => validateDatabaseQuery("", ["orders"])).toThrow(/invalid_query/);
    expect(() => validateDatabaseQuery("   ", ["orders"])).toThrow(/invalid_query/);
    expect(() => validateDatabaseQuery("select * from orders where a = 'oops", ["orders"])).toThrow(
      /invalid_query/,
    );
    expect(() =>
      validateDatabaseQuery(`select * from orders where a = '${"x".repeat(128 * 1024)}'`, [
        "orders",
      ]),
    ).toThrow(/invalid_query/);
  });
});

describe("validateDatabaseConfigShape", () => {
  const base = {
    dsn_ref: "SOURCE_X",
    schema: "public",
    tables: [{ name: "orders", primary_key: "id", columns: ["id"] }],
  };

  it("applies defaults without touching env", () => {
    expect(validateDatabaseConfigShape(base)).toMatchObject({
      dsnRef: "SOURCE_X",
      schema: "public",
      batchSize: 200,
    });
    expect(validateDatabaseConfigShape({ ...base, batch_size: 1 })).toMatchObject({
      batchSize: 1,
    });
  });

  it("rejects invalid shapes", () => {
    expect(() =>
      validateDatabaseConfigShape({ ...base, dsn_ref: "DATABASE_URL" }),
    ).toThrow(/dsn_ref_must_start_with_SOURCE_/);
    expect(() =>
      validateDatabaseConfigShape({ ...base, schema: "pub lic" }),
    ).toThrow(/schema_must_be_an_identifier/);
    expect(() => validateDatabaseConfigShape({ ...base, tables: [] })).toThrow(/tables_required/);
    expect(() =>
      validateDatabaseConfigShape({
        ...base,
        tables: [{ name: "orders", primary_key: "id", columns: ["name"] }],
      }),
    ).toThrow(/primary_key_must_be_listed/);
    for (const where of ["1=1; drop table t", "1=1 -- x", "1=1 /* x */"]) {
      expect(() => validateDatabaseConfigShape({ ...base, tables: [{ ...base.tables[0], where }] })).toThrow(
        /where_must_be_a_single_condition/,
      );
    }
    expect(() => validateDatabaseConfigShape({ ...base, batch_size: 0 })).toThrow(
      /batch_size_must_be_1_to_1000/,
    );
    expect(() => validateDatabaseConfigShape({ ...base, batch_size: 1001 })).toThrow(
      /batch_size_must_be_1_to_1000/,
    );
  });
});

describe("truncateRows", () => {
  it("keeps small results intact", () => {
    expect(truncateRows(["id"], [[1], [2]])).toEqual({
      columns: ["id"],
      rows: [["1"], ["2"]],
      truncated: false,
    });
    expect(truncateRows(["id"], [])).toEqual({ columns: ["id"], rows: [], truncated: false });
  });

  it("stops at the row limit and flags truncation", () => {
    const rows = Array.from({ length: DEFAULT_READONLY_LIMITS.maxRows + 5 }, (_, i) => [i]);
    const result = truncateRows(["id"], rows);
    expect(result.rows).toHaveLength(DEFAULT_READONLY_LIMITS.maxRows);
    expect(result.rows[0]).toEqual(["0"]);
    expect(result.truncated).toBe(true);
  });

  it("stops before exceeding the byte budget and keeps only whole rows", () => {
    const rows = [["x".repeat(60)], ["x".repeat(60)], ["x".repeat(60)]];
    const result = truncateRows(["blob"], rows, { maxRows: 100, maxBytes: 150 });
    expect(result.rows).toHaveLength(2);
    expect(result.truncated).toBe(true);
  });

  it("returns nothing when a single row exceeds the byte budget", () => {
    const result = truncateRows(["blob"], [["x".repeat(200)]], { maxRows: 100, maxBytes: 10 });
    expect(result.rows).toEqual([]);
    expect(result.truncated).toBe(true);
  });

  it("converts cells with cellText rules", () => {
    const date = new Date("2026-12-16T00:00:00.000Z");
    expect(truncateRows(["a", "b"], [[null, date]])).toEqual({
      columns: ["a", "b"],
      rows: [["", "2026-12-16T00:00:00.000Z"]],
      truncated: false,
    });
  });
});
