/**
 * The job detail's facts, rendered with solid's SSR runtime: a job whose output the SDK cut names
 * the spill holding the full output as the SDK's jobs sheet does (`local://<id>.log`, SDK 19), and a
 * job without one shows no such fact.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import type { JobDetailDto, JobDto } from "#lib/wire/protocol";
import { JobDetail } from "../../components/jobs/JobDetail";
import { installJsxShim, restoreJsxShim } from "../web.testkit";

beforeEach(() => installJsxShim());
afterAll(() => restoreJsxShim());

const job: JobDto = {
	id: "bg_3",
	type: "bash",
	status: "completed",
	label: "bun test",
	startTime: 1,
	own: true,
};
const render = (detail: JobDetailDto) =>
	renderToString(() => createComponent(JobDetail, { job, detail, now: 2 }));

describe("JobDetail full output", () => {
	test("a cut output names its spill as a local:// file", () => {
		const html = render({
			pids: [],
			exitCode: 0,
			output: "ok",
			outputTruncated: true,
			artifactId: "12",
		});
		expect(html).toContain("full output");
		expect(html).toContain("local://12.log");
		expect(html).not.toContain("artifact");
	});

	test("an output kept whole has no full output fact", () => {
		const html = render({ pids: [], exitCode: 0, output: "ok" });
		expect(html).not.toContain("full output");
		expect(html).not.toContain("local://");
	});
});
