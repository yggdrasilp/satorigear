import type { Yaml } from "mdast";
import { type BlockLines, trimLineWhitespaceStart } from "../../block/lines.ts";
import type { SyntaxFeature } from "../types.ts";

export type FrontmatterMarker = "+" | "-";

export interface FrontmatterOptions {
  marker: FrontmatterMarker;
}

function frontmatterFenceAt(source: string, lines: BlockLines, index: number, marker: number): boolean {
  const start = lines.start(index);
  if (
    source.charCodeAt(start) !== marker ||
    source.charCodeAt(start + 1) !== marker ||
    source.charCodeAt(start + 2) !== marker
  ) {
    return false;
  }
  const end = lines.end(index);
  return trimLineWhitespaceStart(source, start + 3, end) === end;
}

export function createYamlNode(source: string, lines: BlockLines, start: number, end: number): Yaml {
  return {
    type: "yaml",
    value: lines.text(source, start + 1, end - 1),
    position: void 0,
  };
}

export function feature(marker: FrontmatterMarker): SyntaxFeature {
  const code = marker.charCodeAt(0);
  return {
    block: {
      starts: [
        {
          codes: [code],
          start(source, lines, tokens, start, contentOffset, context) {
            if (lines.start(start) !== 0 || !frontmatterFenceAt(source, lines, start, code)) {
              return;
            }
            for (let end = start + 1; end < lines.length; end++) {
              if (frontmatterFenceAt(source, lines, end, code)) {
                return {
                  node: createYamlNode(source, lines, start, end + 1),
                  nextLine: end + 1,
                  start: lines.start(start),
                  end: lines.end(end),
                };
              }
            }
            // A closing fence appended after this failed probe can reinterpret the document from offset 0.
            context.retainLookahead(lines.next(lines.length - 1));
          },
        },
      ],
    },
  };
}
