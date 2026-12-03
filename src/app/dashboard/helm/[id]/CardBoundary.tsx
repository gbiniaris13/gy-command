"use client";

// One broken card must never take the page down (3 Dec 2026). Pass the card as
// a render function so an error thrown while BUILDING its markup is caught here
// too, not only errors inside child components. The edits live in the panel
// above, so they are untouched. No auto-reload: George decides.

import { Component, type ReactNode } from "react";
import { markCrashed } from "./work-stash";

function Body({ render }: { render: () => ReactNode }) { return <>{render()}</>; }

type Props = { title: string; what?: string; resetKey?: unknown; actions?: ReactNode; children: ReactNode | (() => ReactNode) };

export default class CardBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(error: unknown) {
    // Next's own control flow (redirect, not found) is not a crash.
    const digest = (error as { digest?: unknown } | null)?.digest;
    if (typeof digest === "string" && digest.startsWith("NEXT_")) throw error;
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    markCrashed();
    console.error(`[helm] ${this.props.title} could not load`, error);
  }

  componentDidUpdate(prev: Props) {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }

  render() {
    if (this.state.failed) {
      return (
        <div role="alert" style={{ border: "1px solid rgba(180,83,9,0.45)", background: "rgba(180,83,9,0.05)", padding: "12px 14px", marginTop: 12, borderRadius: 2 }}>
          <div style={{ fontSize: 11, letterSpacing: 1.5, textTransform: "uppercase", color: "#0D1B2A", fontWeight: 600 }}>{this.props.title}</div>
          <p style={{ margin: "6px 0 10px", fontSize: 12.5, lineHeight: 1.55, color: "#7C2D12" }}>
            This {this.props.what ?? "card"} could not load. The rest of the page keeps working and your edits are untouched.
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" onClick={() => this.setState({ failed: false })}
              style={{ background: "#fff", color: "#0D1B2A", border: "1px solid rgba(13,27,42,0.2)", padding: "6px 12px", fontSize: 9, letterSpacing: 2, textTransform: "uppercase", cursor: "pointer" }}>
              Try again
            </button>
            {this.props.actions}
          </div>
        </div>
      );
    }
    const c = this.props.children;
    return typeof c === "function" ? <Body render={c} /> : c;
  }
}
