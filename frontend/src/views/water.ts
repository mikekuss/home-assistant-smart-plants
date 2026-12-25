// The Rain page: which sensor measures the rain, and which plants it reaches.
// The dialog shows how Smart Plants reads a sensor before it is saved. It asks
// what the sensor shows only when its past values don't tell.
import { LitElement, css, html, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import type { PropertyValues } from "lit";
import { api, ApiError } from "../api.js";
import { localDate, shortDate } from "../care-plan.js";
import { switchStyles, themeFallbacks } from "../components/shared-styles.js";
import { isDefined } from "../ha-elements.js";
import { isMessageKey } from "../localize.js";
import type { Localizer } from "../localize.js";
import { closeModal, modalClosed, noteModalFocus, openModal } from "../modal.js";
import { ownEntityIds, rainExposure, rainReach, asksForRain } from "../model.js";
import { styles } from "../styles.js";
import type { HAEntity, HAState, HomeAssistantLike, PlantRecord } from "../types.js";
import { amountText, amountValue, isRainSensor, plantSensorIds, previewWeek, reachesPlant } from "../water-model.js";
import type { RainCheck, WaterSource } from "../water-model.js";
import { localTime } from "../watering-rest.js";
import { carePlanStyles } from "./care-plan.js";
import { plantStyles } from "./plant.js";

const BAR_HEIGHT = 40;

interface Draft {
  source: WaterSource | null;
  entityId: string;
  // The user's reply when the past values don't say what the sensor shows.
  answer: string;
  asked: boolean;
  check: RainCheck | null;
  checking: boolean;
  // Plants in the open that this sensor doesn't count for.
  excluded: ReadonlySet<string>;
  // Replies to "Does rain reach it?" for plants where it is still open.
  reach: Readonly<Record<string, "open" | "covered">>;
  busy: boolean;
  error: string;
}

export class SmartPlantsWaterPage extends LitElement {
  static styles = [themeFallbacks, styles, plantStyles, carePlanStyles, switchStyles, css`
    :host { display: block; }
    .water-page { max-width: 760px; padding-bottom: 0; }
    .pd .water-empty { display: grid; grid-template-columns: 40px minmax(0, 1fr) auto; gap: 12px; align-items: center; padding: 16px; }
    .water-empty p { font-size: 14px; color: var(--sp-text-secondary); }
    .pd button.source { width: 100%; margin: 0; padding: 12px 16px; border: 0; border-radius: inherit; background: none; color: inherit; font: inherit; text-align: start; cursor: pointer; }
    .pd button.source:hover { background: color-mix(in srgb, var(--sp-text) 4%, transparent); }
    .pd button.source:focus-visible { outline: 2px solid var(--sp-primary); outline-offset: -2px; }
    .source .end { color: var(--sp-text-secondary); }
    @container plant (max-width: 480px) {
      .pd .water-empty { grid-template-columns: 40px minmax(0, 1fr); }
      .water-empty .btn { grid-column: 2; justify-self: start; }
    }

    dialog.water-dialog { width: min(480px, calc(100vw - 32px)); }
    .water-dialog .dialog-body { gap: 16px; }
    .water-dialog p { margin: 0; }
    .water-dialog h3 { margin: 0 0 8px; font-size: 14px; font-weight: 500; line-height: 1.4; }
    .water-dialog fieldset .check { margin: 8px 0 0; }
    .week { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); margin: 0; padding: 12px 8px 8px; list-style: none; border-radius: 12px; background: color-mix(in srgb, var(--sp-text) 5%, transparent); font-size: 12px; line-height: 16px; text-align: center; }
    .week li { display: flex; flex-direction: column; align-items: center; justify-content: flex-end; min-height: 84px; margin: 0; color: color-mix(in srgb, var(--sp-text-secondary) 75%, var(--sp-text)); }
    .week .amount { font-weight: 500; color: var(--sp-text); font-variant-numeric: tabular-nums; }
    .week .fall { width: 20px; margin-top: 4px; border-radius: 4px 4px 0 0; background: color-mix(in srgb, var(--sp-info) 65%, var(--sp-card)); }
    .week ha-icon { --mdc-icon-size: 20px; margin-bottom: 8px; color: color-mix(in srgb, var(--sp-info) 70%, var(--sp-text)); }
    .week .day { width: 100%; padding-top: 6px; border-top: 1px solid color-mix(in srgb, var(--sp-text) 20%, transparent); }
    .week .today { font-weight: 500; color: var(--sp-text); }
    .week .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
    .week + p { margin-top: 8px; }
    .reached { margin: 0; padding: 0; list-style: none; border: 1px solid var(--divider-color, #e0e0e0); border-radius: 12px; }
    .reached li { display: flex; align-items: center; justify-content: space-between; gap: 8px 12px; min-height: 52px; margin: 0; padding: 6px 12px 6px 14px; }
    .reached li + li { border-top: 1px solid var(--divider-color, #e0e0e0); }
    .reached label { flex: 1; min-width: 0; font-size: 15px; overflow-wrap: anywhere; }
    .reached li.asks { flex-wrap: wrap; }
    .reached .asks > span { flex: 1 1 120px; min-width: 0; }
    .reached .asks b { display: block; font-size: 15px; font-weight: 400; }
    .water-dialog .reached .seg { flex: none; border: 1px solid var(--divider-color, #bdbdbd); border-radius: 8px; overflow: hidden; }
    .water-dialog .reached .seg button { flex: none; min-height: 40px; padding: 4px 12px; border: 0; border-radius: 0; background: transparent; font-size: 13px; color: var(--sp-text-secondary); }
    .water-dialog .reached .seg button + button { border-inline-start: 1px solid var(--divider-color, #bdbdbd); }
    .water-dialog .reached .seg button:focus-visible { outline: 2px solid var(--sp-primary); outline-offset: -2px; }
  `];
  @property({ attribute: false }) public hass?: HomeAssistantLike;
  @property({ attribute: false }) public l!: Localizer;
  @property({ attribute: false }) public plants: PlantRecord[] = [];
  @property({ attribute: false }) public entities: HAEntity[] = [];
  @property({ attribute: false }) public states: Record<string, HAState> = {};
  @property({ attribute: false }) public today = "";
  @property({ attribute: false }) public timeZone: string | undefined;
  // Null until they are read.
  @property({ attribute: false }) public sources: WaterSource[] | null = null;
  @state() private _draft: Draft | null = null;
  private _request = 0;

  protected updated(changed: PropertyValues): void {
    if (changed.has("_draft") && this._draft && !changed.get("_draft")) {
      openModal(this.shadowRoot?.querySelector("dialog"));
      this.shadowRoot?.querySelector<HTMLElement>("dialog h2")?.focus();
    }
  }
  disconnectedCallback(): void { super.disconnectedCallback(); this._request++; }

  private _open(source: WaterSource | null): void {
    // A leak sensor somewhere in the house looks like a wet/dry rain sensor, so
    // only the ones that measure rain decide.
    const measuring = this._candidates(source).filter(item => item.entity_id.startsWith("sensor."));
    const only = measuring.length === 1 ? measuring[0]!.entity_id : "";
    const entityId = source ? (source.missing ? "" : source.entity_id) : only;
    const excluded = source?.plant_mode === "except" ? source.plant_ids : [];
    this._draft = { source, entityId, answer: "", asked: false, check: null, checking: false, excluded: new Set(excluded), reach: {}, busy: false, error: "" };
    if (entityId) void this._read(entityId, source && source.reading !== "wet" && source.reading !== "intensity" ? source.reading : "");
  }
  private _close(): void {
    this._request++;
    closeModal(this.shadowRoot?.querySelector("dialog"));
    this._draft = null;
    void this.updateComplete.then(() => this.shadowRoot?.querySelector<HTMLElement>(".water-page button")?.focus());
  }
  private _edit(changes: Partial<Draft>): void { if (this._draft) this._draft = { ...this._draft, ...changes }; }
  private _friendly(e: unknown): string {
    const key = e instanceof ApiError ? `api_error.${e.code}` : "";
    return this.l.t(e instanceof ApiError && e.code === "unsuitable_sensor" ? "rainfall.error_unsuitable" : isMessageKey(key) ? key : "api_error.unknown");
  }
  private _candidates(source: WaterSource | null): HAState[] {
    const taken = new Set([...plantSensorIds(this.plants), ...ownEntityIds(this.entities)]);
    return Object.values(this.states).filter(item => isRainSensor(item, taken) || item.entity_id === source?.entity_id)
      .sort((a, b) => this._name(a.entity_id).localeCompare(this._name(b.entity_id)));
  }
  private _name(entityId: string): string {
    const name = this.states[entityId]?.attributes.friendly_name;
    return typeof name === "string" && name ? name : entityId;
  }
  // How Smart Plants would read the sensor. A saved sensor's answer is known.
  private async _read(entityId: string, answer: string): Promise<void> {
    const hass = this.hass; if (!hass) return;
    const request = ++this._request;
    this._edit({ entityId, answer, check: null, checking: true, error: "" });
    try {
      const check = await api.checkRainSensor(hass, entityId, answer || null);
      if (request === this._request) this._edit({ check, checking: false, ...(check.question ? { asked: true } : {}) });
    } catch (e) {
      if (request === this._request) this._edit({ checking: false, error: this._friendly(e) });
    }
  }
  private _pick(entityId: string): void {
    if (this._draft?.busy || entityId === this._draft?.entityId) return;
    this._edit({ asked: false });
    if (entityId) void this._read(entityId, "");
    else { this._request++; this._edit({ entityId: "", answer: "", check: null, checking: false, error: "" }); }
  }
  private _ready(draft: Draft): boolean { return !!draft.check && !draft.check.error && !!draft.check.reading; }
  private async _save(): Promise<void> {
    const hass = this.hass; const draft = this._draft;
    if (!hass || !draft || draft.busy || !this._ready(draft)) return;
    this._edit({ busy: true, error: "" });
    try {
      for (const [id, reach] of Object.entries(draft.reach)) {
        const plant = this.plants.find(item => item.id === id);
        if (plant?.placement && rainReach(plant.placement) === "unknown") await api.update(hass, { plant_id: id, expected_revision: plant.revision, placement: { ...plant.placement, rain_exposure: rainExposure(reach) } });
      }
      await api.setRainSensor(hass, { entity_id: draft.entityId, excluded_plant_ids: [...draft.excluded], ...(draft.answer ? { answer: draft.answer } : {}), ...(draft.source ? { source_id: draft.source.id } : {}) });
      this._done(this.l.t("rainfall.saved"));
    } catch (e) {
      this._edit({ busy: false, error: this._friendly(e) });
      // A plant may have been saved, or changed elsewhere: read them again.
      this.dispatchEvent(new CustomEvent("water-changed", { detail: { message: "" } }));
    }
  }
  private async _remove(): Promise<void> {
    const hass = this.hass; const source = this._draft?.source;
    if (!hass || !source || this._draft?.busy || !window.confirm(this.l.t("rainfall.remove_confirm"))) return;
    this._edit({ busy: true, error: "" });
    try { await api.removeWaterSource(hass, source.id); this._done(this.l.t("rainfall.removed")); }
    catch (e) { this._edit({ busy: false, error: this._friendly(e) }); }
  }
  private _done(message: string): void {
    this._close();
    this.dispatchEvent(new CustomEvent("water-changed", { detail: { message } }));
  }

  private _dayText(date: string): string {
    const l = this.l;
    const days = Math.round((Date.parse(date) - Date.parse(this.today)) / 86_400_000);
    return days === 0 || days === -1 ? new Intl.RelativeTimeFormat(l.language, { numeric: "auto" }).format(days, "day") : shortDate(l, date, this.today);
  }
  private _sourceStatus(source: WaterSource): { warn: boolean; text: string } {
    const l = this.l;
    if (source.missing) return { warn: true, text: l.t("rainfall.missing") };
    if (!source.has_data) return { warn: true, text: source.no_data_since ? l.t("rainfall.no_data_since", { when: `${this._dayText(localDate(source.no_data_since, this.timeZone) ?? "")} ${l.recordedTime(`T${localTime(Date.parse(source.no_data_since), this.timeZone)}`)}` }) : l.t("rainfall.no_data") };
    const last = source.last_rain; const count = this.plants.filter(plant => plant.lifecycle_state !== "disabled" && reachesPlant(source, plant)).length;
    const rain = !last ? l.t("rainfall.never") : last.amount_mm === null ? l.t("rainfall.last", { date: this._dayText(last.date) }) : l.t("rainfall.last_amount", { date: this._dayText(last.date), amount: amountText(l, last.amount_mm) });
    return { warn: false, text: `${rain} · ${l.tn(count, "rainfall.plants_one", "rainfall.plants_other")}` };
  }
  protected render() {
    const l = this.l;
    if (!this.sources) return html`<p class="muted" role="status">${l.t("rainfall.loading")}</p>`;
    const source = this.sources.find(item => item.kind === "rain") ?? null;
    const status = source ? this._sourceStatus(source) : null;
    return html`<div class="pd water-page"><section class="sp-card" aria-label=${l.t("rainfall.sensor")}>
      ${source && status ? html`<button type="button" class="li source" aria-haspopup="dialog" @click=${() => this._open(source)}>
          <span class=${status.warn ? "ic tone-water" : "ic tonal"} aria-hidden="true"><ha-icon .icon=${status.warn ? "mdi:alert-circle-outline" : "mdi:weather-rainy"}></ha-icon></span>
          <span class="li-main"><span class="li-title">${this._name(source.entity_id)}</span><span class="li-sub">${status.text}</span></span>
          <ha-icon class="end" aria-hidden="true" icon="mdi:chevron-right"></ha-icon></button>`
        : html`<div class="water-empty"><span class="ic tonal" aria-hidden="true"><ha-icon icon="mdi:weather-rainy"></ha-icon></span><p>${l.t("rainfall.empty")}</p>
          <button type="button" class="btn tonal" aria-haspopup="dialog" @click=${() => this._open(null)}>${l.t("rainfall.choose")}</button></div>`}
    </section></div>${this._draft ? this._renderDialog(this._draft) : nothing}`;
  }

  private _renderDialog(draft: Draft) {
    const l = this.l; const check = draft.check;
    const cancel = () => { if (!this._draft?.busy) this._close(); };
    return html`<dialog class="care-dialog water-dialog" aria-labelledby="water-title" @cancel=${(e: Event) => { e.preventDefault(); cancel(); }} @focusin=${noteModalFocus} @close=${(e: Event) => modalClosed(e, cancel)} @keydown=${(e: KeyboardEvent) => this._trapFocus(e)}>
      <h2 id="water-title" tabindex="-1">${l.t("rainfall.title")}</h2>
      <div class="dialog-body">
        ${draft.source?.missing && !draft.entityId ? html`<p>${l.t("rainfall.missing")}.</p>` : nothing}
        ${this._renderPicker(draft)}
        ${draft.checking ? html`<p class="small muted" role="status">${l.t("rainfall.checking")}</p>` : nothing}
        ${check?.error ? html`<p class="error-text" role="alert">${l.t(check.error === "rolling_sum" ? "rainfall.error_rolling_sum" : "rainfall.error_unsuitable")}</p>` : nothing}
        ${draft.asked ? this._renderQuestion(draft) : nothing}
        ${this._ready(draft) ? html`${this._renderPreview(check!)}${this._renderPlants(draft)}` : nothing}
        ${draft.error ? html`<p class="error-text" role="alert">${draft.error}</p>` : nothing}
        <div class="actions dialog-actions">
          ${draft.source ? html`<button type="button" class="danger-text" ?disabled=${draft.busy} @click=${() => void this._remove()}>${l.t("rainfall.remove")}</button>` : nothing}<span class="spacer"></span>
          <button type="button" ?disabled=${draft.busy} @click=${cancel}>${l.t("common.cancel")}</button>
          <button type="button" class="primary" ?disabled=${draft.busy || !this._ready(draft)} @click=${() => void this._save()}>${l.t("rainfall.save")}</button></div>
      </div></dialog>`;
  }
  private _renderPicker(draft: Draft) {
    const l = this.l; const candidates = this._candidates(draft.source?.missing ? null : draft.source);
    if (isDefined("ha-entity-picker") && this.hass) {
      const ids = new Set(candidates.map(item => item.entity_id));
      return html`<ha-entity-picker .hass=${this.hass} .label=${l.t("rainfall.sensor")} .placeholder=${l.t("wizard.search_sensors")} .value=${draft.entityId} .includeDomains=${["sensor", "binary_sensor"]}
        .entityFilter=${(item: HAState) => ids.has(item.entity_id)} .disabled=${draft.busy} @value-changed=${(e: CustomEvent<{ value?: string }>) => this._pick(e.detail.value ?? "")}></ha-entity-picker>`;
    }
    return html`<label>${l.t("rainfall.sensor")}<select id="rain-sensor" ?disabled=${draft.busy || !candidates.length} @change=${(e: Event) => this._pick((e.target as HTMLSelectElement).value)}>
      <option value="" ?selected=${!draft.entityId}>${l.t(candidates.length ? "rainfall.choose" : "rainfall.no_sensors")}</option>
      ${candidates.map(item => html`<option value=${item.entity_id} ?selected=${item.entity_id === draft.entityId}>${this._name(item.entity_id)}</option>`)}</select></label>`;
  }
  private _renderQuestion(draft: Draft) {
    const l = this.l;
    return html`<fieldset><legend class="field-label">${l.t("rainfall.question")}</legend>
      ${(["counter", "report", "rolling_sum"] as const).map(answer => html`<label class="check"><input type="radio" name="rain-reading" value=${answer} .checked=${draft.answer === answer} ?disabled=${draft.busy}
        @change=${() => void this._read(draft.entityId, answer)}><span>${l.t(`rainfall.reading_${answer}`)}</span></label>`)}</fieldset>`;
  }
  private _renderPreview(check: RainCheck) {
    const l = this.l;
    if (!check.days) return html`<p class="small muted">${l.t("rainfall.preview_unknown")}</p>`;
    if (!check.days.length) return html`<p class="small muted">${l.t("rainfall.preview_dry")}</p>`;
    const most = Math.max(...check.days.map(day => day.amount_mm ?? 0));
    const dayName = new Intl.DateTimeFormat(l.language, { weekday: "short", timeZone: "UTC" });
    return html`<div><h3>${most ? l.t("rainfall.preview_unit", { unit: l.precipitationUnit }) : l.t("rainfall.preview")}</h3>
      <ul class="week">${previewWeek(check.days, this.today).map(({ date, rain }) => html`<li>
        ${!rain ? html`<span class="sr-only">${l.t("rainfall.dry")}</span>`
          : rain.amount_mm === null ? html`<ha-icon aria-hidden="true" icon="mdi:weather-rainy"></ha-icon><span class="sr-only">${l.t("rainfall.rain")}</span>`
          : html`<span class="amount">${amountValue(l, rain.amount_mm)}</span><span class="fall" style=${`height:${Math.max(3, Math.round(rain.amount_mm / most * BAR_HEIGHT))}px`}></span>`}
        <span class=${date === this.today ? "day today" : "day"}>${date === this.today ? l.t("rainfall.today") : dayName.format(Date.parse(date))}</span></li>`)}</ul>
      ${check.reading === "wet" ? html`<p class="small muted">${l.t("rainfall.no_amount")}</p>` : nothing}</div>`;
  }
  private _renderPlants(draft: Draft) {
    const l = this.l;
    const plants = [...this.plants].sort((a, b) => a.name.localeCompare(b.name));
    // First the plants where nobody has said yet whether rain gets there.
    const open = plants.filter(plant => rainReach(plant.placement) === "open");
    const asks = plants.filter(plant => rainReach(plant.placement) === "unknown" && asksForRain(plant.placement?.mode));
    if (!open.length && !asks.length) return html`<p class="small muted">${l.t("rainfall.no_plants")}</p>`;
    return html`<div><h3>${l.t("rainfall.plants_heading")}</h3><ul class="reached">
      ${asks.map(plant => html`<li class="asks"><span><b>${plant.name}</b><span class="small muted">${l.t("rain.label")}</span></span>
        <div class="seg" role="group" aria-label=${`${plant.name}: ${l.t("rain.label")}`}>${(["open", "covered"] as const).map(answer => html`<button type="button" ?disabled=${draft.busy} aria-pressed=${draft.reach[plant.id] === answer ? "true" : "false"}
          @click=${() => this._edit({ reach: { ...draft.reach, [plant.id]: answer } })}>${l.t(`rain.${answer}`)}</button>`)}</div></li>`)}
      ${open.map(plant => html`<li><label for=${`rain-${plant.id}`}>${plant.name}</label><input id=${`rain-${plant.id}`} class="switch" type="checkbox" role="switch" ?disabled=${draft.busy} .checked=${!draft.excluded.has(plant.id)}
        @change=${(e: Event) => { const next = new Set(draft.excluded); if ((e.target as HTMLInputElement).checked) next.delete(plant.id); else next.add(plant.id); this._edit({ excluded: next }); }}></li>`)}</ul></div>`;
  }
  private _trapFocus(e: KeyboardEvent): void {
    if (e.key !== "Tab") return;
    const nodes = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("button:not([disabled]),input:not([disabled]),select:not([disabled]),ha-entity-picker")];
    const first = nodes[0]; const last = nodes.at(-1); const active = this.shadowRoot?.activeElement;
    if (e.shiftKey && (active === first || active?.matches("#water-title"))) { e.preventDefault(); last?.focus(); }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first?.focus(); }
  }
}
if (!customElements.get("smart-plants-water-page")) customElements.define("smart-plants-water-page", SmartPlantsWaterPage);
declare global { interface HTMLElementTagNameMap { "smart-plants-water-page": SmartPlantsWaterPage } }
