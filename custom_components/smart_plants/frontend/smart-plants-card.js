function e(e, t = 180) {
	e && typeof e.animate == "function" && !(typeof window.matchMedia == "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) && e.animate([{ opacity: 0 }, { opacity: 1 }], {
		duration: t,
		easing: "ease-out"
	});
}
// src/card/picker.ts
var t = {
	en: {
		name: "Smart Plants plant card",
		description: "One plant with its status, soil moisture, readings and a Watered button.",
		load_error: "The plant card could not be loaded. Trying again shortly."
	},
	de: {
		name: "Smart Plants Pflanzenkarte",
		description: "Eine Pflanze mit Status, Bodenfeuchte, Messwerten und einer Schaltfläche „Gegossen“.",
		load_error: "Die Pflanzenkarte konnte nicht geladen werden. Gleich folgt ein neuer Versuch."
	},
	it: {
		name: "Scheda pianta di Smart Plants",
		description: "Una pianta con il suo stato, l'umidità del terreno, le letture e il pulsante «Annaffiata».",
		load_error: "Impossibile caricare la scheda della pianta. Nuovo tentativo tra poco."
	}
};
function n(e) {
	return t[(e ?? "en").toLowerCase().split(/[-_]/)[0] ?? "en"] ?? t.en;
}
// src/card/loader.ts
var r;
(function(e = window) {
	let t = e.customIcons ?? (e.customIcons = {});
	t["smart-plants"] || (t["smart-plants"] = { getIcon: async (e) => e === "logo" ? {
		path: "M7.77 22.18C7.84 20.62 7.91 19.18 7.96 17.67C4.59 17.12 2.48 14.76 2.4 11.34C6.71 11.78 8.65 13.89 8.83 16.54L8.83 15.83C8.83 12.54 11.17 9.74 15.55 8.96Q15.87 9.45 16.04 10.08C15.54 14.01 13.29 16.54 9.67 17.14C9.73 18.85 9.81 20.44 9.89 22.18ZM17.2 2C17.53 4.86 18.74 6.07 21.6 6.41C18.74 6.74 17.53 7.95 17.2 10.81C16.87 7.95 15.66 6.74 12.79 6.41C15.66 6.07 16.87 4.86 17.2 2Z",
		viewBox: "0 0 24 24"
	} : { path: "" } });
})();
var i = "smart-plants-plant-card", a = "smart-plants-plant-card-content", o = "smart-plants-card-full.js", s = class t extends HTMLElement {
	constructor(...e) {
		super(...e), this._config = null, this._content = null, this._retry = null;
	}
	static module() {
		return this._module || (this._module = this.load(this._attempt++).catch((e) => {
			throw this._module = null, e;
		})), this._module;
	}
	static async getConfigForm() {
		return (await this.module()).getConfigForm();
	}
	static async getStubConfig(e) {
		return {
			type: `custom:${i}`,
			...(await this.module()).getStubConfig(e)
		};
	}
	set hass(e) {
		this._hass = e, this._content && (this._content.hass = e);
	}
	get hass() {
		return this._hass;
	}
	setConfig(e) {
		if (!e || typeof e != "object") throw Error("Invalid configuration");
		this._config = { ...e }, this._content?.setConfig(this._config), this._syncPlaceholder();
	}
	_syncPlaceholder() {
		let e = this.shadowRoot?.querySelector(".placeholder");
		e && (e.style.minHeight = `${this.placeholderHeight()}px`);
	}
	getCardSize() {
		let e = this._config;
		return 3 + (e?.show_readings === !1 ? 0 : 2) + (e?.show_watering === !1 ? 0 : 1);
	}
	getGridOptions() {
		return {
			columns: 6,
			min_columns: 6,
			rows: "auto"
		};
	}
	placeholderHeight() {
		let e = this._config;
		return 170 + (e?.show_readings === !1 ? 0 : 130) + (e?.show_watering === !1 ? 0 : 70);
	}
	connectedCallback() {
		if (!this.shadowRoot) {
			let e = this.attachShadow({ mode: "open" }), t = document.createElement("style");
			t.textContent = `:host { display: block; height: 100%; } ${a} { display: block; height: 100%; } .error { display: block; padding: 16px; color: var(--error-color, #db4437); } .placeholder { box-sizing: border-box; background: var(--ha-card-background, var(--card-background-color, #fff)); border-radius: var(--ha-card-border-radius, 12px); border: var(--ha-card-border-width, 1px) solid var(--ha-card-border-color, var(--divider-color, #e0e0e0)); animation: sp-pulse 1.4s ease-in-out infinite alternate; } @keyframes sp-pulse { from { opacity: 1; } to { opacity: .6; } } @media (prefers-reduced-motion: reduce) { .placeholder { animation: none; } }`, e.append(t);
		}
		let e = this.shadowRoot;
		if (!this._content && !e.querySelector(".placeholder, .error")) {
			let t = document.createElement("div");
			t.className = "placeholder", t.setAttribute("aria-hidden", "true"), e.append(t);
		}
		this._syncPlaceholder(), this._loadContent();
	}
	disconnectedCallback() {
		this._retry && clearTimeout(this._retry), this._retry = null;
	}
	_loadContent() {
		this._content || this._retry || t.module().then(() => {
			if (this._content || !this.isConnected || !this.shadowRoot) return;
			let t = document.createElement(a);
			this._config && t.setConfig(this._config), t.hass = this._hass, this._content = t, this.shadowRoot.querySelector(".error")?.remove(), this.shadowRoot.querySelector(".placeholder")?.remove(), this.shadowRoot.append(t), e(t);
		}).catch(() => {
			!this._content && this.isConnected && this.shadowRoot && !this._retry && (this._showError(), this._retry = setTimeout(() => {
				this._retry = null, this.isConnected && this._loadContent();
			}, t.retryDelayMs));
		});
	}
	_showError() {
		let e = this.shadowRoot;
		e.querySelector(".placeholder")?.remove();
		let t = e.querySelector(".error");
		t || (t = document.createElement("ha-card"), t.className = "error", t.setAttribute("role", "alert"), e.append(t));
		let r = this._hass?.language ?? document.documentElement.lang;
		t.textContent = n(r).load_error;
	}
};
r = s, r.load = (e) => import(
	/* @vite-ignore */
	function(e) {
		let t = import.meta.url, n = new URL(o, t);
		return n.search = new URL(t).search, e > 0 && n.searchParams.set("retry", String(e)), n.href;
	}(e)
), r.retryDelayMs = 1e4, r._module = null, r._attempt = 0;
function c() {
	if (!window.customElements.get("smart-plants-plant-card")) try {
		window.customElements.define(i, s);
	} catch {}
}
var l = {
	intervalMs: 100,
	timeoutMs: 12e4
};
c(), !window.__haScopedRegistryReady && !("CustomElementRegistryPolyfill" in window) && function() {
	let e = window.customElements, t = Date.now(), n = setInterval(() => {
		typeof window > "u" ? clearInterval(n) : (window.customElements !== e && c(), (window.customElements !== e || Date.now() - t > l.timeoutMs) && clearInterval(n));
	}, l.intervalMs);
}();
var u = window;
u.customCards = u.customCards ?? [], u.customCards.some((e) => e.type === "smart-plants-plant-card") || u.customCards.push({
	type: i,
	...n(document.documentElement.lang),
	preview: !0,
	documentationURL: "https://github.com/mikekuss/home-assistant-smart-plants/blob/main/docs/dashboard-card.md"
});
export { i as CARD_TYPE, l as REGISTRY_WATCH, s as SmartPlantsPlantCard, c as defineCard };
