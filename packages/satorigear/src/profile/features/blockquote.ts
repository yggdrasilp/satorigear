import type { Blockquote } from "mdast";
import { type BlockLines, isBlankLine, lineIndentOffset, tabWidthAt } from "../../block/lines.ts";
import { BlockKind } from "../../constants/block.ts";
import { Character } from "../../constants/character.ts";
import { buildBlockChildren } from "../../fragment/block.ts";
import type { SyntaxFeature } from "../types.ts";

function pushBlockQuoteLine(
  source: string,
  lines: BlockLines,
  index: number,
  markerOffset: number,
  quoteLines?: BlockLines,
): BlockLines {
  let offset = markerOffset + 1;
  let prefixColumns = 0;
  const code = source.charCodeAt(offset);
  if (code === Character.Space) {
    offset++;
  }
  else if (code === Character.CharacterTabulation) {
    prefixColumns = tabWidthAt(source, offset) - 1;
    offset++;
  }
  if (quoteLines) {
    quoteLines.pushFrom(lines, index, offset, prefixColumns);
    return quoteLines;
  }
  return lines.child(index, offset, prefixColumns);
}

export const feature: SyntaxFeature = {
  block: {
    builds: [
      {
        token: BlockKind.BlockQuoteOpen,
        build(tokenStart, context) {
          const tokens = context.structure.tokens;
          const close = tokenStart + tokens.nodeLength(tokenStart) - 1;
          const start = context.locator.locationAt(tokens.start(tokenStart));
          const children = buildBlockChildren<Blockquote["children"][number]>(tokenStart, context);
          return {
            type: "blockquote",
            children,
            position: {
              start,
              end: context.locator.locationAt(
                Math.max(tokens.end(close), children.at(-1)?.position?.end.offset ?? 0),
              ),
            },
          };
        },
      },
    ],
    starts: [
      {
        codes: [
          Character.GreaterThanSign,
        ],
        unwrap(source, lines, index, contentOffset) {
          return pushBlockQuoteLine(source, lines, index, contentOffset);
        },
        interrupt() {
          return true;
        },
        start(source, lines, tokens, start, contentOffset, context) {
          // Dispatch on `>` proves the opening marker before this container starts.
          const quoteLines = pushBlockQuoteLine(source, lines, start, contentOffset);
          let index = start + 1;
          for (; index < lines.length; index++) {
            if (!lines.lazy(index)) {
              const markerOffset = lineIndentOffset(source, lines, index);
              if (markerOffset >= 0 && source.charCodeAt(markerOffset) === Character.GreaterThanSign) {
                pushBlockQuoteLine(source, lines, index, markerOffset, quoteLines);
                continue;
              }
              // A recognized content offset already proves that the line is nonblank.
              if (
                markerOffset < 0 && isBlankLine(source, lines, index) ||
                context.startsInterruptingBlock(source, lines, index, markerOffset) ||
                !context.endsWithParagraphLeaf(source, quoteLines, quoteLines.length - 1)
              ) {
                break;
              }
            }
            quoteLines.pushFrom(lines, index, void 0, void 0, true);
          }
          tokens.push(BlockKind.BlockQuoteOpen, contentOffset, contentOffset + 1);
          context.scanBlockLines(source, quoteLines, tokens);
          const end = quoteLines.end(quoteLines.length - 1);
          tokens.push(BlockKind.BlockQuoteClose, end, end);
          return index;
        },
      },
    ],
  },
};
