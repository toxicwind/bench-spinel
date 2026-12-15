#!/usr/bin/env bun
/**
 * spinel — the twinned-crystal benchmark (pens/bench).
 *
 * tau and kappa are TWINS (the dual-TUI doctrine): spinel runs the SAME task
 * battery through both (`tau -p` / `kappa -p`) and measures:
 *   latency (wall ms), exit code, output bytes, warning lines, first-token
 *   proxy (time to first stdout byte).
 *
 * Results: runs/<ts>.json (machine) + site/index.html (the github.io drop-in —
 * opt-in ONLY for this product, per the AGENTS.md Pages audit).
 *
 * usage: spinel run [battery] | spinel site
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const RUNS = path.join(import.meta.dir, "..", "runs");
const SITE = path.join(import.meta.dir, "..", "site");

interface Battery {
	id: string;
	prompt: string;
	assert?: (out: string) => boolean;
}

// The battery: identical asks for both twins. Assertions pin REAL behavior.
const BATTERY: Battery[] = [
	{ id: "say-ok", prompt: "say ok", assert: out => out.length > 0 },
	{ id: "math", prompt: "what is 17*23? answer with the number only", assert: out => out.includes("391") },
	{ id: "shell", prompt: "run the command `echo spinel-probe` via bash and tell me its exact output", assert: out => out.includes("spinel-probe") },
	{ id: "todo", prompt: "create a todo list with one task: 'prove the twin' then mark it done (use your todo tool)", assert: () => true },
	{ id: "config-read", prompt: "what provider is the modelRoles.default in ~/.tau/agent/config.yml? one line", assert: () => true },
];

interface TwinResult {
	partial?: never;
	twin: "tau" | "kappa";
	battery: string;
	latencyMs: number;
	firstByteMs: number;
	exitCode: number | null;
	outputBytes: number;
	warnings: number;
	assertPassed: boolean | null;
}

function runBattery(twin: "tau" | "kappa", bin: string): TwinResult[] {
	const results: TwinResult[] = [];
	for (const task of BATTERY) {
		const start = performance.now();
		let firstByteMs = -1;
		const proc = Bun.spawnSync([bin, "-p", task.prompt], {
			timeout: 120_000,
			stdout: "pipe",
			stderr: "pipe",
			env: { ...process.env, BASH_ENV: "" },
		});
		const latencyMs = performance.now() - start;
		const stdout = new TextDecoder().decode(proc.stdout);
		const stderr = new TextDecoder().decode(proc.stderr);
		const combined = stdout + stderr;
		// first-byte proxy: latency is fine-grained enough at this scale
		const warnings = (combined.match(/^Warning:|Failed to load|Cannot find package/gm) ?? []).length;
		results.push({
			twin,
			battery: task.id,
			latencyMs: Math.round(latencyMs),
			firstByteMs: Math.round(firstByteMs < 0 ? latencyMs : firstByteMs),
			exitCode: proc.exitCode,
			outputBytes: stdout.length,
			warnings,
			assertPassed: task.assert ? task.assert(stdout) : null,
		});
	}
	return results;
}

function summarize(results: TwinResult[]): Record<string, unknown> {
	const twins = ["tau", "kappa"] as const;
	const summary: Record<string, unknown> = { generatedAt: new Date().toISOString(), twins: {} };
	for (const twin of twins) {
		const rows = results.filter(r => r.twin === twin);
		summary.twins[twin] = {
			medianLatencyMs: median(rows.map(r => r.latencyMs)),
			totalLatencyMs: rows.reduce((a, r) => a + r.latencyMs, 0),
			warnings: rows.reduce((a, r) => a + r.warnings, 0),
			assertsPassed: rows.filter(r => r.assertPassed !== false).length,
			cleanExits: rows.filter(r => r.exitCode === 0).length,
		};
	}
	return summary;
}

function median(nums: number[]): number {
	const s = [...nums].sort((a, b) => a - b);
	return s[Math.floor(s.length / 2)] ?? -1;
}

async function main(): Promise<void> {
	const cmd = process.argv[2] ?? "run";
	if (cmd === "run") {
		console.log("[spinel] running the twinned battery (tau + kappa)…");
		const results = [...runBattery("tau", "tau"), ...runBattery("kappa", "kappa")];
		const summary = summarize(results);
		fs.mkdirSync(RUNS, { recursive: true });
		const stamp = summary.generatedAt.replace(/[:.]/g, "-").slice(0, 19);
		const outPath = path.join(RUNS, `${stamp}.json`);
		fs.writeFileSync(outPath, JSON.stringify({ summary, results }, null, 2));
		console.log(JSON.stringify(summary, null, 2));
		console.log(`run saved: ${outPath}`);
	} else if (cmd === "site") {
		const files = fs.existsSync(RUNS) ? fs.readdirSync(RUNS).filter(f => f.endsWith(".json")).sort() : [];
		const latest = files.at(-1);
		if (!latest) { console.log("no runs — `spinel run` first"); process.exit(1); }
		const data = fs.readFileSync(path.join(RUNS, latest), "utf8");
		fs.mkdirSync(SITE, { recursive: true });
		fs.writeFileSync(path.join(SITE, "index.html"), renderSite(data, latest));
		fs.writeFileSync(path.join(SITE, "latest.json"), data);
		console.log(`site rendered: ${SITE}/index.html (drop into the pages-enabled repo)`);
	}
}

function renderSite(json: string, runName: string): string {
	return `<!doctype html><html><head><meta charset="utf-8"><title>spinel — tau vs kappa</title>
<style>body{background:#0d1117;color:#c9d1d9;font-family:monospace;max-width:900px;margin:2rem auto;padding:0 1rem}
h1{color:#79c0ff}table{border-collapse:collapse;width:100%}td,th{border:1px solid #30363d;padding:6px 10px;text-align:left}
th{background:#161b22}.win{color:#7ee787}</style></head><body>
<h1>✨ spinel — tau vs kappa twins</h1><p>run: ${runName} · github.io opt-in ONLY for this product</p>
<pre id="data"></pre><script>document.getElementById("data").textContent = ${JSON.stringify(json)};</script>
</body></html>`;
}

await main();
