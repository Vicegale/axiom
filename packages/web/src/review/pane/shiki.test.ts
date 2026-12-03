import { describe, expect, it } from "vitest";
import { tokenize } from "./shiki";

describe("tokenize", () => {
  it("gives every token both themes' colours, one array per line", async () => {
    const lines = ["const a = 1;", "", "/* open", "still a comment */"];
    const out = await tokenize(lines, "typescript");
    expect(out).toHaveLength(4);
    expect(out[0]?.map((t) => t.content).join("")).toBe(lines[0]);
    const kw = out[0]?.find((t) => t.content === "const");
    expect(kw?.light).toMatch(/^#/);
    expect(kw?.dark).toMatch(/^#/);
    expect(kw?.light).not.toBe(kw?.dark);
    expect(out[1]).toEqual([]);
    // A multi-line comment keeps its colour on the second line.
    expect(out[3]?.[0]?.dark).toBe(out[2]?.[0]?.dark);
  });

  it("leaves lines over 8,000 characters plain", async () => {
    const long = `const s = "${"x".repeat(8100)}";`;
    const out = await tokenize([long, "const b = 2;"], "typescript");
    expect(out[0]).toEqual([{ content: long }]);
    expect(out[1]?.length).toBeGreaterThan(1);
  });

  it("loads each grammar the page promises", async () => {
    for (const lang of [
      "java",
      "kotlin",
      "groovy",
      "typescript",
      "tsx",
      "javascript",
      "jsx",
      "json",
      "yaml",
      "xml",
      "html",
      "css",
      "scss",
      "sql",
      "markdown",
      "mdx",
      "shellscript",
      "ini",
      "properties",
      "terraform",
      "python",
      "go",
      "rust",
      "docker",
    ] as const) {
      const out = await tokenize(["x = 1"], lang);
      expect(out[0]?.map((t) => t.content).join(""), lang).toBe("x = 1");
    }
  }, 30_000);
});
