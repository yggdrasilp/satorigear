import { Character } from "../../constants/character.ts";
import { InlineKind, InlineRole } from "../../constants/inline.ts";
import { isNonAsciiWhitespace } from "../../inline/boundary.ts";
import {
  appendInlineToken,
  inlineTokenCount,
  inlineTokenData,
  InlineTokenField,
  inlineTokenKind,
  inlineTokenStart,
  type InlineTokenStream,
  inlineTokenText,
  writeInlineToken,
} from "../../inline/tokens.ts";
import { emptyArray } from "../../primitives.ts";
import { isAsciiAlphaNumeric } from "../utils.ts";
import type { InlineLeafBuilder } from "../../fragment/inline.ts";
import type { InlineFeature } from "../../inline/profile.ts";
import type { SyntaxFeature } from "../types.ts";

const enum AutolinkMode {
  Angle,
  Email,
  Scheme,
  WWW,
}

// eslint-disable-next-line no-control-regex -- URI autolinks exclude ASCII controls.
export const angleAutolink = /<(?:[A-Z][A-Z0-9+.-]{1,31}:[^\x00-\x20\x7f<>]*|[\w!#$%&'*+\-/=?^`{|}~.]+@[A-Z0-9][A-Z0-9-]{0,62}\b(?:\.[A-Z0-9][A-Z0-9-]{0,62}\b)*)>/iy;

function isWhitespace(code: number): boolean {
  return code < 128
    ? code === Character.Space || code >= Character.CharacterTabulation && code <= Character.CarriageReturn
    : isNonAsciiWhitespace(code);
}

function isEmailDomainChar(code: number): boolean {
  return isAsciiAlphaNumeric(code) || code === Character.HyphenMinus || code === Character.LowLine;
}

function isEmailLocalChar(code: number): boolean {
  return isEmailDomainChar(code) || code === Character.FullStop || code === Character.PlusSign;
}

function isUrlDomainChar(code: number): boolean {
  return code < 128 ? isEmailDomainChar(code) : !isNonAsciiWhitespace(code);
}

function hasUrlBoundary(source: string, start: number): boolean {
  if (start === 0) {
    return true;
  }
  const prev = source.charCodeAt(start - 1);
  return (
    isWhitespace(prev) ||
    prev === Character.LeftParenthesis ||
    prev === Character.Asterisk ||
    prev === Character.LowLine ||
    prev === Character.Tilde
  );
}

function matchesAsciiWord(source: string, start: number, word: string): boolean {
  for (let i = 0; i < word.length; i++) {
    if ((source.charCodeAt(start + i) | 32) !== word.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

function scanDomain(source: string, start: number, ceiling: number, unicode: boolean): number {
  let offset = start;
  let labelStart = start;
  let dots = 0;
  while (offset < ceiling) {
    const code = source.charCodeAt(offset);
    if (code === Character.FullStop) {
      if (offset === labelStart) {
        break;
      }
      dots++;
      labelStart = ++offset;
      continue;
    }
    if (!(unicode ? isUrlDomainChar(code) : isEmailDomainChar(code))) {
      break;
    }
    offset++;
  }
  return offset > labelStart
    ? dots > 0 ? offset : -1
    : dots > 1 ? labelStart - 1 : -1;
}

function trimUrlEnd(source: string, domainEnd: number, ceiling: number): number {
  let end = domainEnd;
  while (end < ceiling) {
    const code = source.charCodeAt(end);
    if (code === Character.LessThanSign || isWhitespace(code)) {
      break;
    }
    end++;
  }
  let parenBalance = -1;
  while (end > domainEnd) {
    const last = source.charCodeAt(end - 1);
    switch (last) {
      case Character.QuestionMark:
      case Character.ExclamationMark:
      case Character.FullStop:
      case Character.Comma:
      case Character.Colon:
      case Character.Asterisk:
      case Character.LowLine:
      case Character.Tilde: {
        end--;
        continue;
      }
      case Character.RightParenthesis: {
        if (parenBalance < 0) {
          parenBalance = 0;
          for (let i = domainEnd; i < end; i++) {
            const code = source.charCodeAt(i);
            parenBalance += code === Character.RightParenthesis ? 1 : code === Character.LeftParenthesis ? -1 : 0;
          }
        }
        if (parenBalance > 0) {
          parenBalance--;
          end--;
          continue;
        }
        break;
      }
      case Character.Semicolon: {
        let entity = end - 2;
        while (entity >= domainEnd && isAsciiAlphaNumeric(source.charCodeAt(entity))) {
          entity--;
        }
        if (entity < end - 2 && source.charCodeAt(entity) === Character.Ampersand) {
          end = entity;
          continue;
        }
        break;
      }
    }
    break;
  }
  return end;
}

function resolveEmail(
  source: string,
  at: number,
  floor: number,
  ceiling: number,
  tokens: number[],
  write: number,
): number {
  let localStart = at;
  while (localStart > floor && isEmailLocalChar(source.charCodeAt(localStart - 1))) {
    localStart--;
  }
  if (localStart === at) {
    return -1;
  }

  let end = scanDomain(source, at + 1, ceiling, false);
  if (end < 0) {
    return -1;
  }
  const last = source.charCodeAt(end - 1);
  if (
    last === Character.HyphenMinus ||
    last === Character.LowLine ||
    end + 1 < ceiling &&
    source.charCodeAt(end) === Character.FullStop &&
    source.charCodeAt(end + 1) === Character.FullStop
  ) {
    return -1;
  }

  let start = localStart;
  let mode = AutolinkMode.Email;
  if (source.charCodeAt(localStart - 1) === Character.Colon) {
    if (localStart - 7 >= floor && matchesAsciiWord(source, localStart - 7, "mailto")) {
      start = localStart - 7;
      mode = AutolinkMode.Scheme;
    }
    else if (localStart - 5 >= floor && matchesAsciiWord(source, localStart - 5, "xmpp")) {
      start = localStart - 5;
      mode = AutolinkMode.Scheme;
      if (end + 1 < ceiling && source.charCodeAt(end) === Character.Solidus) {
        let resourceEnd = end + 1;
        while (resourceEnd < ceiling) {
          const code = source.charCodeAt(resourceEnd);
          if (!isAsciiAlphaNumeric(code) && code !== Character.FullStop && code !== Character.CommercialAt) {
            break;
          }
          resourceEnd++;
        }
        if (resourceEnd > end + 1) {
          end = resourceEnd;
        }
      }
    }
  }
  writeInlineToken(tokens, write, InlineKind.Autolink, start, end, mode);
  return end;
}

export function resolveAutolinkLiterals(source: string, tokens: number[]): InlineTokenStream {
  const count = inlineTokenCount(tokens);
  let linkDepth = 0;
  let floor = 0;
  let failedUnderscore = -1;
  let nextBoundary = 0;
  let ceiling = 0;
  let write = 0;

  for (let i = 0; i < count; i++) {
    const field = i * InlineTokenField.Stride;
    const kind = tokens[field | InlineTokenField.Kind] as InlineKind;
    if (kind !== InlineKind.AutolinkCandidate) {
      if (kind === InlineKind.LinkOpen || kind === InlineKind.ReferenceOpen) {
        linkDepth++;
      }
      else if (kind === InlineKind.LinkClose || kind === InlineKind.ReferenceClose) {
        linkDepth--;
      }
      floor = tokens[field | InlineTokenField.End];
      if (write !== field) {
        writeInlineToken(
          tokens,
          write,
          kind,
          tokens[field | InlineTokenField.Start],
          tokens[field | InlineTokenField.End],
          tokens[field | InlineTokenField.Data],
        );
      }
      write += InlineTokenField.Stride;
      continue;
    }

    const candidateStart = tokens[field | InlineTokenField.Start];
    if (linkDepth > 0 || candidateStart < floor) {
      continue;
    }

    if (nextBoundary <= i) {
      nextBoundary = i + 1;
      while (nextBoundary < count && inlineTokenKind(tokens, nextBoundary) < InlineRole.Leaf) {
        nextBoundary++;
      }
      ceiling = nextBoundary < count ? inlineTokenStart(tokens, nextBoundary) : source.length;
    }
    const candEnd = tokens[field | InlineTokenField.End];
    const mode = tokens[field | InlineTokenField.Data] as AutolinkMode;

    let end = -1;
    if (mode === AutolinkMode.Email) {
      end = resolveEmail(source, candidateStart, floor, ceiling, tokens, write);
    }
    else if (candidateStart > failedUnderscore) {
      const domainStart = mode === AutolinkMode.WWW ? candidateStart : candEnd;
      const domainEnd = scanDomain(source, domainStart, ceiling, true);
      if (domainEnd > 0) {
        let dots = 0;
        let badUnderscore = -1;
        for (let j = domainEnd - 1; j >= domainStart; j--) {
          const code = source.charCodeAt(j);
          if (code === Character.LowLine) {
            badUnderscore = j;
            break;
          }
          if (code === Character.FullStop && ++dots === 2) {
            break;
          }
        }
        if (badUnderscore < 0) {
          end = trimUrlEnd(source, domainEnd, ceiling);
          writeInlineToken(tokens, write, InlineKind.Autolink, candidateStart, end, mode);
        }
        else {
          failedUnderscore = badUnderscore;
        }
      }
    }
    if (end < 0) {
      continue;
    }

    write += InlineTokenField.Stride;
    floor = end;
    while (i + 1 < count && inlineTokenStart(tokens, i + 1) < end) {
      i++;
    }
  }

  if (write === 0) {
    return emptyArray;
  }
  tokens.length = write;
  return tokens;
}

const inlineScans: InlineFeature["scans"] = [
  {
    marker: Character.Solidus,
    scan(source, start, tokens) {
      if (source.charCodeAt(start + 1) !== Character.Solidus || source.charCodeAt(start - 1) !== Character.Colon) {
        return -1;
      }
      const schemeStart = start - (
        (source.charCodeAt(start - 2) | 32) === 115 ? 6 : 5
      );
      if (!matchesAsciiWord(source, schemeStart, "http") || !hasUrlBoundary(source, schemeStart)) {
        return -1;
      }
      appendInlineToken(tokens, InlineKind.AutolinkCandidate, schemeStart, start + 2, AutolinkMode.Scheme);
      return start + 2;
    },
  },
  {
    marker: Character.FullStop,
    scan(source, start, tokens) {
      const wwwStart = start - 3;
      if (!matchesAsciiWord(source, wwwStart, "www") || !hasUrlBoundary(source, wwwStart)) {
        return -1;
      }
      appendInlineToken(tokens, InlineKind.AutolinkCandidate, wwwStart, start + 1, AutolinkMode.WWW);
      return start + 1;
    },
  },
  {
    marker: Character.CommercialAt,
    scan(source, start, tokens) {
      if (!isEmailLocalChar(source.charCodeAt(start - 1)) || !isEmailDomainChar(source.charCodeAt(start + 1))) {
        return -1;
      }
      appendInlineToken(tokens, InlineKind.AutolinkCandidate, start, start + 1, AutolinkMode.Email);
      return start + 1;
    },
  },
];

const buildAutoLink: InlineLeafBuilder = (tokenIndex, position, context) => {
  const mode = inlineTokenData(context.tokens, tokenIndex) as AutolinkMode;
  const inset = mode === AutolinkMode.Angle ? 1 : 0;
  const value = inlineTokenText(context.view.text, context.tokens, tokenIndex, inset);
  const url = mode === AutolinkMode.WWW
    ? `http://${value}`
    : mode === AutolinkMode.Email || (mode === AutolinkMode.Angle && !value.includes(":"))
      ? `mailto:${value}`
      : value;
  return {
    type: "link",
    url,
    title: null,
    children: [{
      type: "text",
      value,
      position: {
        start: {
          line: position.start.line,
          column: position.start.column + inset,
          offset: position.start.offset + inset,
        },
        end: {
          line: position.end.line,
          column: position.end.column - inset,
          offset: position.end.offset - inset,
        },
      },
    }],
    position,
  };
};

export function feature(literal?: boolean): SyntaxFeature {
  return {
    inline: {
      scans: literal ? inlineScans : void 0,
      builds: [
        {
          kind: "leaf",
          token: InlineKind.Autolink,
          build: buildAutoLink,
        },
      ],
    },
  };
}
