import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { Mermaid } from "../../components/doc/Mermaid";
import { Modal } from "../../components/Modal";

const readTheme = (): "dark" | "light" =>
  document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";

/** The page's theme as the Mermaid component wants it. */
function usePageTheme(): "dark" | "light" {
  const [theme, setTheme] = useState(readTheme);
  useEffect(() => {
    const mo = new MutationObserver(() => setTheme(readTheme()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => mo.disconnect();
  }, []);
  return theme;
}

const FRAME_PX = 480;

/**
 * A diagram in a frame (Baton 9.1): shrunk to fit the width (never wider than the frame) and at
 * most 480px tall until "Show the whole diagram" is pressed. Expand opens it full size in a native
 * dialog that Esc closes.
 */
function DiagramFrame({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState(false);
  const [whole, setWhole] = useState(false);
  const [big, setBig] = useState(false);
  const title = useId();
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setTall(el.scrollHeight > FRAME_PX + 4);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="rv-diagram">
      <div
        ref={box}
        className="rv-diagram-box"
        data-clipped={tall && !whole ? "" : undefined}
        style={tall && !whole ? { maxHeight: FRAME_PX } : undefined}
      >
        {children}
      </div>
      <div className="rv-diagram-tools">
        {tall ? (
          <button type="button" className="btn sm ghost" onClick={() => setWhole((w) => !w)}>
            {whole ? "Show less of the diagram" : "Show the whole diagram"}
          </button>
        ) : null}
        <button type="button" className="btn sm ghost" onClick={() => setBig(true)}>
          Expand
        </button>
      </div>
      {big ? (
        <Modal className="rv-diagram-modal" labelledBy={title} onClose={() => setBig(false)}>
          <div className="picker-top">
            <h2 className="picker-h" id={title}>
              Diagram
            </h2>
            <button type="button" className="btn sm ghost" onClick={() => setBig(false)}>
              Close <kbd>Esc</kbd>
            </button>
          </div>
          <div className="rv-diagram-full">{children}</div>
        </Modal>
      ) : null}
    </div>
  );
}

function textOf(children: ReactNode): string {
  if (typeof children === "string") return children;
  if (Array.isArray(children)) return children.map(textOf).join("");
  return "";
}

function components(theme: "dark" | "light"): Components {
  return {
    a({ node: _n, href, children, ...props }) {
      return (
        <a {...props} href={href} target="_blank" rel="noreferrer noopener">
          {children}
        </a>
      );
    },
    table({ node: _n, children, ...props }) {
      return (
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be focusable
        <section className="dv-table" aria-label="Table" tabIndex={0}>
          <table {...props}>{children}</table>
        </section>
      );
    },
    input({ node: _n, ...props }) {
      return props.type === "checkbox" ? (
        <input {...props} aria-label={props.checked ? "Done" : "Not done"} />
      ) : (
        <input {...props} />
      );
    },
    pre({ node, children, ...props }) {
      const code = node?.children.find((c) => c.type === "element" && c.tagName === "code");
      const cls = code && "properties" in code ? code.properties?.className : undefined;
      if (Array.isArray(cls) && cls.map(String).includes("language-mermaid"))
        return <>{children}</>;
      return (
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be focusable
        <pre {...props} tabIndex={0}>
          {children}
        </pre>
      );
    },
    code({ node: _n, className, children, ...props }) {
      if (className?.split(" ").includes("language-mermaid")) {
        return (
          <DiagramFrame>
            <Mermaid source={textOf(children).replace(/\n$/, "")} theme={theme} />
          </DiagramFrame>
        );
      }
      return (
        <code className={className} {...props}>
          {children}
        </code>
      );
    },
  };
}

const REMARK = [remarkGfm];
const REHYPE = [
  [rehypeHighlight, { detect: false, ignoreMissing: true, plainText: ["mermaid"] }],
] as NonNullable<React.ComponentProps<typeof ReactMarkdown>["rehypePlugins"]>;

/**
 * An answer as Markdown, GitHub-style (tables, task lists, strikethrough, autolinks), with no raw
 * HTML (react-markdown leaves it out without a raw plugin), links in a new tab, and Mermaid blocks
 * drawn by the shared lazy component. This file is itself loaded lazily.
 */
export default function AnswerMarkdown({ text }: { text: string }) {
  const theme = usePageTheme();
  const comps = useMemo(() => components(theme), [theme]);
  return (
    <ReactMarkdown remarkPlugins={REMARK} rehypePlugins={REHYPE} components={comps}>
      {text}
    </ReactMarkdown>
  );
}
