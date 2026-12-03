/** Realistic per-file patches, as GitHub returns them (no `diff --git` header). */

export const MULTI_HUNK = `@@ -3,5 +3,6 @@ import { a } from "./a";
 const x = 1;
 const y = 2;
-const z = 3;
+const z = 30;
+const w = 4;
 export function run() {
   return x + y;
@@ -40,6 +41,6 @@ class Parser {
   parse(input: string) {
     const tokens = this.lex(input);
-    return this.build(tokens);
+    return this.build(tokens, true);
   }
 
   lex(input: string) {
`;

export const ADDED = `@@ -0,0 +1,3 @@
+line one
+line two
+line three
`;

export const DELETED = `@@ -1,2 +0,0 @@
-gone one
-gone two
`;

export const NO_NEWLINE = `@@ -1,2 +1,2 @@
 keep
-last
\\ No newline at end of file
+last
\\ No newline at end of file
`;

export const WHITESPACE_ONLY = `@@ -1,4 +1,4 @@
 function f() {
-  return 1;
+    return 1;
 }
-const a = [1,2];
+const a = [1, 2];
`;

export const MOVED_LINE = `@@ -1,5 +1,5 @@
 a
-b
 c
 d
+b
 e
`;

export const CRLF = "@@ -1,2 +1,2 @@\r\n keep\r\n-old\r\n+new\r\n";

export const TABS = "@@ -1,3 +1,3 @@\n \tindent\n-\treturn 1;\n+\t\treturn 1;\n \tend\n";
