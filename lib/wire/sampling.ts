/**
 * Session sampling overrides (`/sampling`): the parameter names, the SDK's
 * acceptance rules, and the refusal text. Shared by the session dispatch (which
 * validates before calling the SDK) and the browser controls, so a value one
 * side accepts is never refused by the other.
 */
import type { SamplingParameter } from "./protocol";

export const SAMPLING_PARAMETERS: readonly SamplingParameter[] = ["temperature", "topP", "topK"];

/** The `/sampling` subcommand name and acceptance description per override key (SDK builtin-modes.ts). */
export const SAMPLING_PARAMETER_LABELS: Readonly<
	Record<SamplingParameter, { name: string; description: string }>
> = {
	temperature: { name: "temperature", description: "a finite non-negative number" },
	topP: { name: "top_p", description: "a number from 0 to 1" },
	topK: { name: "top_k", description: "a non-negative integer" },
};

export function isSamplingParameter(value: unknown): value is SamplingParameter {
	return value === "temperature" || value === "topP" || value === "topK";
}

/** The SDK's per-parameter acceptance rules, as the terminal `/sampling` states them. */
export function acceptsSamplingValue(parameter: SamplingParameter, value: number): boolean {
	switch (parameter) {
		case "temperature":
			return Number.isFinite(value) && value >= 0;
		case "topP":
			return Number.isFinite(value) && value >= 0 && value <= 1;
		case "topK":
			return Number.isSafeInteger(value) && value >= 0;
	}
}

/** Why a value was refused, in the terminal command's words. */
export function samplingValueError(parameter: SamplingParameter): string {
	const { name, description } = SAMPLING_PARAMETER_LABELS[parameter];
	return `${name} expects ${description}.`;
}
