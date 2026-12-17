import { mkdir, readFile, writeFile, appendFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { EXAMPLE_ROOT } from "../../lib/pipeline.ts";
import type {
  BenchmarkRunReport,
  ExecutableRubric,
  LocalAnnotationRecord,
} from "./types.ts";

export function defaultAnnotationsPath(baseDir: string = EXAMPLE_ROOT): string {
  return resolve(baseDir, "eval/local-annotations.jsonl");
}

export function defaultRubricPath(baseDir: string = EXAMPLE_ROOT): string {
  return resolve(baseDir, "eval/rubric.json");
}

export async function readLocalAnnotations(
  filePath: string = defaultAnnotationsPath(),
): Promise<LocalAnnotationRecord[]> {
  try {
    const raw = await readFile(filePath, "utf8");
    return raw
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as LocalAnnotationRecord);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

export async function appendLocalAnnotation(
  record: LocalAnnotationRecord,
  filePath: string = defaultAnnotationsPath(),
): Promise<LocalAnnotationRecord> {
  await mkdir(dirname(filePath), { recursive: true });
  await appendFile(filePath, `${JSON.stringify(record)}\n`, "utf8");
  return record;
}

export async function readRubric(
  filePath: string = defaultRubricPath(),
): Promise<ExecutableRubric> {
  return JSON.parse(await readFile(filePath, "utf8")) as ExecutableRubric;
}

export async function writeRubric(
  rubric: ExecutableRubric,
  filePath: string = defaultRubricPath(),
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(rubric, null, 2)}\n`, "utf8");
}

export async function writeJsonFile(
  filePath: string,
  value: unknown,
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export async function readRunReport(
  filePath: string,
): Promise<BenchmarkRunReport> {
  return JSON.parse(await readFile(filePath, "utf8")) as BenchmarkRunReport;
}
