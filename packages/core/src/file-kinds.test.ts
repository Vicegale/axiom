import { describe, expect, it } from "vitest";
import {
  classifyFile,
  FILE_FAMILIES,
  type FileKind,
  familyLabel,
  familyOrder,
} from "./file-kinds.js";

const table: Array<[string, FileKind, string?]> = [
  // Lock
  ["package-lock.json", "lock"],
  ["web/package-lock.json", "lock"],
  ["yarn.lock", "lock"],
  ["pnpm-lock.yaml", "lock"],
  ["Cargo.lock", "lock"],
  ["poetry.lock", "lock"],
  ["Gemfile.lock", "lock"],
  ["composer.lock", "lock"],
  ["deps/anything.lock", "lock"],
  ["tests/yarn.lock", "lock", "lock beats test folders"],
  // Tests: folders
  ["test/Foo.java", "test"],
  ["src/test/java/Foo.java", "test"],
  ["tests/a.py", "test"],
  ["src/__tests__/a.ts", "test"],
  ["src/__mocks__/a.ts", "test"],
  ["e2e/login.ts", "test"],
  ["testdata/x.json", "test"],
  ["fixtures/x.json", "test"],
  ["itest/Foo.java", "test"],
  ["itests/Foo.java", "test"],
  ["integrationtest/Foo.java", "test"],
  ["integration-test/Foo.java", "test"],
  ["integration-tests/Foo.java", "test"],
  ["load-test/run.js", "test"],
  ["loadtest/run.js", "test"],
  ["Tests/Foo.cs", "test", "folder names match case-insensitively"],
  // Tests: file names
  ["src/a.test.ts", "test"],
  ["src/a.spec.ts", "test"],
  ["src/a.e2e.ts", "test"],
  ["src/a.test.tsx", "test"],
  ["test_foo.py", "test"],
  ["test-foo.js", "test"],
  ["pkg/conftest.py", "test"],
  ["src/TestFoo.java", "test"],
  ["src/foo_test.go", "test"],
  ["src/foo_spec.rb", "test"],
  ["src/FooTest.java", "test"],
  ["src/FooTests.cs", "test"],
  ["src/FooSpec.scala", "test"],
  ["src/FooIT.java", "test"],
  // Tests: the exceptions and look-alikes
  ["spec/foo.rb", "application", "spec/ is not a test folder"],
  ["specs/foo.rb", "application", "specs/ is not a test folder"],
  ["src/spec/Foo.java", "application", "spec/ under src is application code"],
  ["src/Testimony.java", "application", "Test not followed by a capital"],
  ["src/latest.ts", "application"],
  ["src/EDIT.java", "application", "IT needs a lowercase letter before it"],
  ["src/contest.ts", "application"],
  // Documentation
  ["README.md", "documentation"],
  ["src/notes.mdx", "documentation"],
  ["guide.rst", "documentation"],
  ["guide.adoc", "documentation"],
  ["CHANGELOG.md", "documentation", "an .md file is docs even beside a changelog"],
  ["docs/diagram.png", "documentation"],
  ["docs/api.json", "documentation"],
  ["documentation/x.txt", "documentation"],
  ["docs/example.ts", "application", "code under docs/ stays code"],
  [
    "docs/build.py",
    "application",
    "code under docs/ is not documentation (and not under a source folder)",
  ],
  ["src/docs/page.tsx", "application"],
  // Database
  ["migrations/0001_init.sql", "database"],
  ["db/migration/V1__init.sql", "database"],
  ["src/main/resources/db/migration/x.sql", "database"],
  ["src/schema/user.ts", "database"],
  ["schemas/user.json", "database"],
  ["database/seed.sql", "database"],
  ["db/seed.rb", "database"],
  ["changelog/2026.xml", "database"],
  ["changelogs/a.yaml", "database", "database beats configuration"],
  ["liquibase/master.xml", "database"],
  ["flyway/V2__x.sql", "database"],
  ["sql/V12__add_users.sql", "database", "migration role by file name"],
  ["sql/V1.2__add_users.sql", "database"],
  ["sql/R__views.sql", "database"],
  ["src/add-users.migration.ts", "database"],
  ["src/create_users_migration.ts", "database"],
  ["src/foo.sql", "application"],
  // Infrastructure
  ["cdk/stack.ts", "infrastructure"],
  ["terraform/main.tf", "infrastructure"],
  ["infra/a.yaml", "infrastructure", "infrastructure beats configuration"],
  ["infrastructure/a.json", "infrastructure"],
  ["helm/values.yaml", "infrastructure"],
  ["k8s/deploy.yml", "infrastructure"],
  ["kubernetes/x.yaml", "infrastructure"],
  ["cloudformation/t.json", "infrastructure"],
  ["main.tf", "infrastructure"],
  ["prod.tfvars", "infrastructure"],
  ["src/infra/net.ts", "infrastructure"],
  // Configuration
  [".env", "configuration"],
  [".env.local", "configuration"],
  ["app/.env.example", "configuration"],
  ["Cargo.toml", "configuration"],
  ["pyproject.toml", "configuration"],
  ["ci.yaml", "configuration"],
  ["ci.yml", "configuration"],
  [".github/workflows/ci.yml", "configuration"],
  ["setup.ini", "configuration"],
  ["config/app.json", "configuration"],
  ["configs/x.txt", "configuration"],
  ["configuration/x.json", "configuration"],
  ["src/config/settings.json", "configuration"],
  ["vite.config.ts", "configuration", "config role by file name"],
  ["jest.config.js", "configuration"],
  ["nginx.conf", "configuration"],
  ["application.properties", "configuration"],
  [".eslintrc", "configuration"],
  [".eslintrc.json", "configuration"],
  // Configuration: code inside config folders stays code
  ["config/index.ts", "application"],
  ["src/config/loader.ts", "application"],
  ["config/db.py", "application", "code in a config folder is not configuration"],
  ["server/config/app.ts", "server"],
  ["frontend/config/theme.scss", "frontend"],
  // Server / Backend / Frontend by top folder
  ["server/index.ts", "server"],
  ["api/routes.ts", "server"],
  ["backend/app.go", "backend"],
  ["back-end/app.go", "backend"],
  ["frontend/app.tsx", "frontend"],
  ["front-end/app.tsx", "frontend"],
  ["client/app.tsx", "frontend"],
  ["web/index.html", "frontend"],
  ["server/readme.txt", "server", "any extension under the top folder"],
  ["Server/Index.ts", "server", "top folder is case-insensitive"],
  ["packages/server/index.ts", "application", "only the top folder counts"],
  ["src/server/index.ts", "application"],
  // Application
  ["src/main.ts", "application"],
  ["src/data.bin", "application", "any file under a src top folder"],
  ["app/models/user.rb", "application"],
  ["lib/util.js", "application"],
  ["packages/core/x.ts", "application"],
  ["pkg/x/y.go", "application"],
  ["main.go", "application", "a source file at the root"],
  ["style.css", "application"],
  ["x/y/z.scss", "application"],
  ["tools/build.py", "application", "any source extension"],
  ["lib/data.bin", "application"],
  // Other
  ["build.gradle", "other"],
  [".gitignore", "other"],
  ["Makefile", "other"],
  ["package.json", "other"],
  ["tools/data.bin", "other"],
  ["spec/fixtures/a.txt", "test", "a fixtures/ folder inside spec/ is still tests"],
  ["spec/notes.txt", "other", "spec/ alone is not a test folder"],
  ["LICENSE", "other"],
];

describe("classifyFile", () => {
  it.each(table)("%s is %s", (path, kind) => {
    expect(classifyFile(path)).toBe(kind);
  });

  it("ignores a leading ./", () => {
    expect(classifyFile("./src/a.test.ts")).toBe("test");
  });

  it("goes by path only: the first matching kind wins", () => {
    expect(classifyFile("docs/migrations/001.md")).toBe("documentation");
    expect(classifyFile("tests/migrations/001.sql")).toBe("test");
    expect(classifyFile("migrations/helm/a.yaml")).toBe("database");
    expect(classifyFile("terraform/config/a.yaml")).toBe("infrastructure");
  });
});

describe("families", () => {
  it("lists the eleven groups in reading order", () => {
    expect(FILE_FAMILIES.map((f) => f.label)).toEqual([
      "Database changes",
      "Backend code",
      "Server code",
      "Application code",
      "Frontend code",
      "Infrastructure",
      "Tests",
      "Documentation",
      "Configuration",
      "Other changes",
      "Lock files",
    ]);
  });

  it("covers every kind once", () => {
    expect(new Set(FILE_FAMILIES.map((f) => f.kind)).size).toBe(11);
    expect(familyOrder("lock")).toBe(10);
    expect(familyOrder("database")).toBe(0);
    expect(familyLabel("test")).toBe("Tests");
  });
});
