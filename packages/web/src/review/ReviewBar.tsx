import { PageSwitch } from "../components/PageSwitch";

/** The top bar of the review pages: the same brand and page switch as the Desk. */
export function ReviewBar({ children }: { children?: React.ReactNode }) {
  return (
    <header className="rv-bar">
      <div className="rv-bar-start">
        <span className="brand-mark" aria-hidden="true" />
        <h1>Review</h1>
        <PageSwitch />
      </div>
      {children ? <div className="rv-bar-end">{children}</div> : null}
    </header>
  );
}
