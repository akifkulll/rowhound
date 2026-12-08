# Vendored ANTLR Grammars

These grammars are vendored from [antlr/grammars-v4](https://github.com/antlr/grammars-v4) at pinned commit `ed7602ed3793c0d64db51c3eec804d0803a0d87a`.

## Included Files

- `postgresql/`
  - `PostgreSQLLexer.g4`, `PostgreSQLParser.g4`, `COPYRIGHT` from `sql/postgresql/`
  - `PostgreSQLLexerBase.ts`, `PostgreSQLParserBase.ts` from `sql/postgresql/Antlr4ng/`
- `sqlite/`
  - `SQLiteLexer.g4`, `SQLiteParser.g4` from `sql/sqlite/`

## Build & Header Transform

TypeScript parsers are generated at build time (`bun run --cwd packages/sql-syntax build`) via `scripts/generate-parsers.ts` using `antlr-ng` (`1.0.10`) into `src/generated/` (gitignored).

We do **not** run upstream's `transformGrammar.py`. Instead, `scripts/generate-parsers.ts` applies the two TypeScript `@header` substitutions on temporary copies of `PostgreSQLLexer.g4` and `PostgreSQLParser.g4` before invoking `antlr-ng`, keeping the vendored `.g4` files cleanly diffable against upstream.

## Local Patches (candidates to upstream to `grammars-v4`)

1. **PostgreSQL `IS [NOT] JSON` predicate (`PostgreSQLParser.g4`)**:
   - Upstream already defines `json_predicate_type_constraint` and `json_key_uniqueness_constraint`, but omitted them from `a_expr_is_not`.
   - Added `| json_predicate_type_constraint json_key_uniqueness_constraint?` to `a_expr_is_not`, and simplified `json_predicate_type_constraint` to `JSON (VALUE_P | ARRAY | OBJECT_P | SCALAR)?`.
2. **PostgreSQL `MERGE` statement (`PostgreSQLParser.g4`)**:
   - Upstream `mergestmt` only accepted a fixed order of one `INSERT`/`UPDATE` and an optional trailing `DELETE` without `AND` conditions, `DO NOTHING`, `WITH`, `BY SOURCE`/`BY TARGET`, or `RETURNING`.
   - Replaced with `with_clause_? MERGE INTO relation_expr_opt_alias USING table_ref ON a_expr merge_when_clause+ returning_clause?` matching PostgreSQL 15–17 `sql-merge.html`.
