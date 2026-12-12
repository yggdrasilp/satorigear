import { describe, expect, it } from "vitest";
import { createDocumentParser } from "../../packages/satorigear/src/index.ts";

const parser = createDocumentParser();

describe("html", () => {
  it("distinguishes block HTML terminators from inline starts and container markers", () => {
    expect(parser.parse("<a id=\"top\"></a> Heading text\n").children[0]).toMatchObject({
      type: "paragraph",
      children: [
        { type: "html", value: "<a id=\"top\">" },
        { type: "html", value: "</a>" },
        { type: "text", value: " Heading text" },
      ],
    });
    expect(parser.parse("<script/>\n\nnext\n").children).toMatchObject([
      { type: "html", value: "<script/>" },
      { type: "paragraph" },
    ]);
    expect(parser.parse("> <!DOCTYPE\n> quote\n").children[0]).toMatchObject({
      type: "blockquote",
      children: [{ type: "html", value: "<!DOCTYPE\nquote\n" }],
    });
  });

  it("ends unfinished HTML at the last line of its block quote", () => {
    for (const [open, close] of [["<!--", "-->"], ["<script>", "</SCRIPT>"]]) {
      const source = `>\t${open}\r\n>\tbody\r\n\r\n${close}\r\n`;
      expect(parser.parse(source).children[0]).toMatchObject({
        type: "blockquote",
        children: [{
          type: "html",
          value: `  ${open}\n  body\n`,
          position: { end: { line: 3, column: 1 } },
        }],
      });
    }
  });

  it("keeps an unfinished inline comment as text", () => {
    const document = parser.createDocument("before <!-- *draft*");
    expect(document.tree).toEqual(parser.parse(document.source));
    expect(document.tree.children[0]).toMatchObject({
      children: [
        { type: "text", value: "before <!-- " },
        { type: "emphasis", children: [{ type: "text", value: "draft" }] },
      ],
    });

    const end = document.source.length;
    document.edit([{ start: end, end, text: " -->" }]);
    expect(document.tree).toEqual(parser.parse(document.source));
    expect(document.tree.children[0]).toMatchObject({
      children: [{ type: "text", value: "before " }, { type: "html", value: "<!-- *draft* -->" }],
    });

    for (const [source, children] of [
      ["before <!--@a.example>", [{ type: "text", value: "before <!--@a.example>" }]],
      ["before <!--@a.example> tail -->", [{ type: "text", value: "before " }, { type: "html", value: "<!--@a.example> tail -->" }]],
    ] as const) {
      expect(parser.parse(source).children[0]).toMatchObject({ children });
    }
  });

  it("closes an HTML block when its end tag is appended", () => {
    const document = parser.createDocument("<script>\nvalue\n");
    expect(document.tree.children[0]).toMatchObject({
      type: "html",
      value: "<script>\nvalue\n",
    });

    document.edit([{
      start: document.source.length,
      end: document.source.length,
      text: "</script>\n",
    }]);
    expect(document.tree).toEqual(parser.parse(document.source));
    expect(document.tree.children[0]).toMatchObject({
      type: "html",
      value: "<script>\nvalue\n</script>",
    });
  });
});
