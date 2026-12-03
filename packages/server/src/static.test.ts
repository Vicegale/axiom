import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterAll, describe, expect, it } from "vitest";
import { serveWeb } from "./static";

const dist = mkdtempSync(join(tmpdir(), "axiom-static-"));
mkdirSync(join(dist, "assets"));
writeFileSync(join(dist, "index.html"), "<!doctype html>");
writeFileSync(join(dist, "assets", "tree-sitter-go-abc.wasm"), new Uint8Array([0, 97, 115, 109]));
afterAll(() => rmSync(dist, { recursive: true, force: true }));

describe("serveWeb", () => {
  it("serves WASM with its own MIME type so the browser can compile it while it downloads", async () => {
    const app = new Hono().all("*", (c) => serveWeb(c, dist));
    const res = await app.request("/assets/tree-sitter-go-abc.wasm");
    expect(res.headers.get("content-type")).toBe("application/wasm");
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect(new Uint8Array(await res.arrayBuffer())[1]).toBe(97);
  });
});
