import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RailsFlowPanel } from "./rails-flow-panel";

describe("RailsFlowPanel", () => {
  it("renders directory scanner, mode tabs, and explorer controls", () => {
    const html = renderToStaticMarkup(<RailsFlowPanel />);
    expect(html).toContain("Rails Flow");
    expect(html).toContain("Scan Directory");
    expect(html).toContain("Feature Flow");
    expect(html).toContain("Sequence View");
    expect(html).toContain("Impact Analysis");
  });
});
