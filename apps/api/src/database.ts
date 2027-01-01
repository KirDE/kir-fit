import postgres from "@prisma/orm-postgres/runtime";
import { contractFromJson } from "@prisma/orm-postgres/static";
import type { Contract } from "./prisma/contract.d.js";
import contractJson from "./prisma/contract.json" with { type: "json" };
import "./env.js";

const url = URL.parse(process.env.DATABASE_URL ?? "");
if (!url || !["postgres:", "postgresql:"].includes(url.protocol))
  throw new Error("DATABASE_URL must be a PostgreSQL connection URL");
if ((url.searchParams.get("schema") ?? "public") !== "public")
  throw new Error("Fit requires the public schema in its dedicated database");

export const db = postgres({
  contract: contractFromJson<Contract>(contractJson),
  url: url.href,
});
export type Database = typeof db;
