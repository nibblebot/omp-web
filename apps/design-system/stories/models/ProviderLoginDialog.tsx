import { ProviderLoginDialog } from "../../../web/components/models/ProviderLoginDialog";
import { setState } from "../../../web/state";
import {
	loginApiKeyPrompt,
	loginBrowserUrl,
	loginCodePrompt,
	loginMethodPrompt,
	loginProviders,
	loginRiskPrompt,
} from "../../fixtures/dialogs";
import { answerCalls } from "../../session";
import { defineStory } from "../../registry";

const answerProviders = (): void =>
	answerCalls({
		getLoginProviders: () => loginProviders,
		signOutProvider: () => ({ removed: 1 }),
	});

export default defineStory({
	id: "models-provider-login-dialog",
	title: "ProviderLoginDialog",
	component: {
		file: "apps/web/components/models/ProviderLoginDialog.tsx",
		export: "ProviderLoginDialog",
	},
	tabs: true,
	variants: [
		{
			name: "Provider list",
			seed: answerProviders,
			render: (ctx) => <ProviderLoginDialog onClose={ctx.close} />,
		},
		{
			name: "Browser sign-in in progress",
			seed: () => {
				answerProviders();
				setState("loginUrl", loginBrowserUrl);
			},
			render: (ctx) => <ProviderLoginDialog onClose={ctx.close} />,
		},
		{
			name: "Device code requested",
			seed: () => {
				answerProviders();
				setState("loginCodeRequest", loginCodePrompt);
			},
			render: (ctx) => <ProviderLoginDialog onClose={ctx.close} />,
		},
		{
			name: "Login-method menu",
			seed: () => {
				answerProviders();
				setState("loginCodeRequest", loginMethodPrompt);
			},
			render: (ctx) => <ProviderLoginDialog onClose={ctx.close} />,
		},
		{
			name: "Masked API key",
			seed: () => {
				answerProviders();
				setState("loginCodeRequest", loginApiKeyPrompt);
			},
			render: (ctx) => <ProviderLoginDialog onClose={ctx.close} />,
		},
		{
			name: "Account-risk warning",
			seed: () => {
				answerProviders();
				setState("loginCodeRequest", loginRiskPrompt);
			},
			render: (ctx) => <ProviderLoginDialog onClose={ctx.close} />,
		},
		{
			name: "Provider list failed",
			seed: () => {
				answerCalls({
					getLoginProviders: () => {
						throw new Error("auth store is locked by another session process");
					},
				});
			},
			render: (ctx) => <ProviderLoginDialog onClose={ctx.close} />,
		},
	],
});
