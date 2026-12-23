// How many photos fit side by side on the care timeline of a page: none on a
// phone, where it is one column. The page renders again when that changes.
import type { ReactiveController, ReactiveControllerHost } from "lit";

type Host = ReactiveControllerHost & { renderRoot: HTMLElement | DocumentFragment };

export const columnsFor = (width: number): number => width >= 960 ? 3 : width >= 560 ? 2 : 0;

export class TimelineWidth implements ReactiveController {
  columns = 0;
  private _observer: ResizeObserver | undefined;
  private _seen: Element | null = null;

  constructor(private readonly _host: Host) { _host.addController(this); }

  hostUpdated(): void {
    const element = this._host.renderRoot?.querySelector?.(".tl") ?? null;
    if (element === this._seen) return;
    this._observer?.disconnect(); this._seen = element;
    if (!element) return;
    // Measured at once, before anything is on the screen.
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
    const columns = columnsFor(width); if (columns === this.columns) return;
    this.columns = columns;
    this._host.requestUpdate();
  }
}
