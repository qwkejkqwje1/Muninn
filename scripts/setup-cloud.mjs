import {
  existsSync,
  writeFileSync,
  mkdirSync
} from "node:fs"

import {
  createInterface
} from "node:readline/promises"

import {
  stdin,
  stdout
} from "node:process"

const rl = createInterface({
  input: stdin,
  output: stdout
})

try {
  console.log("")
  console.log("Muninn Cloud Setup")
  console.log("==================")
  console.log("")

  const databaseId = (
    await rl.question(
      "Введите database_id базы muninn-db: "
    )
  ).trim()

  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
      .test(databaseId)
  ) {
    throw new Error(
      "Некорректный идентификатор D1."
    )
  }

  const file = "wrangler.jsonc"

  if (existsSync(file)) {
    const answer = await rl.question(
      "wrangler.jsonc уже существует. " +
      "Перезаписать? [yes/no]: "
    )

    if (answer.trim().toLowerCase() !== "yes") {
      throw new Error("Настройка отменена.")
    }
  }

  mkdirSync("worker", {
    recursive: true
  })

  mkdirSync("migrations", {
    recursive: true
  })

  const config = {
    "$schema":
      "node_modules/wrangler/config-schema.json",

    name: "muninn-cloud",

    main: "worker/index.ts",

    compatibility_date: "2025-06-01",

    workers_dev: true,

    assets: {
      directory: "./dist",

      binding: "ASSETS",

      not_found_handling:
        "single-page-application",

      run_worker_first: [
        "/api/*"
      ]
    },

    d1_databases: [
      {
        binding: "DB",

        database_name: "muninn-db",

        database_id: databaseId,

        migrations_dir: "migrations"
      }
    ],

    r2_buckets: [
      {
        binding: "VAULT",

        bucket_name: "muninn-vault"
      }
    ],

    observability: {
      enabled: false
    }
  }

  writeFileSync(
    file,
    JSON.stringify(config, null, 2) + "\n",
    "utf8"
  )

  console.log("")
  console.log("Конфигурация создана.")
  console.log("")
  console.log("Следующие команды:")
  console.log("")
  console.log(
    "npx wrangler d1 migrations apply muninn-db --remote"
  )
  console.log(
    "npx wrangler secret put MUNINN_ACCESS_TOKEN"
  )
  console.log("npm test")
  console.log("npm run build")
  console.log("npx wrangler deploy")
} finally {
  rl.close()
}
