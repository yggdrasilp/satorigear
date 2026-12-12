import type { Paragraph } from "mdast";
import {
  type BlockLines,
  lineIndentOffset,
  trimLineWhitespaceEnd,
  trimLineWhitespaceStart,
} from "../../../block/lines.ts";
import { BlockKind } from "../../../constants/block.ts";
import { Character } from "../../../constants/character.ts";
import { buildBlockChildren } from "../../../fragment/block.ts";
import { buildInlineFragment } from "../../../fragment/inline.ts";
import { findPatternEnd } from "../../utils.ts";
import { attributesEnd, parseAttributes } from "../attributes/shared.ts";
import { codeFenceClosingLine } from "../code.ts";
import { createYamlNode } from "../frontmatter.ts";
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
    if (code === Character.ReverseSolidus) {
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
  if (cursor < lineEnd) {
    tokens.push(BlockKind.BlockComponentAttributes, cursor, trimLineWhitespaceEnd(source, cursor, lineEnd));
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
  const headerEnd = findPatternEnd(source, offset, yamlPropsHeader);
  if (headerEnd < 0 || headerEnd !== lines.end(start)) {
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

function emitFencedComponent(
  source: string,
  lines: BlockLines,
  tokens: BlockTokenStream,
  start: number,
  contentOffset: number,
  nameEnd: number,
  fenceSize: number,
  context: BlockScanContext,
): number | undefined {
  const fences = [fenceSize];
  const marks = [0];
  let slots: number[] | undefined;
  let closeIndex = -1;
  let closeOffset = 0;
  for (let index = start + 1; index < lines.length; index++) {
    const offset = lineIndentOffset(source, lines, index);
    if (offset < 0) {
      continue;
    }
    const codeClose = codeFenceClosingLine(source, lines, index, lines.length, offset);
    if (codeClose !== void 0) {
      index = codeClose;
      continue;
    }
    const first = source.charCodeAt(offset);
    if (first === Character.NumberSign) {
      const slotNameEnd = headerNameEnd(source, offset + 1, lines.end(index), false);
      if (slotNameEnd >= 0) {
        slots ??= [];
        slots.push(index, offset, slotNameEnd);
      }
      continue;
    }
    if (first !== Character.Colon) {
      continue;
    }
    const fenceEnd = colonFenceEnd(source, offset);
    const size = fenceEnd - offset;
    if (size < 2) {
      continue;
    }
    const lineEnd = lines.end(index);
    const nameStart = trimLineWhitespaceStart(source, fenceEnd, lineEnd);
    if (nameStart === lineEnd) {
      const match = fences.lastIndexOf(size);
      if (match === 0) {
        closeIndex = index;
        closeOffset = offset;
        break;
      }
      if (match > 0) {
        fences.length = match;
        if (slots) {
          slots.length = marks[match];
        }
        marks.length = match;
      }
    }
    else if (headerNameEnd(source, nameStart, lineEnd, true) >= 0) {
      fences.push(size);
      marks.push(slots?.length ?? 0);
    }
  }
  if (closeIndex < 0) {
    context.retainLookahead(lines.next(lines.length - 1));
    return;
  }

  emitHeader(source, tokens, BlockKind.BlockComponentOpen, contentOffset, nameEnd, lines.end(start));
  const bodyStart = start + 1;
  let segmentStart = yamlPropsEnd(source, lines, bodyStart, closeIndex);
  if (segmentStart > bodyStart) {
    tokens.push(BlockKind.DirectNode, lines.start(bodyStart), lines.end(segmentStart - 1), {
      node: createYamlNode(source, lines, bodyStart, segmentStart),
    });
  }
  let inSlot = false;
  if (slots) {
    for (let i = 0; i < slots.length; i += 3) {
      const line = slots[i];
      if (line < segmentStart) {
        continue;
      }
      const offset = slots[i + 1];
      if (line > segmentStart) {
        context.scanBlockLines(source, lines.view(segmentStart, line), tokens);
      }
      if (inSlot) {
        tokens.push(BlockKind.BlockComponentSlotClose, offset, offset);
      }
      emitHeader(source, tokens, BlockKind.BlockComponentSlotOpen, offset, slots[i + 2], lines.end(line));
      segmentStart = line + 1;
      inSlot = true;
    }
  }
  if (segmentStart < closeIndex) {
    context.scanBlockLines(source, lines.view(segmentStart, closeIndex), tokens);
  }
  if (inSlot) {
    tokens.push(BlockKind.BlockComponentSlotClose, closeOffset, closeOffset);
  }
  tokens.push(BlockKind.BlockComponentClose, closeOffset, lines.end(closeIndex));
  return closeIndex + 1;
}

export const blockBuilds: BlockFeature["builds"] = [
  {
    token: BlockKind.BlockComponentLabelOpen,
    build(tokenStart, context): Paragraph {
      const tokens = context.structure.tokens;
      const start = context.locator.locationAt(tokens.start(tokenStart));
      return {
        type: "paragraph",
        children: buildInlineFragment(tokenStart, context).children,
        position: {
          start,
          end: context.locator.locationAt(tokens.end(tokenStart)),
        },
      };
    },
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
      return emitFencedComponent(source, lines, tokens, start, contentOffset, nameEnd, fenceSize, context);
    },
  },
];
