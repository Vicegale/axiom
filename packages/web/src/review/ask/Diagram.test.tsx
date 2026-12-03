import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import AnswerMarkdown from "./AnswerMarkdown";

// Mermaid itself is tested with the document viewer; here it is a stand-in that shows its source.
vi.mock("../../components/doc/Mermaid", () => ({
  Mermaid: ({ source }: { source: string }) => <figure data-testid="mmd">{source}</figure>,
}));

const TEXT = "Flow:\n\n```mermaid\nflowchart TD\n  A --> B\n```\n";

describe("Mermaid in an answer", () => {
  it("opens the diagram full size in an overlay and closes it with Esc", () => {
    render(<AnswerMarkdown text={TEXT} />);
    expect(screen.getAllByTestId("mmd")).toHaveLength(1);
    expect(document.querySelector("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    const dlg = document.querySelector("dialog.rv-diagram-modal") as HTMLDialogElement;
    expect(dlg.hasAttribute("open")).toBe(true);
    expect(dlg.getAttribute("aria-labelledby")).toBeTruthy();
    // The same diagram, drawn a second time inside the overlay.
    expect(dlg.querySelector('[data-testid="mmd"]')?.textContent).toContain("A --> B");
    expect(screen.getAllByTestId("mmd")).toHaveLength(2);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.querySelector("dialog")).toBeNull();
    expect(screen.getAllByTestId("mmd")).toHaveLength(1);
  });

  it("closes with the Close button too", () => {
    render(<AnswerMarkdown text={TEXT} />);
    fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    fireEvent.click(screen.getByRole("button", { name: /Close/ }));
    expect(document.querySelector("dialog")).toBeNull();
  });
});
