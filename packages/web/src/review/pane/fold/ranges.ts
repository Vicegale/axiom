/**
 * Fold ranges from a Tree-sitter syntax tree (spec 10, Folding; Baton 8.4). Pure: a language and a
 * tree in, a list of ranges out. It only reads the tree, so it runs the same in the browser and in
 * tests, and `import type` keeps `web-tree-sitter` out of every chunk that is not the lazy one.
 */
import type { Node } from "web-tree-sitter";

/** The grammars that fold (Kotlin has none in the WASM build). */
export type FoldLang = "java" | "typescript" | "tsx" | "javascript" | "python" | "go" | "rust";

/** Classes (and types) stay open under "Fold methods"; methods and functions fold. */
export type FoldKind = "class" | "method";

/** One foldable construct. All lines are 1-based and inclusive. */
export interface FoldRange {
  kind: FoldKind;
  name: string;
  /** First line of the whole construct, annotations, decorators and `export` included. */
  start: number;
  /** The line where the body opens: it stays visible and carries the arrow. */
  open: number;
  /** Last line of the construct. A fold hides `open + 1 .. end`. */
  end: number;
}

/** The body must be at least this many lines (Baton 8.4). */
export const MIN_BODY_LINES = 3;

interface Hit {
  kind: FoldKind;
  name: string | null;
  /** Node whose rows are the body. */
  body: Node | null;
  /** Row where the body opens, when it is not the body's own first row (Python's colon). */
  openRow?: number;
}

const field = (n: Node, name: string): Node | null => n.childForFieldName(name);
const textOf = (n: Node | null): string | null => (n ? n.text : null);

const JAVA_CLASS = new Set([
  "class_declaration",
  "interface_declaration",
  "enum_declaration",
  "record_declaration",
  "annotation_type_declaration",
]);
const JAVA_METHOD = new Set([
  "method_declaration",
  "constructor_declaration",
  "compact_constructor_declaration",
]);

const TS_CLASS = new Set([
  "class_declaration",
  "abstract_class_declaration",
  "class",
  "interface_declaration",
  "enum_declaration",
  "internal_module",
  "module",
]);
const TS_FUNCTION = new Set([
  "method_definition",
  "function_declaration",
  "generator_function_declaration",
  "function_expression",
  "function",
  "generator_function",
  "arrow_function",
]);
/** Nodes between a function and the name that holds it. */
const PASS_THROUGH = new Set([
  "parenthesized_expression",
  "as_expression",
  "satisfies_expression",
  "non_null_expression",
]);

/** The name of what holds an anonymous function: `const run = () => {}`, `a.b = function () {}`, `key: () => {}`. */
function holderName(node: Node): string | null {
  let p = node.parent;
  while (p && PASS_THROUGH.has(p.type)) p = p.parent;
  if (!p) return null;
  switch (p.type) {
    case "variable_declarator":
      return p.childForFieldName("name")?.type === "identifier" ? textOf(field(p, "name")) : null;
    case "assignment_expression":
      return textOf(field(p, "left"));
    case "pair":
      return textOf(field(p, "key"));
    case "public_field_definition":
    case "field_definition":
      return textOf(field(p, "name") ?? field(p, "property"));
    case "arguments": {
      // const handler = useCallback(() => {...}, []): named after the variable.
      const call = p.parent;
      const decl = call?.parent;
      if (call?.type === "call_expression" && decl?.type === "variable_declarator") {
        return decl.childForFieldName("name")?.type === "identifier"
          ? textOf(field(decl, "name"))
          : null;
      }
      return null;
    }
    default:
      return null;
  }
}

function classify(lang: FoldLang, n: Node): Hit | null {
  switch (lang) {
    case "java":
      if (JAVA_CLASS.has(n.type)) {
        return { kind: "class", name: textOf(field(n, "name")), body: field(n, "body") };
      }
      if (JAVA_METHOD.has(n.type)) {
        return { kind: "method", name: textOf(field(n, "name")), body: field(n, "body") };
      }
      return null;
    case "typescript":
    case "tsx":
    case "javascript": {
      if (TS_CLASS.has(n.type)) {
        return {
          kind: "class",
          name: textOf(field(n, "name")) ?? (n.type === "class" ? holderName(n) : null),
          body: field(n, "body"),
        };
      }
      if (TS_FUNCTION.has(n.type)) {
        const own = textOf(field(n, "name"));
        const named = own ?? (n.type === "method_definition" ? null : holderName(n));
        return { kind: "method", name: named, body: field(n, "body") };
      }
      return null;
    }
    case "python":
      if (n.type === "class_definition" || n.type === "function_definition") {
        const body = field(n, "body");
        const colon = n.children.filter(
          (c) => c.type === ":" && body && c.endIndex <= body.startIndex,
        );
        const last = colon[colon.length - 1];
        return {
          kind: n.type === "class_definition" ? "class" : "method",
          name: textOf(field(n, "name")),
          body,
          openRow: last?.startPosition.row,
        };
      }
      return null;
    case "go":
      if (n.type === "function_declaration" || n.type === "method_declaration") {
        return { kind: "method", name: textOf(field(n, "name")), body: field(n, "body") };
      }
      if (n.type === "type_spec") {
        const t = field(n, "type");
        if (t?.type === "struct_type") {
          return {
            kind: "class",
            name: textOf(field(n, "name")),
            body: t.namedChildren.find((c) => c.type === "field_declaration_list") ?? t,
          };
        }
        if (t?.type === "interface_type") {
          return { kind: "class", name: textOf(field(n, "name")), body: t };
        }
      }
      return null;
    case "rust":
      switch (n.type) {
        case "function_item":
          return { kind: "method", name: textOf(field(n, "name")), body: field(n, "body") };
        case "struct_item":
        case "enum_item":
        case "trait_item":
        case "mod_item":
          return { kind: "class", name: textOf(field(n, "name")), body: field(n, "body") };
        case "impl_item": {
          const type = textOf(field(n, "type"));
          const trait = textOf(field(n, "trait"));
          return {
            kind: "class",
            name: type ? (trait ? `impl ${trait} for ${type}` : `impl ${type}`) : null,
            body: field(n, "body"),
          };
        }
        default:
          return null;
      }
  }
}

/** Wrappers that belong to a construct's signature line: `export`, decorators, `const x =`. */
const WRAPPERS = new Set([
  "export_statement",
  "decorated_definition",
  "lexical_declaration",
  "variable_declaration",
  "variable_declarator",
  "public_field_definition",
  "field_definition",
  "pair",
  "assignment_expression",
  "expression_statement",
  "arguments",
  "call_expression",
  "parenthesized_expression",
  "as_expression",
  "satisfies_expression",
  "non_null_expression",
  "type_declaration",
]);

/** First row of a construct including what is written before it (annotations, `export`, attributes). */
function startRow(lang: FoldLang, n: Node): number {
  let row = n.startPosition.row;
  let p = n.parent;
  while (p && WRAPPERS.has(p.type)) {
    row = Math.min(row, p.startPosition.row);
    p = p.parent;
  }
  if (lang === "rust") {
    let s = n.previousSibling;
    while (s && s.type === "attribute_item") {
      row = Math.min(row, s.startPosition.row);
      s = s.previousSibling;
    }
  }
  return row;
}

/** The row of the `{` (or `(`) that opens a body, else the body's own first row. */
function openRowOf(body: Node): number {
  const brace = body.children.find((c) => c.type === "{" || c.type === "(");
  return (brace ?? body).startPosition.row;
}

/**
 * Every fold range in a tree, outermost first. A body shorter than three lines does not fold, and
 * an anonymous function (a callback) is skipped: it has no name to show and is not a method.
 */
export function foldRanges(lang: FoldLang, root: Node): FoldRange[] {
  const out: FoldRange[] = [];
  const stack: Node[] = [root];
  while (stack.length > 0) {
    const n = stack.pop() as Node;
    const hit = classify(lang, n);
    if (hit?.body && hit.name) {
      const bodyRow = hit.body.startPosition.row;
      const endRow = hit.body.endPosition.row;
      // A node ending at column 0 stops on the line before.
      const end = hit.body.endPosition.column === 0 && endRow > bodyRow ? endRow - 1 : endRow;
      const open = hit.openRow ?? openRowOf(hit.body);
      if (end - bodyRow + 1 >= MIN_BODY_LINES && end > open) {
        out.push({
          kind: hit.kind,
          name: hit.name.length > 80 ? `${hit.name.slice(0, 79)}…` : hit.name,
          start: startRow(lang, n) + 1,
          open: open + 1,
          end: end + 1,
        });
      }
    }
    for (let i = n.namedChildCount - 1; i >= 0; i--) {
      const c = n.namedChild(i);
      if (c) stack.push(c);
    }
  }
  return out.sort((a, b) => a.open - b.open || b.end - a.end);
}
