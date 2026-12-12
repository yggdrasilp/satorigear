// The high bits distinguish raw markers, text, leaves, pairs, and decorators.
export const enum InlineRole {
  Raw,
  Text = 1 << 4,
  Decorate = 2 << 4,
  Leaf = 3 << 4,
  Pair = 4 << 4,
}

export const enum InlineKind {
  None,

  // Unmatched markers are read back from the source as literal text.
  AsteriskRun,
  UnderscoreRun,
  TildeRun,
  ImageOpen,
  BracketOpen,
  BracketClose,

  Escape = InlineRole.Text,
  Entity,
  Newline,
  /** An unmatched resource tail still decodes escapes and entities. */
  LinkTail,
  /** Survives delimiter emission and resolves to {@link Autolink} or drops in the final pass. */
  AutolinkCandidate,

  Attributes = InlineRole.Decorate,

  HardBreak = InlineRole.Leaf,
  CodeSpan,
  InlineHtml,
  Autolink,
  FootnoteReference,
  MathText,
  Binding,
  Emoji,
  InlineComponent,

  // Pair kinds alternate even opens and odd closes; resolution keeps them properly nested.
  EmphasisOpen = InlineRole.Pair,
  EmphasisClose,
  StrongOpen,
  StrongClose,
  DeleteOpen,
  DeleteClose,
  LinkOpen,
  LinkClose,
  ImageLinkOpen,
  ImageLinkClose,
  ReferenceOpen,
  ReferenceClose,
  ImageReferenceOpen,
  ImageReferenceClose,
  InlineSpanOpen,
  InlineSpanClose,
  InlineComponentOpen,
  InlineComponentClose,
}
