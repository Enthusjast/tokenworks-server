window.__ModuleLoader__.load({
	id: "@eduwork/dsh-request-concurrency",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let _deepseek_ai_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		//#region TokenWorks/edition/plugins/dsh-request-concurrency/src/client.js
		const inject = [
			"slots",
			"locale",
			"configForms"
		];
		const NS = "settings.tokenworksConcurrency";
		const FIELD = "maxConcurrentRequests";
		const messages = {
			zh: {
				title: "模型请求总并发",
				description: "主会话、子智能体及辅助模型请求共用此上限，超出的请求排队。修改后立即生效，已运行的请求正常完成。",
				saving: "保存中…",
				invalid: "请输入 1–64 的整数。",
				failed: "设置未保存，已保留输入，请检查后重试。",
				readOnly: "当前设置为只读。",
				unavailable: "正在读取并发设置…"
			},
			en: {
				title: "Concurrent model requests",
				description: "Main sessions, subagents and auxiliary model requests share this limit. Excess requests wait in a queue. Changes apply immediately; active requests finish normally.",
				saving: "Saving…",
				invalid: "Enter a whole number from 1 to 64.",
				failed: "Settings were not saved. Your input has been kept; check it and try again.",
				readOnly: "These settings are read-only.",
				unavailable: "Loading request limits…"
			}
		};
		const note = {
			fontSize: 12,
			lineHeight: "18px",
			color: "var(--dsw-alias-label-secondary)",
			margin: "4px 0 0"
		};
		function ConcurrencySettings({ t, useConcurrency, edit, save, discard }) {
			const state = useConcurrency((value) => value);
			(0, react.useEffect)(() => discard, [discard]);
			const commit = () => {
				if (state.available && state.writable && state.dirty && !state.invalid && !state.saving) save();
			};
			return (0, react.createElement)("section", {
				"data-tokenworks-concurrency": true,
				style: {
					padding: "16px 0",
					borderBottom: ".5px solid var(--dsw-alias-border-l2)"
				}
			}, (0, react.createElement)("div", { style: {
				display: "flex",
				gap: 24,
				alignItems: "center"
			} }, (0, react.createElement)("div", { style: {
				flex: 1,
				minWidth: 0
			} }, (0, react.createElement)("label", {
				htmlFor: "tw-request-limit",
				style: {
					fontSize: 14,
					lineHeight: "22px"
				}
			}, t("title")), (0, react.createElement)("p", { style: note }, t("description"))), (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Input, {
				id: "tw-request-limit",
				"aria-label": t("title"),
				type: "number",
				min: 1,
				max: 64,
				step: 1,
				value: state.limit.text,
				disabled: !state.available || !state.writable || state.saving,
				style: { width: 76 },
				onChange: (event) => edit(FIELD, event.target.value),
				onBlur: commit,
				onKeyDown: (event) => {
					if (event.key === "Enter") event.currentTarget.blur();
				}
			})), !state.available ? (0, react.createElement)("p", {
				role: "status",
				style: note
			}, t("unavailable")) : null, state.available && !state.writable ? (0, react.createElement)("p", {
				role: "status",
				style: note
			}, t("readOnly")) : null, state.saving ? (0, react.createElement)("p", {
				role: "status",
				style: note
			}, t("saving")) : null, state.invalid || state.failed ? (0, react.createElement)("p", {
				role: "alert",
				style: {
					...note,
					color: "var(--dsw-alias-state-error-primary)"
				}
			}, t(state.invalid ? "invalid" : "failed")) : null);
		}
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, messages));
			const numeric = (0, _deepseek_ai_dsh_client_ui_primitives.settingsNumberField)(FIELD);
			const form = new _deepseek_ai_dsh_client_ui_primitives.SettingsFormModel(ctx.configForms.get("eduwork-concurrency"), [{
				...numeric,
				parse(text) {
					const value = numeric.parse(text);
					if (value?.kind !== "set") return value;
					return Number.isSafeInteger(value.value) && value.value >= 1 && value.value <= 64 ? value : void 0;
				}
			}]);
			ctx.effect(() => () => form.dispose());
			const face = {
				hooks: { concurrency: form.bind(() => ({
					...form.shell(),
					limit: form.field(FIELD)
				})) },
				...form.actions()
			};
			ctx.effect(() => ctx.configForms.whileServed(["eduwork-concurrency"], () => ctx.slots.inject("settings.general.item", () => ctx.slots.register({
				name: "settings.general.item",
				id: "tokenworks-concurrency",
				order: 29,
				locale: NS,
				inject: () => face
			}, ConcurrencySettings))));
		}
		//#endregion
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
