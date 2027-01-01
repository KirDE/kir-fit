import { definePrismaConfig } from "prisma/config";
import { defineConfig } from "@prisma/orm-postgres/config";
import "./src/env.ts";

export default definePrismaConfig({
  orm: defineConfig({
    contract: "prisma/schema.prisma",
    output: "src/prisma",
    db: { connection: process.env.DATABASE_URL },
  }),
});
