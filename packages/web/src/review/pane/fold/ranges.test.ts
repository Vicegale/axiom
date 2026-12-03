// @vitest-environment node
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { Language, Parser } from "web-tree-sitter";
import { type FoldLang, type FoldRange, foldRanges } from "./ranges";

const require = createRequire(import.meta.url);
const grammarDir = join(dirname(require.resolve("@vscode/tree-sitter-wasm")), "..", "wasm");
const langs = new Map<FoldLang, Language>();

beforeAll(async () => {
  await Parser.init();
  for (const l of ["java", "typescript", "tsx", "javascript", "python", "go", "rust"] as const) {
    langs.set(l, await Language.load(readFileSync(join(grammarDir, `tree-sitter-${l}.wasm`))));
  }
});

function ranges(lang: FoldLang, src: string): FoldRange[] {
  const parser = new Parser();
  parser.setLanguage(langs.get(lang) as Language);
  const tree = parser.parse(src);
  if (!tree) throw new Error("no tree");
  const out = foldRanges(lang, tree.rootNode);
  tree.delete();
  parser.delete();
  return out;
}

/** "kind name open-end" per range, for compact expectations. */
const brief = (rs: FoldRange[]) => rs.map((r) => `${r.kind} ${r.name} ${r.open}-${r.end}`);

describe("java", () => {
  const src = `package a;

@Entity
public class Map {
  private int size;

  @Override
  public int size() {
    int n = size;
    return n;
  }

  public Map(int size) {
    this.size = size;
    init();
  }

  void tiny() { return; }

  void two() {
    a(); }

  interface Shape {
    double area();
    default String name() {
      return "shape";
    }
  }

  enum Kind {
    A,
    B;
  }

  record Pair(int a, int b) {
    Pair {
      check(a);
      check(b);
    }
  }
}
`;
  it("folds classes, interfaces, enums, records, constructors and methods with 3+ line bodies", () => {
    expect(brief(ranges("java", src))).toEqual([
      "class Map 4-41",
      "method size 8-11",
      "method Map 13-16",
      "class Shape 23-28",
      "method name 25-27",
      "class Kind 30-33",
      "class Pair 35-40",
      "method Pair 36-39",
    ]);
  });
  it("starts a method at its annotations and a class at its annotations", () => {
    const rs = ranges("java", src);
    expect(rs.find((r) => r.name === "size")?.start).toBe(7);
    expect(rs.find((r) => r.name === "Map" && r.kind === "class")?.start).toBe(3);
  });
  it("does not fold a body of fewer than three lines", () => {
    const names = ranges("java", src).map((r) => r.name);
    expect(names).not.toContain("tiny");
    expect(names).not.toContain("two");
  });
});

describe("typescript", () => {
  const src = `export class Parser {
  parse(input: string) {
    const t = this.lex(input);
    return this.build(t);
  }

  private handler = () => {
    run();
    done();
  };
}

export function helper(a: number) {
  const b = a + 1;
  return b;
}

export const useThing = (x: number) => {
  const y = x;
  return y;
};

const wrapped = useCallback(() => {
  a();
  b();
}, []);

items.forEach((i) => {
  a(i);
  b(i);
});

interface Shape {
  a: number;
  b: number;
}

enum Color {
  Red,
  Green,
}

namespace N {
  export const k = 1;
  export const j = 2;
}

const short = () => 1;
`;
  it("names methods, functions and arrow functions after what holds them", () => {
    expect(brief(ranges("typescript", src))).toEqual([
      "class Parser 1-11",
      "method parse 2-5",
      "method handler 7-10",
      "method helper 13-16",
      "method useThing 18-21",
      "method wrapped 23-26",
      "class Shape 33-36",
      "class Color 38-41",
      "class N 43-46",
    ]);
  });
  it("skips callbacks that nothing holds", () => {
    expect(ranges("typescript", src).some((r) => r.open === 28)).toBe(false);
  });
  it("starts an exported function at the export", () => {
    const rs = ranges("typescript", src);
    expect(rs.find((r) => r.name === "helper")?.start).toBe(13);
    expect(rs.find((r) => r.name === "useThing")?.start).toBe(18);
  });
});

describe("tsx", () => {
  it("folds a component and its handlers", () => {
    const src = `export const App = () => {
  const go = () => {
    a();
    b();
  };
  return (
    <div>
      <p>hi</p>
    </div>
  );
};
`;
    expect(brief(ranges("tsx", src))).toEqual(["method App 1-11", "method go 2-5"]);
  });
});

describe("javascript", () => {
  it("folds functions, classes and object-held functions", () => {
    const src = `class A {
  constructor() {
    this.a = 1;
    this.b = 2;
  }
}

function f() {
  a();
  b();
}

const o = {
  m: function () {
    a();
    b();
  },
};

module.exports.go = () => {
  a();
  b();
};
`;
    expect(brief(ranges("javascript", src))).toEqual([
      "class A 1-6",
      "method constructor 2-5",
      "method f 8-11",
      "method m 14-17",
      "method module.exports.go 20-23",
    ]);
  });
});

describe("python", () => {
  const src = `@dataclass
class Map:
    size: int

    @staticmethod
    def make(n):
        a = n
        b = a
        return b

    def two(self):
        a = 1
        return a

    def one(self): return 1
`;
  it("folds classes and functions, the open line being the one with the colon", () => {
    expect(brief(ranges("python", src))).toEqual(["class Map 2-15", "method make 6-9"]);
  });
  it("starts a decorated function at its decorator", () => {
    expect(ranges("python", src).find((r) => r.name === "make")?.start).toBe(5);
  });
  it("counts a three-line body", () => {
    const rs = ranges("python", "def f():\n    a()\n    b()\n    c()\n");
    expect(brief(rs)).toEqual(["method f 1-4"]);
  });
});

describe("go", () => {
  const src = `package main

type Server struct {
	addr string
	port int
}

type Handler interface {
	Serve()
	Stop()
}

type ID int

func (s *Server) Start() error {
	a()
	return nil
}

func tiny() {
	a() }

func New() *Server {
	s := &Server{}
	s.addr = "x"
	return s
}
`;
  it("folds structs, interfaces, methods and functions", () => {
    expect(brief(ranges("go", src))).toEqual([
      "class Server 3-6",
      "class Handler 8-11",
      "method Start 15-18",
      "method New 23-27",
    ]);
  });
});

describe("rust", () => {
  const src = `#[derive(Debug)]
pub struct Map {
    size: usize,
    cap: usize,
}

impl Map {
    #[inline]
    pub fn new() -> Self {
        let a = 1;
        Map { size: a, cap: a }
    }
}

impl Drop for Map {
    fn drop(&mut self) {
        a();
        b();
    }
}

enum Kind {
    A,
    B,
}

trait T {
    fn x(&self);
    fn y(&self) {
        a();
    }
}

mod inner {
    pub fn f() {
        a();
        b();
    }
}

mod empty;
`;
  it("folds struct, impl, enum, trait, mod and functions", () => {
    expect(brief(ranges("rust", src))).toEqual([
      "class Map 2-5",
      "class impl Map 7-13",
      "method new 9-12",
      "class impl Drop for Map 15-20",
      "method drop 16-19",
      "class Kind 22-25",
      "class T 27-32",
      "method y 29-31",
      "class inner 34-39",
      "method f 35-38",
    ]);
  });
  it("starts a function at its attributes", () => {
    expect(ranges("rust", src).find((r) => r.name === "new")?.start).toBe(8);
    expect(ranges("rust", src).find((r) => r.name === "Map")?.start).toBe(1);
  });
});
