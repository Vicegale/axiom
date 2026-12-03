import { describe, expect, it } from "vitest";
import { langOf } from "./langs";

describe("langOf", () => {
  it.each([
    ["src/Main.java", "java"],
    ["a/b.kt", "kotlin"],
    ["build.gradle", "groovy"],
    ["ci/Jenkinsfile", "groovy"],
    ["Jenkinsfile.release", "groovy"],
    ["x.tsx", "tsx"],
    ["x.mjs", "javascript"],
    ["x.jsx", "jsx"],
    ["package.json", "json"],
    ["a.yml", "yaml"],
    ["pom.xml", "xml"],
    ["a.scss", "scss"],
    ["README.md", "markdown"],
    ["docs/a.mdx", "mdx"],
    ["run.sh", "shellscript"],
    ["app.properties", "properties"],
    ["main.tf", "terraform"],
    ["x.py", "python"],
    ["x.go", "go"],
    ["Dockerfile", "docker"],
    ["svc/Dockerfile.dev", "docker"],
    ["api.dockerfile", "docker"],
  ])("%s is %s", (path, lang) => {
    expect(langOf(path)).toBe(lang);
  });
  it("has none for other types", () => {
    expect(langOf("data.bin")).toBeNull();
    expect(langOf("LICENSE")).toBeNull();
    expect(langOf(".gitignore")).toBeNull();
  });
});
