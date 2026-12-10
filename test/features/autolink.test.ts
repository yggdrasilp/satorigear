import { describe, expect, it } from "vitest";
import { createDocumentParser } from "../../packages/satorigear/src/index.ts";

const parser = createDocumentParser({ features: { autolinkLiteral: true } });
const defaultParser = createDocumentParser();
const compositeParser = createDocumentParser({
  features: {
    attributes: true,
    autolinkLiteral: true,
    strikethrough: true,
    table: true,
  },
});

describe("autolink", () => {
  it("recognizes URI and email angle autolinks at their grammar boundaries", () => {
    const cases: readonly [string, string | null][] = [
      ["http:", "http:"],
      ["https://example.com", "https://example.com"],
      ["http:a\x7f", null],
      ["x@y", "mailto:x@y"],
      ["?a@b.c", "mailto:?a@b.c"],
      ["/a@b.c", "mailto:/a@b.c"],
      ["x@a--b", "mailto:x@a--b"],
      ["x@a-", null],
      ["x@" + "a".repeat(63), "mailto:x@" + "a".repeat(63)],
      ["x@" + "a".repeat(64), null],
    ];
    for (const [target, url] of cases) {
      const source = `See <${target}>`;
      expect(defaultParser.parse(source).children[0]).toMatchObject({
        children: url
          ? [{ type: "text", value: "See " }, { type: "link", url, title: null, children: [{ type: "text", value: target }] }]
          : [{ type: "text", value: source }],
      });
    }

    expect(defaultParser.parse("<a@b.com>").children[0]).toMatchObject({
      children: [{
        type: "link",
        url: "mailto:a@b.com",
        position: {
          start: { line: 1, column: 1, offset: 0 },
          end: { line: 1, column: 10, offset: 9 },
        },
        children: [{
          type: "text",
          value: "a@b.com",
          position: {
            start: { line: 1, column: 2, offset: 1 },
            end: { line: 1, column: 9, offset: 8 },
          },
        }],
      }],
    });
  });

  it("recognizes www, http(s), email, mailto, and xmpp autolink literals with exact positions", () => {
    expect(parser.parse("Visit www.commonmark.org/help and https://example.com/path and http://a.b.c.").children[0]).toMatchObject({
      type: "paragraph",
      children: [
        { type: "text", value: "Visit " },
        { type: "link", url: "http://www.commonmark.org/help", title: null, children: [{ type: "text", value: "www.commonmark.org/help" }] },
        { type: "text", value: " and " },
        { type: "link", url: "https://example.com/path", title: null, children: [{ type: "text", value: "https://example.com/path" }] },
        { type: "text", value: " and " },
        { type: "link", url: "http://a.b.c", title: null, children: [{ type: "text", value: "http://a.b.c" }] },
        { type: "text", value: "." },
      ],
    });

    expect(parser.parse("foo.bar+1@sub.example.com and mailto:x@y.z and xmpp:x@y.z/r/extra").children[0]).toMatchObject({
      children: [
        { type: "link", url: "mailto:foo.bar+1@sub.example.com", children: [{ type: "text", value: "foo.bar+1@sub.example.com" }] },
        { type: "text", value: " and " },
        { type: "link", url: "mailto:x@y.z", children: [{ type: "text", value: "mailto:x@y.z" }] },
        { type: "text", value: " and " },
        { type: "link", url: "xmpp:x@y.z/r", children: [{ type: "text", value: "xmpp:x@y.z/r" }] },
        { type: "text", value: "/extra" },
      ],
    });

    expect(parser.parse("a &amp; https://example.com!").children[0]).toMatchObject({
      children: [
        {
          type: "text",
          value: "a & ",
          position: {
            start: { line: 1, column: 1, offset: 0 },
            end: { line: 1, column: 9, offset: 8 },
          },
        },
        {
          type: "link",
          url: "https://example.com",
          position: {
            start: { line: 1, column: 9, offset: 8 },
            end: { line: 1, column: 28, offset: 27 },
          },
          children: [{
            type: "text",
            value: "https://example.com",
            position: {
              start: { line: 1, column: 9, offset: 8 },
              end: { line: 1, column: 28, offset: 27 },
            },
          }],
        },
        {
          type: "text",
          value: "!",
          position: {
            start: { line: 1, column: 28, offset: 27 },
            end: { line: 1, column: 29, offset: 28 },
          },
        },
      ],
    });
  });

  it("trims trailing punctuation, unbalanced parentheses, entities, and angle brackets", () => {
    const cases: readonly [string, Record<string, unknown>[]][] = [
      [
        "Visit www.commonmark.org.",
        [
          { type: "text", value: "Visit " },
          { type: "link", url: "http://www.commonmark.org", children: [{ type: "text", value: "www.commonmark.org" }] },
          { type: "text", value: "." },
        ],
      ],
      [
        "(see www.google.com/search?q=Markup+(business))",
        [
          { type: "text", value: "(see " },
          { type: "link", url: "http://www.google.com/search?q=Markup+(business)", children: [{ type: "text", value: "www.google.com/search?q=Markup+(business)" }] },
          { type: "text", value: ")" },
        ],
      ],
      [
        "www.google.com/search?q=commonmark&hl;",
        [
          { type: "link", url: "http://www.google.com/search?q=commonmark", children: [{ type: "text", value: "www.google.com/search?q=commonmark" }] },
          { type: "text", value: "&hl;" },
        ],
      ],
      [
        "www.a.b/?a&amp;b",
        [{ type: "link", url: "http://www.a.b/?a&amp;b", children: [{ type: "text", value: "www.a.b/?a&amp;b" }] }],
      ],
      [
        "www.example.com/a<b",
        [
          { type: "link", url: "http://www.example.com/a", children: [{ type: "text", value: "www.example.com/a" }] },
          { type: "text", value: "<b" },
        ],
      ],
      [
        "www.a.b\u00A0end",
        [
          { type: "link", url: "http://www.a.b", children: [{ type: "text", value: "www.a.b" }] },
          { type: "text", value: "\u00A0end" },
        ],
      ],
    ];
    for (const [source, children] of cases) {
      expect(parser.parse(source).children[0]).toMatchObject({ children });
    }
  });

  it("enforces domain, underscore, and boundary restrictions", () => {
    for (const source of [
      "www.a_b.com",
      "http://a_b.com",
      "http://localhost",
      "foowww.example.com",
      "foohttp://example.com",
      "a.b-c_d@a.b-",
      "a.b-c_d@a.b_",
      "hello@mail+xyz.example",
      "user@.example.com",
      "user@example..com",
    ]) {
      expect(parser.parse(source).children[0]).toMatchObject({
        children: [{ type: "text", value: source }],
      });
    }

    expect(parser.parse("www.a_b.c.d and www.a_www.b").children[0]).toMatchObject({
      children: [
        { type: "link", url: "http://www.a_b.c.d", children: [{ type: "text", value: "www.a_b.c.d" }] },
        { type: "text", value: " and www.a_" },
        { type: "link", url: "http://www.b", children: [{ type: "text", value: "www.b" }] },
      ],
    });
  });

  it("respects explicit links, images, code spans, and paired delimiters", () => {
    const cases: readonly [string, Record<string, unknown>[]][] = [
      [
        "[www.example.com](https://other.com)",
        [{ type: "link", url: "https://other.com", children: [{ type: "text", value: "www.example.com" }] }],
      ],
      [
        "[**https://a.com**](/b)",
        [{ type: "link", url: "/b", children: [{ type: "strong", children: [{ type: "text", value: "https://a.com" }] }] }],
      ],
      [
        "[ x https://a.b/*hi*/z ](b)",
        [{
          type: "link",
          url: "b",
          children: [
            { type: "text", value: " x https://a.b/" },
            { type: "emphasis", children: [{ type: "text", value: "hi" }] },
            { type: "text", value: "/z " },
          ],
        }],
      ],
      [
        "[http://a.b/x&amp;y](z)",
        [{ type: "link", url: "z", children: [{ type: "text", value: "http://a.b/x&y" }] }],
      ],
      [
        "[a](b \" https://a.b\")*ok*",
        [
          { type: "link", url: "b", title: " https://a.b", children: [{ type: "text", value: "a" }] },
          { type: "emphasis", children: [{ type: "text", value: "ok" }] },
        ],
      ],
      [
        "`www.example.com`",
        [{ type: "inlineCode", value: "www.example.com" }],
      ],
      [
        "*www.example.com* _www.a.com_ _foo@a.b_",
        [
          { type: "emphasis", children: [{ type: "link", url: "http://www.example.com", children: [{ type: "text", value: "www.example.com" }] }] },
          { type: "text", value: " " },
          { type: "emphasis", children: [{ type: "link", url: "http://www.a.com", children: [{ type: "text", value: "www.a.com" }] }] },
          { type: "text", value: " " },
          { type: "emphasis", children: [{ type: "link", url: "mailto:foo@a.b", children: [{ type: "text", value: "foo@a.b" }] }] },
        ],
      ],
      [
        "***www.a.com*** and foo_bar@a.b and ![alt https://a.b](img.png)",
        [
          { type: "emphasis", children: [{ type: "strong", children: [{ type: "link", url: "http://www.a.com", children: [{ type: "text", value: "www.a.com" }] }] }] },
          { type: "text", value: " and " },
          { type: "link", url: "mailto:foo_bar@a.b", children: [{ type: "text", value: "foo_bar@a.b" }] },
          { type: "text", value: " and " },
          { type: "image", url: "img.png", alt: "alt https://a.b" },
        ],
      ],
      [
        "[hi https://a.b/*em*",
        [
          { type: "text", value: "[hi " },
          { type: "link", url: "https://a.b/", children: [{ type: "text", value: "https://a.b/" }] },
          { type: "emphasis", children: [{ type: "text", value: "em" }] },
        ],
      ],
      [
        "[hi https://a.b/x]tail",
        [
          { type: "text", value: "[hi " },
          { type: "link", url: "https://a.b/x]tail", children: [{ type: "text", value: "https://a.b/x]tail" }] },
        ],
      ],
    ];
    for (const [source, children] of cases) {
      expect(parser.parse(source).children[0]).toMatchObject({ children });
    }
  });

  it("keeps autolink literals disabled by default and composes with other GFM features", () => {
    expect(defaultParser.parse("www.example.com https://example.com a@b.com").children[0]).toMatchObject({
      type: "paragraph",
      children: [{ type: "text", value: "www.example.com https://example.com a@b.com" }],
    });

    expect(compositeParser.parse("| ~~www.a.com~~ |\n| --- |\n").children[0]).toMatchObject({
      type: "table",
      children: [{
        children: [{
          children: [{
            type: "delete",
            children: [{ type: "link", url: "http://www.a.com", children: [{ type: "text", value: "www.a.com" }] }],
          }],
        }],
      }],
    });

    expect(compositeParser.parse("See www.a.b foo{.x} next").children[0]).toMatchObject({
      children: [
        { type: "text", value: "See " },
        { type: "link", url: "http://www.a.b", children: [{ type: "text", value: "www.a.b" }] },
        { type: "text", value: " foo", attributes: { class: "x" } },
        { type: "text", value: " next" },
      ],
    });

    expect(compositeParser.parse("See www.a.b{.x}").children[0]).toMatchObject({
      children: [
        { type: "text", value: "See " },
        { type: "link", url: "http://www.a.b", attributes: { class: "x" }, children: [{ type: "text", value: "www.a.b" }] },
      ],
    });
  });

  it("keeps full and incremental parsing equivalent across edits", () => {
    const document = parser.createDocument("lead\n\nvisit https://example.com\n");

    // Shifting an untouched autolink must keep link and child text positions independent.
    document.edit([{ start: 0, end: 4, text: "longer lead" }]);
    expect(document.tree).toEqual(parser.parse(document.source));

    // Wrapping an autolink literal in an explicit link suppresses the inner autolink.
    const urlStart = document.source.indexOf("https://");
    const urlEnd = urlStart + "https://example.com".length;
    document.edit([
      { start: urlStart, end: urlStart, text: "[" },
      { start: urlEnd, end: urlEnd, text: "](/target)" },
    ]);
    expect(document.tree).toEqual(parser.parse(document.source));
    expect(document.tree.children[1]).toMatchObject({
      children: [
        { type: "text", value: "visit " },
        { type: "link", url: "/target", children: [{ type: "text", value: "https://example.com" }] },
      ],
    });
  });
});
