import { fromMarkdown } from "mdast-util-from-markdown";
import { createDocumentParser } from "satorigear";
import { markdownToMdast, type TreeOptions } from "satteri";

export interface Engine {
  name: string;
  parse: (source: string) => unknown;
}

function selectEngines(engines: readonly Engine[]): readonly Engine[] {
  const selected = process.env.BENCHMARK_ENGINE;
  return selected === void 0
    ? engines
    : engines.filter((engine) => engine.name === selected);
}

export function createCommonmarkEngines(): readonly Engine[] {
  const satorigear = createDocumentParser();
  const satteriOptions: TreeOptions = {
    features: {
      frontmatter: false,
      gfm: false,
    },
  } as const;
  return selectEngines([
    { name: "satorigear", parse: satorigear.parse },
    { name: "satteri", parse: (source) => markdownToMdast(source, satteriOptions) },
    { name: "remark", parse: fromMarkdown },
  ]);
}

export function createFeatureEngines(): readonly Engine[] {
  const satorigear = createDocumentParser({
    features: {
      autolinkLiteral: true,
      footnote: true,
      frontmatter: true,
      math: true,
      strikethrough: true,
      table: true,
      taskList: true,
    },
  });
  const satteriOptions: TreeOptions = {
    features: {
      frontmatter: true,
      gfm: true,
      math: true,
    },
  } as const;
  return selectEngines([
    { name: "satorigear", parse: satorigear.parse },
    { name: "satteri", parse: (source) => markdownToMdast(source, satteriOptions) },
  ]);
}
