import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import "./env.js";

const url = URL.parse(process.env.DATABASE_URL ?? "");
if (!url || !["postgres:", "postgresql:"].includes(url.protocol))
  throw new Error("DATABASE_URL must be a PostgreSQL connection URL");

const schema = url.searchParams.get("schema") ?? "public";
// Prisma qualifies model queries, but the workout row locks use raw SQL.
// Quote the identifier for search_path and escape pg's startup option separators.
const identifier = schema.replaceAll('"', '""').replace(/[\\\s]/g, "\\$&");
const options = url.searchParams.get("options") ?? "";
url.searchParams.set("options", `${options} -c search_path="${identifier}"`.trim());
const adapter = new PrismaPg({ connectionString: url.href }, { schema });
export const prisma = new PrismaClient({ adapter });
