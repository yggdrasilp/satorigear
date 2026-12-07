import type { Paragraph } from "mdast";
import {
  type BlockLines,
  lineIndentOffset,
  trimLineWhitespaceEnd,
  trimLineWhitespaceStart,
} from "../../../block/lines.ts";
import { BlockKind } from "../../../constants/block.ts";
import { Character } from "../../../constants/character.ts";
import { type BlockNodeBuilder, buildBlockChildren } from "../../../fragment/block.ts";
import { buildInlineFragment } from "../../../fragment/inline.ts";
import { attributesEnd, parseAttributes } from "../attributes/shared.ts";
import { codeFenceClosingLine } from "../code.ts";
import { appendYamlBlock, buildYamlBlock } from "../frontmatter.ts";
import { componentNameEnd, normalizeComponentName } from "./shared.ts";
import type { BlockFeature } from "../../../block/profile.ts";
import type { BlockScanContext } from "../../../block/scanner.ts";
import type { BlockTokenStream } from "../../../block/tokens.ts";

const yamlPropsHeader = /---|(?:```|~~~)ya?ml \[props\]/y;

function colonFenceEnd(source: string, offset: number): number {
  let end = offset;
  while (source.charCodeAt(end) === Character.Colon) {
    end++;
  }
  return end;
}

function closingBracket(source: string, start: number, limit: number): number | undefined {
  let depth = 0;
  for (let offset = start + 1; offset < limit; offset++) {
    const code = source.charCodeAt(offset);
    if (code === Character.ReverseSolidus && offset + 1 < limit) {
      offset++;
    }
    else if (code === Character.LeftSquareBracket) {
      depth++;
    }
    else if (code === Character.RightSquareBracket) {
      if (depth === 0) {
        return offset;
      }
      depth--;
    }
  }
}

function headerNameEnd(source: string, nameStart: number, lineEnd: number, allowLabel: boolean): number {
  const nameEnd = componentNameEnd(source, nameStart, true);
  if (nameEnd === void 0) {
    return -1;
  }
  let offset = trimLineWhitespaceStart(source, nameEnd, lineEnd);
  if (allowLabel && source.charCodeAt(offset) === Character.LeftSquareBracket) {
    const close = closingBracket(source, offset, lineEnd);
    if (close === void 0) {
      return -1;
    }
    offset = trimLineWhitespaceStart(source, close + 1, lineEnd);
  }
  if (offset < lineEnd) {
    const end = attributesEnd(source, offset, lineEnd);
    if (end === void 0 || trimLineWhitespaceStart(source, end, lineEnd) !== lineEnd) {
      return -1;
    }
  }
  return nameEnd;
}

function openingNameEnd(source: string, lineEnd: number, offset: number, fenceEnd: number): number {
  const nameStart = fenceEnd - offset >= 2 ? trimLineWhitespaceStart(source, fenceEnd, lineEnd) : fenceEnd;
  return headerNameEnd(source, nameStart, lineEnd, true);
}

function emitHeader(
  source: string,
  tokens: BlockTokenStream,
  kind: BlockKind,
  offset: number,
  nameEnd: number,
  lineEnd: number,
): void {
  tokens.push(kind, offset, nameEnd);
  let cursor = trimLineWhitespaceStart(source, nameEnd, lineEnd);
  if (kind === BlockKind.BlockComponentOpen && source.charCodeAt(cursor) === Character.LeftSquareBracket) {
    const close = closingBracket(source, cursor, lineEnd)!;
    tokens.pushInlineFrame(BlockKind.BlockComponentLabelOpen, cursor, close + 1, cursor + 1, close);
    cursor = trimLineWhitespaceStart(source, close + 1, lineEnd);
  }
  const end = trimLineWhitespaceEnd(source, cursor, lineEnd);
  if (cursor < end) {
    tokens.push(BlockKind.BlockComponentAttributes, cursor, end);
  }
}

function yamlPropsEnd(source: string, lines: BlockLines, start: number, end: number): number {
  if (start >= end) {
    return start;
  }
  const offset = lineIndentOffset(source, lines, start);
  const code = offset >= 0 ? source.charCodeAt(offset) : 0;
  if (code !== Character.HyphenMinus && code !== Character.GraveAccent && code !== Character.Tilde) {
    return start;
  }
  yamlPropsHeader.lastIndex = offset;
  if (!yamlPropsHeader.test(source) || yamlPropsHeader.lastIndex !== lines.end(start)) {
    return start;
  }
  const marker = code === Character.HyphenMinus ? "---" : code === Character.GraveAccent ? "```" : "~~~";
  for (let index = start + 1; index < end; index++) {
    const lineEnd = lines.end(index);
    if (source.endsWith(marker, lineEnd) && lineIndentOffset(source, lines, index) === lineEnd - marker.length) {
      return index + 1;
    }
  }
  return start;
}

function closingFenceLine(source: string, lines: BlockLines, start: number, end: number, fenceSize: number): number {
  let depth = 0;
  for (let index = start + 1; index < end; index++) {
    const offset = lineIndentOffset(source, lines, index);
    if (offset < 0) {
      continue;
    }
    const codeClose = codeFenceClosingLine(source, lines, index, end, offset);
    if (codeClose !== void 0) {
      index = codeClose;
      continue;
    }
    const lineEnd = lines.end(index);
    const fenceEnd = offset + fenceSize;
    if (
      fenceEnd > lineEnd ||
      source.charCodeAt(offset) !== Character.Colon ||
      source.charCodeAt(fenceEnd - 1) !== Character.Colon ||
      fenceEnd < lineEnd && source.charCodeAt(fenceEnd) === Character.Colon ||
      colonFenceEnd(source, offset) < fenceEnd
    ) {
      continue;
    }
    const nameStart = trimLineWhitespaceStart(source, fenceEnd, lineEnd);
    if (nameStart === lineEnd) {
      if (depth === 0) {
        return index;
      }
      depth--;
    }
    else if (headerNameEnd(source, nameStart, lineEnd, true) >= 0) {
      depth++;
    }
  }
  return -1;
}

function emitComponentBody(
  source: string,
  lines: BlockLines,
  tokens: BlockTokenStream,
  start: number,
  end: number,
  closeOffset: number,
  context: BlockScanContext,
): void {
  let segmentStart = yamlPropsEnd(source, lines, start, end);
  if (segmentStart > start) {
    appendYamlBlock(source, lines, tokens, BlockKind.BlockComponentYamlProps, start, segmentStart);
  }
  let inSlot = false;
  for (let index = segmentStart; index < end; index++) {
    const offset = lineIndentOffset(source, lines, index);
    if (offset < 0) {
      continue;
    }
    const codeClose = codeFenceClosingLine(source, lines, index, end, offset);
    if (codeClose !== void 0) {
      index = codeClose;
      continue;
    }
    const first = source.charCodeAt(offset);
    if (first === Character.NumberSign) {
      const lineEnd = lines.end(index);
      const nameEnd = headerNameEnd(source, offset + 1, lineEnd, false);
      if (nameEnd >= 0) {
        if (index > segmentStart) {
          context.scanBlockLines(source, lines.view(segmentStart, index), tokens);
        }
        if (inSlot) {
          tokens.push(BlockKind.BlockComponentSlotClose, offset, offset);
        }
        emitHeader(source, tokens, BlockKind.BlockComponentSlotOpen, offset, nameEnd, lineEnd);
        segmentStart = index + 1;
        inSlot = true;
      }
      continue;
    }
    if (first === Character.Colon) {
      const fenceEnd = colonFenceEnd(source, offset);
      const fenceSize = fenceEnd - offset;
      if (fenceSize >= 2 && openingNameEnd(source, lines.end(index), offset, fenceEnd) >= 0) {
        const nestedClose = closingFenceLine(source, lines, index, end, fenceSize);
        if (nestedClose >= 0) {
          index = nestedClose;
        }
      }
    }
  }
  if (segmentStart < end) {
    context.scanBlockLines(source, lines.view(segmentStart, end), tokens);
  }
  if (inSlot) {
    tokens.push(BlockKind.BlockComponentSlotClose, closeOffset, closeOffset);
  }
}

const buildBlockLabel: BlockNodeBuilder<Paragraph> = (tokenStart, context) => {
  const tokens = context.structure.tokens;
  const start = context.locator.locationAt(tokens.start(tokenStart));
  const children = buildInlineFragment(tokenStart, context).children;
  return {
    type: "paragraph",
    children,
    position: {
      start,
      end: context.locator.locationAt(tokens.end(tokenStart)),
    },
  };
};

export const blockBuilds: BlockFeature["builds"] = [
  {
    token: BlockKind.BlockComponentLabelOpen,
    build: buildBlockLabel,
  },
  {
    // The YAML props fence becomes a child yaml node, matching frontmatter's shape;
    // interpreting the mapping itself is the consumer's job.
    token: BlockKind.BlockComponentYamlProps,
    build: buildYamlBlock,
  },
  {
    token: [
      BlockKind.BlockComponentOpen,
      BlockKind.BlockComponentSlotOpen,
    ],
    build(tokenStart, context) {
      const tokens = context.structure.tokens;
      const isSlot = tokens.kind(tokenStart) === BlockKind.BlockComponentSlotOpen;
      const close = tokenStart + tokens.nodeLength(tokenStart) - 1;
      // Component header fields are emitted in this fixed order before any body syntax.
      let headerToken = tokenStart + 1;
      if (tokens.kind(headerToken) === BlockKind.BlockComponentLabelOpen) {
        headerToken += tokens.nodeLength(headerToken);
      }
      const attributes = tokens.kind(headerToken) === BlockKind.BlockComponentAttributes
        ? parseAttributes(context.source, tokens.start(headerToken))
        : {};
      const tokenOffset = tokens.start(tokenStart);
      const nameEnd = tokens.end(tokenStart);
      const nameStart = isSlot
        ? tokenOffset + 1
        : trimLineWhitespaceStart(context.source, context.source.lastIndexOf(":", nameEnd) + 1, nameEnd);
      const name = normalizeComponentName(context.source.slice(nameStart, nameEnd));
      if (isSlot) {
        attributes.name = name;
      }
      const start = context.locator.locationAt(tokenOffset);
      const children = buildBlockChildren(tokenStart, context);
      return {
        type: "blockComponent",
        name: isSlot ? "template" : name,
        attributes,
        children,
        position: {
          start,
          end: context.locator.locationAt(tokens.end(close)),
        },
      };
    },
  },
];

export const blockStarts: BlockFeature["starts"] = [
  {
    codes: [
      Character.Colon,
    ],
    interrupt(source, lines, index, contentOffset) {
      const fenceEnd = colonFenceEnd(source, contentOffset);
      return openingNameEnd(source, lines.end(index), contentOffset, fenceEnd) >= 0;
    },
    start(source, lines, tokens, start, contentOffset, context) {
      const fenceEnd = colonFenceEnd(source, contentOffset);
      const lineEnd = lines.end(start);
      const nameEnd = openingNameEnd(source, lineEnd, contentOffset, fenceEnd);
      if (nameEnd < 0) {
        return;
      }
      const fenceSize = fenceEnd - contentOffset;
      if (fenceSize === 1) {
        emitHeader(source, tokens, BlockKind.BlockComponentOpen, contentOffset, nameEnd, lineEnd);
        tokens.push(BlockKind.BlockComponentClose, lineEnd, lineEnd);
        return start + 1;
      }
      const closeIndex = closingFenceLine(source, lines, start, lines.length, fenceSize);
      if (closeIndex < 0) {
        context.retainLookahead(lines.next(lines.length - 1));
        return;
      }
      const closeOffset = lineIndentOffset(source, lines, closeIndex);
      emitHeader(source, tokens, BlockKind.BlockComponentOpen, contentOffset, nameEnd, lineEnd);
      emitComponentBody(source, lines, tokens, start + 1, closeIndex, closeOffset, context);
      tokens.push(BlockKind.BlockComponentClose, closeOffset, lines.end(closeIndex));
      return closeIndex + 1;
    },
  },
];
