export type InlineTokenStream = readonly number[];

// The lexer, resolver, and node builders share this region-local record layout.
// Markdown inline tokens never need discontiguous ranges.
export const enum InlineTokenField {
  Kind,
  Start,
  End,
  Data,
  Stride,
}

// Token copies preserve this slot as opaque data.
// Zero means that the token carries no additional fact.

export function inlineTokenCount(tokens: InlineTokenStream): number {
  return tokens.length / InlineTokenField.Stride;
}

export function inlineTokenKind(tokens: InlineTokenStream, index: number): number {
  return tokens[index * InlineTokenField.Stride | InlineTokenField.Kind];
}

export function inlineTokenStart(tokens: InlineTokenStream, index: number): number {
  return tokens[index * InlineTokenField.Stride | InlineTokenField.Start];
}

export function inlineTokenEnd(tokens: InlineTokenStream, index: number): number {
  return tokens[index * InlineTokenField.Stride | InlineTokenField.End];
}

export function inlineTokenData(tokens: InlineTokenStream, index: number): number {
  return tokens[index * InlineTokenField.Stride | InlineTokenField.Data];
}

export function setInlineTokenData(tokens: number[], index: number, data: number): void {
  tokens[index * InlineTokenField.Stride | InlineTokenField.Data] = data;
}

export function inlineTokenText(
  source: string,
  tokens: InlineTokenStream,
  index: number,
  startPadding = 0,
  endPadding = startPadding,
): string {
  return source.slice(
    inlineTokenStart(tokens, index) + startPadding,
    inlineTokenEnd(tokens, index) - endPadding,
  );
}

type InlineTokenArgs = [kind: number, start: number, end: number, data?: number];

export const appendInlineToken: (
  target: number[],
  ...args: InlineTokenArgs
) => number = (target, kind, start, end, data = 0) => {
  target.push(kind, start, end, data);
  return end;
};

export const writeInlineToken: (
  target: number[],
  field: number,
  ...args: InlineTokenArgs
) => void = (target, field, kind, start, end, data = 0) => {
  target[field | InlineTokenField.Kind] = kind;
  target[field | InlineTokenField.Start] = start;
  target[field | InlineTokenField.End] = end;
  target[field | InlineTokenField.Data] = data;
};
