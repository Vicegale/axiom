import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A fake `claude`: logs start/end of each run, records argv, stdin and its working folder. */
export function fakeClaude(root: string) {
  const d = join(root, "fake-claude");
  mkdirSync(d, { recursive: true });
  const path = join(d, "claude");
  writeFileSync(
    path,
    `#!/bin/sh
D="${d}"
echo "start" >> "$D/log"
pwd > "$D/cwd"
for a in "$@"; do printf '%s\\n' "$a"; done > "$D/argv"
cat > "$D/stdin"
cp "$D/stdin" "$D/stdin.$(wc -l < "$D/log")"
[ -f "$D/sleep" ] && sleep "$(cat "$D/sleep")"
echo "end" >> "$D/log"
[ -f "$D/exit" ] && { echo "boom: not logged in" >&2; exit "$(cat "$D/exit")"; }
cat "$D/reply"
`,
  );
  chmodSync(path, 0o755);
  const read = (f: string) => {
    try {
      return readFileSync(join(d, f), "utf8");
    } catch {
      return "";
    }
  };
  return {
    path,
    reply(data: unknown, over: Record<string, unknown> = {}) {
      writeFileSync(
        join(d, "reply"),
        JSON.stringify({
          type: "result",
          is_error: false,
          result: "",
          structured_output: data,
          total_cost_usd: 0.02,
          modelUsage: {
            "claude-sonnet-5-5": {
              inputTokens: 100,
              outputTokens: 50,
              cacheReadInputTokens: 7,
              cacheCreationInputTokens: 3,
            },
          },
          ...over,
        }),
      );
    },
    sleep: (s: number) => writeFileSync(join(d, "sleep"), String(s)),
    fail: (code: number | null) => {
      if (code === null) rmSync(join(d, "exit"), { force: true });
      else writeFileSync(join(d, "exit"), String(code));
    },
    log: () => read("log").split("\n").filter(Boolean),
    argv: () => read("argv").trimEnd().split("\n"),
    cwd: () => read("cwd").trim(),
    stdin: (n?: number) => read(n === undefined ? "stdin" : `stdin.${n}`),
  };
}

/**
 * A fake `t3`: `project add`, `thread start` and `thread send` log their argv and stdin and print
 * a JSON reply from files; `dirty` makes the "agent" edit the checkout it is told about.
 */
export function fakeT3(root: string) {
  const d = join(root, "fake-t3");
  mkdirSync(d, { recursive: true });
  const path = join(d, "t3");
  writeFileSync(
    path,
    `#!/bin/sh
D="${d}"
echo "$*" >> "$D/calls"
cat > "$D/stdin.last"
cp "$D/stdin.last" "$D/stdin.$(wc -l < "$D/calls")"
case "$1 $2" in
  "project add") echo "Added project p1"; exit 0;;
esac
for a in "$@"; do case "$a" in --output-schema) NEXT=1;; *) [ -n "$NEXT" ] && cp "$a" "$D/schema.json" && NEXT=;; esac; done
CK=$(grep -o '/[^ ,]*repos/[^ ,]*' "$D/stdin.last" | head -1)
if [ -f "$D/dirty" ] && [ -n "$CK" ]; then echo edited >> "$CK/src/a.ts"; echo stray > "$CK/stray.txt"; fi
[ -f "$D/exit" ] && { echo "t3 says no" >&2; exit "$(cat "$D/exit")"; }
cat "$D/reply"
`,
  );
  chmodSync(path, 0o755);
  const read = (f: string) => {
    try {
      return readFileSync(join(d, f), "utf8");
    } catch {
      return "";
    }
  };
  return {
    path,
    reply(output: unknown, threadId = "mcp:t1") {
      writeFileSync(
        join(d, "reply"),
        JSON.stringify({
          threadId,
          runId: "r",
          status: "completed",
          reply: "x",
          error: null,
          output,
        }),
      );
    },
    rawReply: (s: string) => writeFileSync(join(d, "reply"), s),
    dirty: (on: boolean) => {
      if (on) writeFileSync(join(d, "dirty"), "");
      else rmSync(join(d, "dirty"), { force: true });
    },
    exit: (code: number | null) => {
      if (code === null) rmSync(join(d, "exit"), { force: true });
      else writeFileSync(join(d, "exit"), String(code));
    },
    calls: () => read("calls").split("\n").filter(Boolean),
    stdin: (n: number) => read(`stdin.${n}`),
    schema: () => read("schema.json"),
  };
}
