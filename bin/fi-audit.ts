#!/usr/bin/env bun
/**
 * fi-audit — freeinference reasoning-wiring benchmark (pens/bench/products/spinel).
 *
 * Verifies whether kappa actually wires reasoning for each freeinference model.
 * The Pens anomaly: `kappa run -m freeinference/deepseek-v4-flash --variant high
 * --thinking` returns reasoning=0 tokens — the flags are accepted but the reasoning
 * capability is not declared in the catalog, so no reasoning param reaches the wire.
 *
 * Each model is exercised through the REAL kappa CLI (`kappa run --format json`)
 * twice: plain, and with `--variant high --thinking`. Reasoning is "wired" iff the
 * step_finish metrics report reasoning tokens > 0. Full untruncated output is
 * printed and persisted to runs/<ts>-fi-audit.json.
 *
 * usage: bun fi-audit.ts [all|glm|deepseek|qwen|minimax]   (default: all)
 */
import * as fs from "node:fs";
import * as path from "node:path";

const RUNS = path.join(import.meta.dir, "..", "runs");

const W = 80;
const rule = (c = "─") => c.repeat(W);
const box = (t: string) => console.log(`\n╭${rule()}╮\n│ ${t.padEnd(W - 2)}│\n╰${rule()}╯`);
const row = (l: string, r: string) => console.log(`│ ${l.padEnd(46)}│ ${r.padEnd(30)}│`);
const ts = () => new Date().toISOString().slice(11, 23);
const log = (m: string) => console.log(`  ${ts()} │ ${m}`);

interface RunResult {
	name: string;
	model: string;
	args: string;
	reasoningTokens: number;
	outputTokens: number;
	inputTokens: number;
	elapsedMs: number;
	content: string;
	finish: string;
	error?: string;
	raw: string;
}

async function runKappa(name: string, model: string, args: string[]): Promise<RunResult> {
	const t0 = performance.now();
	log(`▶ ${name}  kappa run -m ${model} ${args.join(" ")}`);
	const r: RunResult = {
		name, model, args: args.join(" "), reasoningTokens: 0, outputTokens: 0, inputTokens: 0,
		elapsedMs: 0, content: "", finish: "", raw: "",
	};
	try {
		const proc = Bun.spawn(["kappa", "run", `Reply with exactly: OK-${name}`, "-m", model, "--format", "json", ...args], {
			stdout: "pipe",
			stderr: "pipe",
			env: { ...process.env, FREEINFERENCE_API_KEY: (await Bun.file("/home/toxic/.tau/freeinference.key").text()).trim() },
		});
		const out = await new Response(proc.stdout).text();
		const err = await new Response(proc.stderr).text();
		r.raw = out;
		for (const line of out.split("\n")) {
			if (!line.trim()) continue;
			try {
				const e = JSON.parse(line);
				if (e.type === "error") r.error = e.error?.data?.message ?? JSON.stringify(e.error);
				if (e.type === "text") r.content += e.part?.text ?? "";
				if (e.type === "step_finish") {
					const m = e.metrics?.tokens ?? {};
					r.reasoningTokens = m.reasoning ?? 0;
					r.outputTokens = m.output ?? 0;
					r.inputTokens = m.input ?? 0;
					r.elapsedMs = e.time?.elapsed ?? Math.round(performance.now() - t0);
					r.finish = e.part?.reason ?? "";
				}
			} catch {}
		}
		if (err && !r.error) {
			r.error = err.split("\n").filter((l) => l && !l.includes("NO_COLOR") && !l.includes("FORCE_COLOR")).slice(-2).join(" ");
		}
	} catch (e: any) {
		r.error = String(e?.message ?? e);
	}
	r.elapsedMs = r.elapsedMs || Math.round(performance.now() - t0);
	return r;
}

const verdict = (ok: boolean, what: string) => {
	const lines = what.replace(/(.{76})/g, "$1\n  ");
	console.log(`\n  ${ok ? "✅ PASS" : "❌ FAIL"}\n  ┌${rule()}┐\n  │ ${lines}\n  └${rule()}┘`);
};

const table = (rs: RunResult[]) => {
	console.log(`\n  ┌${"─".repeat(46)}┬${"─".repeat(30)}┐`);
	row("model", "reasoning / output / elapsed");
	console.log(`  ├${"─".repeat(46)}┼${"─".repeat(30)}┤`);
	for (const r of rs) {
		row(r.model, r.error ? "ERROR" : `${r.reasoningTokens} / ${r.outputTokens} / ${r.elapsedMs}ms`);
		if (r.error) row("  ↳ error", r.error.slice(0, 28));
		else {
			row("  ↳ content", `"${r.content.slice(0, 26)}"`);
			row("  ↳ finish", r.finish);
		}
	}
	console.log(`  └${"─".repeat(46)}┴${"─".repeat(30)}┘`);
};

const which = process.argv[2] ?? "all";
const all: RunResult[] = [];

async function suite(label: string, models: Array<[string, string[]]>) {
	box(label);
	const rs = await Promise.all(models.map(([name, args]) => runKappa(name.split("/").pop()!, name, args)));
	all.push(...rs);
	table(rs);
	for (const r of rs) if (r.raw) { console.log(`\n  ── raw ${r.name} (untruncated) ──`); console.log(r.raw.slice(0, 2000)); }
	const wired = rs.filter((r) => r.reasoningTokens > 0);
	verdict(wired.length > 0, `${label}: ${wired.length}/${rs.length} runs produced reasoning tokens`);
}

if (which === "all" || which === "glm") {
	await suite("glm-5.3-flash", [
		["freeinference/glm-5.3-flash", []],
		["freeinference/glm-5.3-flash", ["--variant", "high", "--thinking"]],
	]);
}
if (which === "all" || which === "deepseek") {
	await suite("deepseek-v4-flash (the reported bug)", [
		["freeinference/deepseek-v4-flash", []],
		["freeinference/deepseek-v4-flash", ["--variant", "high", "--thinking"]],
	]);
}
if (which === "all" || which === "qwen") {
	await suite("qwen3.6-35b", [
		["freeinference/qwen3.6-35b", []],
		["freeinference/qwen3.6-35b", ["--variant", "high", "--thinking"]],
	]);
}
if (which === "all" || which === "minimax") {
	await suite("minimax-m3 (expect 404 — not served)", [["freeinference/minimax-m3", []]]);
}

// persist
fs.mkdirSync(RUNS, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const outPath = path.join(RUNS, `${stamp}-fi-audit.json`);
fs.writeFileSync(outPath, JSON.stringify({ generatedAt: new Date().toISOString(), results: all }, null, 2));
console.log(`\n  saved: ${outPath}`);
console.log(`\n${"═".repeat(W)}\n`);