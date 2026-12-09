import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { type BenchmarkCorpus, load } from "../test/benchmark/helpers/corpus.ts";
import { createCommonmarkEngines, createFeatureEngines } from "../test/benchmark/helpers/engines.ts";
import { corpusLabel } from "../test/benchmark/helpers/utils.ts";

const engines = ["satorigear", "satteri", "remark"] as const;
const forwarded = ["satorigear", "satteri"] as const;
const backwarded = forwarded.toReversed();
const paired = [forwarded, backwarded, backwarded, forwarded];
const rounds = paired.length;
const maximumRelativeSpread = 0.03;

const warmupMs = 600;
const settleMs = 300;
const measureMs = 300;
const minimumWarmupIterations = 3;
const minimumMeasureIterations = 3;

type Engine = typeof engines[number];
type BenchmarkRound = ReadonlyMap<string, number>;

const self = fileURLToPath(import.meta.url);
const root = join(import.meta.dirname, "..");
const readmePath = join(root, "README.md");
const corpora = load();
const engineNames: Record<Engine, string> = {
  remark: "Remark",
  satorigear: "SatoriGear",
  satteri: "Sätteri",
};

function runFor(fn: () => unknown, budgetMs: number, minIterations: number): void {
  const start = performance.now();
  let count = 0;
  while (count < minIterations || performance.now() - start < budgetMs) {
    if (!fn()) {
      throw new Error("Benchmark returned an empty result");
    }
    count++;
  }
}

function sample(fn: () => unknown, budgetMs: number, minIterations: number): number {
  const start = performance.now();
  let count = 0;
  let maxIteration = 0;
  while (
    count < minIterations ||
    budgetMs - (performance.now() - start) > Math.max(1, maxIteration * 1.5)
  ) {
    const iterationStart = performance.now();
    if (!fn()) {
      throw new Error("Benchmark returned an empty result");
    }
    maxIteration = Math.max(maxIteration, performance.now() - iterationStart);
    count++;
  }
  return (performance.now() - start) * 1_000_000 / count;
}

function drain(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

async function measureWorker(corpusId: string, engineName: Engine): Promise<number> {
  if (!globalThis.gc) {
    throw new Error("Worker must run with --expose-gc");
  }
  const corpus = corpora.find((item) => item.id === corpusId);
  if (!corpus) {
    throw new Error(`Unknown corpus: ${corpusId}`);
  }
  const available = corpus.profile === "commonmark"
    ? createCommonmarkEngines()
    : createFeatureEngines();
  const engine = available.find((item) => item.name === engineName);
  if (!engine) {
    throw new Error(`Unknown engine ${engineName} for profile ${corpus.profile}`);
  }
  const run = (): unknown => {
    let last: unknown;
    for (const source of corpus.documents) {
      last = engine.parse(source);
    }
    return last;
  };

  globalThis.gc();
  runFor(run, warmupMs, minimumWarmupIterations);
  globalThis.gc();
  await drain();
  runFor(run, settleMs, 2);
  await drain();
  return sample(run, measureMs, minimumMeasureIterations);
}

function runWorker(corpus: BenchmarkCorpus, engine: Engine): number {
  const result = spawnSync(process.execPath, ["--expose-gc", self, "--worker", corpus.id, engine], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.stderr.write(result.stderr);
    throw new Error(`worker (${corpus.id}, ${engine}) exited with status ${result.status}`);
  }
  const ns = Number(result.stdout.trim());
  if (!Number.isFinite(ns) || ns <= 0) {
    throw new Error(`Invalid measurement for ${corpus.id} (${engine}): ${result.stdout}`);
  }
  return ns;
}

function median(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length / 2;
  return (sorted[middle - 1] + sorted[middle]) / 2;
}

function resultKey(engine: Engine, corpus: BenchmarkCorpus): string {
  return `${engine}:${corpus.id}`;
}

function benchmarkResult(
  roundResults: readonly BenchmarkRound[],
  corpus: BenchmarkCorpus,
  engine: Engine,
): { relativeTime: number; spread: number; time: number } | undefined {
  const key = resultKey(engine, corpus);
  const baselineKey = resultKey("satorigear", corpus);
  const baselineTimes: number[] = [];
  const relativeTimes: number[] = [];
  const times: number[] = [];
  for (const round of roundResults) {
    const time = round.get(key);
    const baseline = round.get(baselineKey);
    if (time === void 0 || baseline === void 0) {
      return;
    }
    baselineTimes.push(baseline);
    relativeTimes.push(time / baseline);
    times.push(time);
  }
  const sortedRelativeTimes = relativeTimes.toSorted((a, b) => a - b);
  const middle = sortedRelativeTimes.length / 2;
  const spread = sortedRelativeTimes[middle] / sortedRelativeTimes[middle - 1] - 1;
  if (spread > maximumRelativeSpread) {
    throw new Error(`${engine} (${corpus.id}): ${(spread * 100).toFixed(1)}% central relative spread`);
  }
  const time = median(times);
  return {
    relativeTime: time / median(baselineTimes),
    spread,
    time,
  };
}

function formatTime(nanoseconds: number): string {
  const [value, unit] = nanoseconds < 1_000
    ? [nanoseconds, "ns"]
    : nanoseconds < 1_000_000
      ? [nanoseconds / 1_000, "µs"]
      : nanoseconds < 1_000_000_000
        ? [nanoseconds / 1_000_000, "ms"]
        : [nanoseconds / 1_000_000_000, "s"];
  const digits = value < 10 ? 2 : value < 100 ? 1 : 0;
  return `${value.toFixed(digits)} ${unit}`;
}

function formatRelativeSpeed(relativeTime: number): string {
  if (relativeTime === 1) {
    return "baseline";
  }
  return relativeTime < 1
    ? `↑ ${(1 / relativeTime).toFixed(2)}×`
    : `↓ ${relativeTime.toFixed(2)}×`;
}

function formatThroughput(bytes: number, nanoseconds: number): string {
  const throughput = bytes * 1_000_000_000 / nanoseconds / (1024 * 1024);
  const digits = throughput < 10 ? 2 : throughput < 100 ? 1 : 0;
  return `${throughput.toFixed(digits)} MiB/s`;
}

function renderCorpus(rounds: readonly BenchmarkRound[], corpus: BenchmarkCorpus): string {
  const lines = [
    `#### ${corpusLabel(corpus)}`,
    "",
    "| Engine | Mean time | vs. SatoriGear | Throughput |",
    "| --- | ---: | ---: | ---: |",
  ];
  for (const engine of engines) {
    const result = benchmarkResult(rounds, corpus, engine);
    if (!result) {
      continue;
    }
    const engineName = engine === "satorigear" ? `**${engineNames[engine]}**` : engineNames[engine];
    console.log(
      `  ${corpus.id} | ${engine.padEnd(10)} | ${formatTime(result.time).padStart(8)} | spread ${(result.spread * 100).toFixed(2)}%`,
    );
    lines.push(
      `| ${engineName} | ${formatTime(result.time)} | ${formatRelativeSpeed(result.relativeTime)} | ${formatThroughput(corpus.bytes, result.time)} |`,
    );
  }
  if (lines.length === 4) {
    throw new Error(`Missing benchmark results for ${corpus.name}`);
  }
  return lines.join("\n");
}

function renderProfile(rounds: readonly BenchmarkRound[], profile: BenchmarkCorpus["profile"]): string {
  return corpora
    .filter((corpus) => corpus.profile === profile)
    .map((corpus) => renderCorpus(rounds, corpus))
    .join("\n\n");
}

function section(rounds: readonly BenchmarkRound[]): string {
  return [
    "### CommonMark",
    "",
    renderProfile(rounds, "commonmark"),
    "",
    "### Built-in features",
    "",
    renderProfile(rounds, "features"),
  ].join("\n");
}

function replaceSection(source: string, name: string, content: string): string {
  const start = `<!-- benchmark:start ${name} -->`;
  const end = `<!-- benchmark:end -->`;
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  if (startIndex < 0 || endIndex < 0) {
    throw new Error(`README is missing the ${JSON.stringify(name)} benchmark markers`);
  }
  return `${source.slice(0, startIndex + start.length)}\n\n${content}\n\n${source.slice(endIndex)}`;
}

if (process.argv[2] === "--worker") {
  const [, , , corpusId, engineName] = process.argv;
  const ns = await measureWorker(corpusId, engineName as Engine);
  process.stdout.write(`${ns}\n`);
}
else {
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const times = Array.from({ length: rounds }, () => new Map<string, number>());

  for (const corpus of corpora) {
    console.log(`Benchmarking ${corpus.id}`);
    for (const [round, order] of paired.entries()) {
      console.log(`  paired round ${round + 1}/${rounds}`);
      for (const engine of order) {
        times[round].set(resultKey(engine, corpus), runWorker(corpus, engine));
      }
    }
  }
  // Keep slower reference engines outside the compared engines' thermal chain.
  for (const corpus of corpora.filter((item) => item.profile === "commonmark")) {
    console.log(`Benchmarking ${corpus.id} (remark)`);
    for (let round = 0; round < rounds; round++) {
      console.log(`  remark round ${round + 1}/${rounds}`);
      times[round].set(resultKey("remark", corpus), runWorker(corpus, "remark"));
    }
  }

  const cpu = cpus()[0]?.model.trim() ?? "unknown CPU";
  const arch = `${process.arch}-${process.platform}`;
  let readme = readFileSync(readmePath, "utf8");
  readme = replaceSection(
    readme,
    "environment",
    `> Median of ${rounds} isolated mean-time runs at commit [\`${commit.slice(0, 7)}\`](https://github.com/yggdrasilp/satorigear/commit/${commit}) on ${cpu}, node ${process.versions.node}, ${arch}.\n` +
    `> SatoriGear and Sätteri run in paired AB/BA order; comparisons are normalized to SatoriGear (↑ faster, ↓ slower). Lower time and higher throughput are better.`,
  );
  readme = replaceSection(readme, "parse", section(times));
  writeFileSync(readmePath, readme);
}
