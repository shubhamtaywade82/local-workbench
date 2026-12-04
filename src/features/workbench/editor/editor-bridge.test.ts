import { describe, expect, it } from "bun:test";
import { codeAdapters } from "@/documents/adapters/code/code";
import { useWorkbench } from "@/features/workbench/store";
import { registerEditor, revealInEditor } from "./editor-bridge";

describe("ruby support and editor reveal bridge", () => {
  it("registers rubyAdapter for .rb files", () => {
    const rb = codeAdapters.find((a) => a.extensions.includes("rb"));
    expect(rb).toBeDefined();
    expect(rb?.languageId).toBe("ruby");
  });

  it("reveals requested line range via registered editor handle", () => {
    const revealed: Array<[number, number | undefined]> = [];
    const unregister = registerEditor({
      path: "app/services/checkout.rb",
      replaceAll: () => false,
      selection: () => null,
      revealRange: (startLine, endLine) => {
        revealed.push([startLine, endLine]);
        return true;
      },
    });

    expect(revealInEditor("app/services/checkout.rb", 12, 48)).toBe(true);
    expect(revealed).toEqual([[12, 48]]);
    unregister();
  });

  it("tracks railsFlowVisible and pendingReveal in workbench store", () => {
    const store = useWorkbench.getState() as unknown as {
      railsFlowVisible?: boolean;
      setRailsFlowVisible?: (v: boolean) => void;
      pendingReveal?: { path: string; startLine: number; endLine?: number } | null;
      setPendingReveal?: (r: { path: string; startLine: number; endLine?: number } | null) => void;
    };
    expect(typeof store.setRailsFlowVisible).toBe("function");
    store.setRailsFlowVisible?.(true);
    expect(useWorkbench.getState().railsFlowVisible).toBe(true);
    store.setPendingReveal?.({ path: "app/models/order.rb", startLine: 5, endLine: 20 });
    expect(useWorkbench.getState().pendingReveal?.startLine).toBe(5);
    store.setRailsFlowVisible?.(false);
    store.setPendingReveal?.(null);
  });
});
