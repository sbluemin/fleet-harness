// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { pluginReadmeHtml } from "../client/plugin-readme.js";

describe("pluginReadmeHtml", () => {
  it("strips raw style, inline styles, and unsafe links while keeping code highlight classes", () => {
    // README 의 raw style 은 공유 렌더러를 통과한 뒤에도 문서 밖(body)으로 새면 안 된다. 하이라이트 class 는 남긴다.
    const html = pluginReadmeHtml([
      "Hello",
      "",
      "<style>body{background:red !important}</style>",
      "<div class=\"commodore-palette-scrim\" style=\"position:fixed\">overlay</div>",
      "<a href=\"javascript:alert(1)\">bad</a>",
      "",
      "```js",
      "const n = 1",
      "```",
    ].join("\n"));
    expect(html.toLowerCase()).not.toContain("<style");
    expect(html).not.toContain("commodore-palette");
    expect(html.toLowerCase()).not.toContain("style=");
    expect(html.toLowerCase()).not.toContain("javascript:");
    expect(html).toContain("Hello");
    expect(html).toContain("overlay");
    expect(html).toContain("hljs");
    document.body.innerHTML = html;
    expect(window.getComputedStyle(document.body).backgroundColor).not.toBe("rgb(255, 0, 0)");
  });
});
