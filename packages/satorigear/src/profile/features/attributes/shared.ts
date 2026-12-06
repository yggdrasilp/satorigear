import { trimLineWhitespaceStart } from "../../../block/lines.ts";
import { Character } from "../../../constants/character.ts";
import { isAsciiDigit, isAsciiLetter, isSpaceTabOrLineEnding } from "../../utils.ts";
import type { Attributes, AttributeValue } from "./types.ts";

function closingBracket(code: number): number {
  switch (code) {
    case Character.LeftSquareBracket: return Character.RightSquareBracket;
    case Character.LeftCurlyBracket: return Character.RightCurlyBracket;
    case Character.LeftParenthesis: return Character.RightParenthesis;
    default: return 0;
  }
}

function assignAttribute(attributes: Attributes, name: string, value: AttributeValue): void {
  if (name === "class" && typeof value === "string" && typeof attributes.class === "string") {
    attributes.class += ` ${value}`;
  }
  else {
    attributes[name] = value;
  }
}

function scanUntil(source: string, offset: number, limit: number, shorthand: boolean): number {
  while (offset < limit) {
    const code = source.charCodeAt(offset);
    if (
      isSpaceTabOrLineEnding(code) ||
      code === Character.RightCurlyBracket ||
      shorthand && (code === Character.NumberSign || code === Character.FullStop)
    ) {
      break;
    }
    offset += code === Character.ReverseSolidus && offset + 1 < limit ? 2 : 1;
  }
  return offset;
}

function scanQuoted(source: string, offset: number, limit: number): number {
  const quote = source.charCodeAt(offset++);
  while (offset < limit) {
    const code = source.charCodeAt(offset);
    if (code === quote) {
      return offset + 1;
    }
    if (code === Character.LineFeed || code === Character.CarriageReturn) {
      break;
    }
    offset += code === Character.ReverseSolidus && offset + 1 < limit ? 2 : 1;
  }
  return -1;
}

function scanBracketed(source: string, offset: number, limit: number): number {
  const stack = [closingBracket(source.charCodeAt(offset++))];
  while (offset < limit) {
    const code = source.charCodeAt(offset);
    if (code === Character.LineFeed || code === Character.CarriageReturn) {
      break;
    }
    if (code === Character.ReverseSolidus && offset + 1 < limit) {
      offset += 2;
      continue;
    }
    if (
      code === Character.QuotationMark ||
      code === Character.Apostrophe ||
      code === Character.GraveAccent
    ) {
      offset = scanQuoted(source, offset, limit);
      if (offset < 0) {
        break;
      }
      continue;
    }
    const nested = closingBracket(code);
    if (nested) {
      stack.push(nested);
    }
    else if (code === stack.at(-1)) {
      stack.pop();
      if (stack.length === 0) {
        return offset + 1;
      }
    }
    offset++;
  }
  return -1;
}

function scanAttributes(
  source: string,
  start: number,
  attributes?: Attributes,
  limit = source.length,
): number | undefined {
  if (source.charCodeAt(start) !== Character.LeftCurlyBracket) {
    return;
  }
  let offset = start + 1;

  while (offset < limit) {
    offset = trimLineWhitespaceStart(source, offset, limit);
    const marker = source.charCodeAt(offset);
    if (marker === Character.RightCurlyBracket) {
      return offset + 1;
    }
    if (marker === Character.FullStop || marker === Character.NumberSign) {
      offset++;
      const valueStart = offset;
      offset = scanUntil(source, offset, limit, true);
      if (offset === valueStart) {
        return;
      }
      if (attributes) {
        assignAttribute(
          attributes,
          marker === Character.FullStop ? "class" : "id",
          source.slice(valueStart, offset),
        );
      }
      continue;
    }

    const nameStart = offset;
    let code = marker === Character.Colon ? source.charCodeAt(++offset) : marker;
    if (!isAsciiLetter(code) && code !== Character.LowLine) {
      return;
    }
    offset++;
    while (true) {
      code = source.charCodeAt(offset);
      if (
        !isAsciiLetter(code) &&
        !isAsciiDigit(code) &&
        code !== Character.LowLine &&
        code !== Character.HyphenMinus
      ) {
        break;
      }
      offset++;
    }
    const nameEnd = offset;
    offset = trimLineWhitespaceStart(source, offset, limit);
    if (source.charCodeAt(offset) !== Character.EqualsSign) {
      if (attributes) {
        const name = source.slice(nameStart, nameEnd);
        assignAttribute(
          attributes,
          marker === Character.Colon ? name : `:${name}`,
          "true",
        );
      }
      continue;
    }
    offset++;
    offset = trimLineWhitespaceStart(source, offset, limit);
    const character = source.charCodeAt(offset);
    let valueStart = offset;
    let valueEnd: number;
    if (
      character === Character.QuotationMark ||
      character === Character.Apostrophe ||
      character === Character.GraveAccent
    ) {
      offset = scanQuoted(source, offset, limit);
      if (offset < 0) {
        return;
      }
      valueStart++;
      valueEnd = offset - 1;
    }
    else if (closingBracket(character)) {
      offset = scanBracketed(source, offset, limit);
      if (offset < 0) {
        return;
      }
      valueEnd = offset;
    }
    else {
      offset = scanUntil(source, offset, limit, false);
      valueEnd = offset;
      if (valueEnd === valueStart) {
        return;
      }
    }
    if (attributes) {
      assignAttribute(
        attributes,
        source.slice(nameStart, nameEnd),
        source.slice(valueStart, valueEnd),
      );
    }
  }
}

export function attributesEnd(source: string, start: number, limit = source.length): number | undefined {
  return scanAttributes(source, start, void 0, limit);
}

/** Applies a bag accepted by {@link attributesEnd} to new or existing attributes. */
export function parseAttributes(source: string, start: number, attributes: Attributes = {}): Attributes {
  scanAttributes(source, start, attributes);
  return attributes;
}
