import { describe, expect, test } from "bun:test";
import {
	DEFAULT_FLEET_PORT,
	fleetPortFromEnv,
	resolveFleetEndpoint,
} from "#lib/runtime/fleet-endpoint";

describe("fleetPortFromEnv", () => {
	test("absent and empty read as unset", () => {
		expect(fleetPortFromEnv({})).toBeUndefined();
		expect(fleetPortFromEnv({ OMP_FLEET_PORT: "" })).toBeUndefined();
	});

	test("a valid port is returned, a bad one throws", () => {
		expect(fleetPortFromEnv({ OMP_FLEET_PORT: "4800" })).toBe(4800);
		expect(fleetPortFromEnv({ OMP_FLEET_PORT: "0" })).toBe(0);
		for (const bad of ["abc", "-1", "65536", "1.5"]) {
			expect(() => fleetPortFromEnv({ OMP_FLEET_PORT: bad })).toThrow(
				`invalid OMP_FLEET_PORT: ${bad}`,
			);
		}
	});
});

describe("resolveFleetEndpoint", () => {
	test("defaults to loopback on the default port", () => {
		expect(resolveFleetEndpoint({ env: {} })).toEqual({
			baseUrl: `http://127.0.0.1:${DEFAULT_FLEET_PORT}`,
			origin: `http://127.0.0.1:${DEFAULT_FLEET_PORT}`,
			loopback: true,
		});
	});

	test("the port flag beats OMP_FLEET_PORT", () => {
		expect(resolveFleetEndpoint({ port: 4900, env: { OMP_FLEET_PORT: "4800" } }).baseUrl).toBe(
			"http://127.0.0.1:4900",
		);
		expect(resolveFleetEndpoint({ env: { OMP_FLEET_PORT: "4800" } }).baseUrl).toBe(
			"http://127.0.0.1:4800",
		);
	});

	test("--fleet beats OMP_FLEET_URL beats OMP_FLEET_PORT", () => {
		const env = { OMP_FLEET_URL: "http://env.example:1", OMP_FLEET_PORT: "4800" };
		expect(resolveFleetEndpoint({ fleet: "http://flag.example:2", env }).baseUrl).toBe(
			"http://flag.example:2",
		);
		expect(resolveFleetEndpoint({ env }).baseUrl).toBe("http://env.example:1");
	});

	test("--fleet beats --port beats OMP_FLEET_URL", () => {
		const env = { OMP_FLEET_URL: "http://env.example:1" };
		expect(resolveFleetEndpoint({ port: 4900, env }).baseUrl).toBe("http://127.0.0.1:4900");
		expect(resolveFleetEndpoint({ fleet: "http://flag.example:2", port: 4900, env }).baseUrl).toBe(
			"http://flag.example:2",
		);
	});

	test("no token is carried on loopback, even when one is configured", () => {
		const endpoint = resolveFleetEndpoint({
			fleet: "http://localhost:4722",
			token: "t",
			env: { OMP_FLEET_BROWSER_TOKEN: "e" },
		});
		expect(endpoint.loopback).toBe(true);
		expect(endpoint.token).toBeUndefined();
		expect(resolveFleetEndpoint({ fleet: "http://[::1]:4722", token: "t" }).loopback).toBe(true);
	});

	test("off loopback the flag token, else the env token, is carried", () => {
		const env = { OMP_FLEET_BROWSER_TOKEN: "from-env" };
		expect(
			resolveFleetEndpoint({ fleet: "https://omp.example.com", token: "flag", env }).token,
		).toBe("flag");
		const endpoint = resolveFleetEndpoint({ fleet: "https://omp.example.com", env });
		expect(endpoint).toEqual({
			baseUrl: "https://omp.example.com",
			origin: "https://omp.example.com",
			loopback: false,
			token: "from-env",
		});
		expect(
			resolveFleetEndpoint({ fleet: "https://omp.example.com", env: {} }).token,
		).toBeUndefined();
	});

	test("a fleet URL that is not a bare http(s) origin is refused", () => {
		for (const bad of ["not a url", "ftp://x", "http://x/path", "http://x/?q=1"]) {
			expect(() => resolveFleetEndpoint({ fleet: bad, env: {} })).toThrow(/invalid fleet URL/);
		}
	});
});
