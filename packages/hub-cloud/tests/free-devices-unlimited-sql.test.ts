import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";

// The real migrations in PostgreSQL (WASM); only Supabase's auth schema and roles are stubbed.
const db = new PGlite();
const free = randomUUID(), paid = randomUUID();
const facts = { platform: "darwin", arch: "arm64", version: "0.33.0", git: true, agents: [], repos: [] };
const migration = (name: string) => fs.readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url), "utf8");
async function actor(id: string) {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
  await db.exec("set role authenticated");
}
const register = async (device: string, rejoin = false) =>
  (await db.query<{ r: { state: string } }>("select public.tomrade_register_device($1, $2, $3::jsonb, $4) as r", [device, device, JSON.stringify(facts), rejoin])).rows[0].r;
const plan = async () => (await db.query<{ r: { plan: string; limit: number | null; used: number } }>("select public.tomrade_device_plan() as r")).rows[0].r;

beforeAll(async () => {
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;
  `);
  await db.query("insert into auth.users values ($1), ($2)", [free, paid]);
  for (const name of ["202611110001_devices.sql", "202611110002_device_limit.sql", "202612020001_free_devices_unlimited.sql"]) await db.exec(migration(name));
  await db.query("insert into public.tomrade_entitlements(user_id, plan, device_limit) values ($1, 'placeholder_plus', 1)", [paid]);
}, 30_000);
afterAll(async () => { await db.close(); });

it("lets a free account register any number of machines", async () => {
  await actor(free);
  expect(await plan()).toEqual({ plan: "free", limit: null, used: 0 });
  for (let i = 1; i <= 5; i++) expect(await register(`free-000${i}`)).toMatchObject({ state: "registered" });
  expect(await plan()).toEqual({ plan: "free", limit: null, used: 5 });
});

it("never gives a subscription fewer machines than the free plan", async () => {
  await actor(paid);
  expect(await plan()).toEqual({ plan: "placeholder_plus", limit: null, used: 0 });
  for (let i = 1; i <= 3; i++) expect(await register(`paid-000${i}`)).toMatchObject({ state: "registered" });
});

it("keeps the allowance out of the API roles' reach", async () => {
  await actor(free);
  await expect(db.query("select public.tomrade_device_allowance($1)", [free])).rejects.toThrow(/permission denied/);
  await expect(db.query("select public.tomrade_free_device_limit()")).rejects.toThrow(/permission denied/);
});
