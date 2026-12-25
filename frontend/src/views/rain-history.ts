// Rain in a plant's care history: a day with rain, several rainy days on one
// line, and wet soil nobody can explain, with the question what it was.
import { css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { localDate } from "../care-plan.js";
import type { Localizer } from "../localize.js";
import { rainSum, rainTitle, soilText } from "../water-model.js";
import type { HistoryItem, RainDay, UnclearRise, WaterAnswer } from "../water-model.js";
import { localTime } from "../watering-rest.js";

export interface RainRowOptions {
  l: Localizer;
  timeZone: string | undefined;
  busy: boolean;
  open: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onAnswer: (recordId: string, answer: WaterAnswer) => void;
  onHide: (recordIds: string[]) => void;
}

const REASONS = ["after_rain", "light_rain", "no_data"] as const;
const isReason = (reason: string): reason is typeof REASONS[number] => (REASONS as readonly string[]).includes(reason);

const MEDIUM = { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" } as const;
// "24. Dez. 2026", as the care entries around it show their day.
const dayText = (l: Localizer, date: string): string => new Intl.DateTimeFormat(l.language, MEDIUM).format(Date.parse(date));

function dayRow(options: RainRowOptions, day: RainDay, id: string | null): TemplateResult {
  const { l, busy } = options;
  const soil = soilText(l, day.moisture_before, day.moisture_after);
  const parts = [...soil ? [soil] : [], ...day.late ? [l.t("rainfall.late")] : []];
  return html`<li class=${id ? "li" : "li rain-part"} data-item=${id ?? nothing} tabindex=${id ? "-1" : nothing}>
    <span class="ic tonal" aria-hidden="true"><ha-icon icon="mdi:weather-rainy"></ha-icon></span>
    <span class="li-main"><span class="li-title">${rainTitle(l, day)}</span><span class="li-sub"><time datetime=${day.date}>${dayText(l, day.date)}</time>${parts.map(part => ` · ${part}`)}</span></span>
    <ha-dropdown @wa-select=${(e: CustomEvent<{ item: { value: string } }>) => {
      if (e.detail.item.value === "watering" && day.rise_id) options.onAnswer(day.rise_id, "watering");
      else if (e.detail.item.value === "hide") options.onHide(day.record_ids);
    }}>
      <button slot="trigger" type="button" class="icon-btn" ?disabled=${busy} aria-label=${l.t("rainfall.day_menu", { date: dayText(l, day.date) })}><ha-icon aria-hidden="true" icon="mdi:dots-vertical"></ha-icon></button>
      ${day.rise_id ? html`<ha-dropdown-item value="watering" ?disabled=${busy}>${l.t("rainfall.was_watering")}<ha-icon slot="icon" icon="mdi:water"></ha-icon></ha-dropdown-item>` : nothing}
      <ha-dropdown-item value="hide" ?disabled=${busy}>${l.t("rainfall.hide")}<ha-icon slot="icon" icon="mdi:delete-outline"></ha-icon></ha-dropdown-item>
    </ha-dropdown></li>`;
}

function daysRow(options: RainRowOptions, id: string, days: RainDay[]): TemplateResult {
  const { l } = options; const open = options.open.has(id);
  const first = days.at(-1)!.date; const last = days[0]!.date;
  const range = new Intl.DateTimeFormat(l.language, MEDIUM).formatRange(Date.parse(first), Date.parse(last));
  return html`<li class="li rain-days" data-item=${id} tabindex="-1">
    <span class="ic tonal" aria-hidden="true"><ha-icon icon="mdi:weather-rainy"></ha-icon></span>
    <span class="li-main"><span class="li-title">${rainSum(l, days)}</span><span class="li-sub">${range}</span></span>
    <button type="button" class="icon-btn" aria-expanded=${open ? "true" : "false"} aria-label=${`${rainSum(l, days)}, ${range}`} @click=${() => options.onToggle(id)}><ha-icon aria-hidden="true" .icon=${open ? "mdi:chevron-up" : "mdi:chevron-down"}></ha-icon></button></li>
    ${open ? days.map(day => dayRow(options, day, null)) : nothing}`;
}

function unclearRow(options: RainRowOptions, id: string, rise: UnclearRise): TemplateResult {
  const { l, busy } = options;
  const at = `${dayText(l, localDate(rise.at, options.timeZone) ?? rise.date)}, ${l.recordedTime(`T${localTime(Date.parse(rise.at), options.timeZone)}`)}`;
  const soil = soilText(l, rise.moisture_before, rise.moisture_after);
  const parts = [...soil ? [soil] : [], ...isReason(rise.reason) ? [l.t(`rainfall.reason_${rise.reason}`)] : []];
  const answers: [WaterAnswer, string][] = [["watering", l.t("rainfall.answer_watering")], ["rain", l.t("rainfall.answer_rain")], ["other", l.t("rainfall.answer_other")]];
  return html`<li class="li rain-unclear" data-item=${id} tabindex="-1">
    <span class="ic tone-water" aria-hidden="true"><ha-icon icon="mdi:help-circle-outline"></ha-icon></span>
    <span class="li-main"><span class="li-title">${l.t("rainfall.unclear")}</span><span class="li-sub"><time datetime=${rise.at}>${at}</time>${parts.map(part => ` · ${part}`)}</span></span>
    <span class="answers" role="group" aria-label=${l.t("rainfall.what_was_it")}>${answers.map(([answer, label]) => html`<button type="button" class="btn tonal sm" ?disabled=${busy} @click=${() => options.onAnswer(rise.id, answer)}>${label}</button>`)}</span></li>`;
}

export function renderRainRow(options: RainRowOptions, item: Exclude<HistoryItem, { type: "care" }>): TemplateResult {
  if (item.type === "rain") return dayRow(options, item.day, item.id);
  if (item.type === "days") return daysRow(options, item.id, item.days);
  return unclearRow(options, item.id, item.rise);
}

export const rainHistoryStyles = css`
  .care-history .rain-days { position: relative; }
  /* The whole line opens the days. */
  .care-history .rain-days .icon-btn::after { content: ""; position: absolute; inset: 0; }
  .care-history .rain-part { border-top: 0; }
  .care-history .rain-part .ic { background: none; }
  .care-history .rain-unclear { grid-template-columns: 40px minmax(0, 1fr); }
  .care-history .rain-unclear .answers { grid-column: 2; display: flex; flex-wrap: wrap; gap: 8px; }
  .pd .care-history .answers .btn.sm { position: relative; padding-inline: 12px; }
  .care-history .answers .btn.sm::after { content: ""; position: absolute; left: 0; right: 0; top: 50%; height: 44px; transform: translateY(-50%); }
`;
