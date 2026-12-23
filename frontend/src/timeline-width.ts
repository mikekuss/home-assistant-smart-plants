// How much room the care timeline on a page has. Its photo rows depend on it,
// so the page renders again when it changes.
import type { ReactiveController, ReactiveControllerHost } from "lit";
import type { TimelineRoom } from "./timeline-model.js";

type Host = ReactiveControllerHost & { renderRoot: HTMLElement | DocumentFragment };

// Smaller changes in width don't render again; the rows stretch by themselves.
const STEP = 16;

export class TimelineWidth implements ReactiveController {
  room: TimelineRoom | null = null;
  private _observer: ResizeObserver | undefined;
  private _seen: Element | null = null;

  constructor(private readonly _host: Host) { _host.addController(this); }

  hostUpdated(): void {
    const element = this._host.renderRoot?.querySelector?.(".tl") ?? null;
    if (element === this._seen) return;
    this._observer?.disconnect(); this._seen = element;
    if (!element) return;
    // Measured at once, so the first picture on the screen has its rows.
    this._measure();
    if (typeof ResizeObserver !== "function") return;
    this._observer ??= new ResizeObserver(() => this._measure());
    this._observer.observe(element);
  }
  hostDisconnected(): void { this._observer?.disconnect(); this._seen = null; }

  private _measure(): void {
    const element = this._seen as HTMLElement | null; if (!element?.clientWidth) return;
    const style = getComputedStyle(element);
    const width = element.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
    if (this.room && Math.abs(this.room.width - width) < STEP) return;
    this.room = { width, height: Math.min(420, Math.max(260, window.innerHeight * .42)) };
    this._host.requestUpdate();
  }
}
