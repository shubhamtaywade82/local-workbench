// Monaco editor pane. Loads @monaco-editor/react dynamically on the client
// to avoid SSR issues with Monaco's web workers.
//
// The @monaco-editor/react component manages its own model per `path` prop.
// We must NOT call `monaco.editor.createModel` ourselves for the active path
// or Monaco throws "Cannot add model because it already exists".

"use client";

import dynamic from "next/dynamic";
import { useWorkbench } from "@/features/workbench/store";
import { useEffect, useMemo, useRef } from "react";
import { useDebouncedWithPending } from "@/features/workbench/hooks";
import { documentRegistry } from "@/documents/core/registry";
import { EditorEmptyState, UnsupportedEditorState } from "./editor-empty-state";
import type { Diagnostic } from "@/documents/core/types";
import { registerEditor, revealInEditor } from "@/features/workbench/editor/editor-bridge";
import { useBreakpoint } from "@/lib/hooks/use-breakpoint";

const MonacoEditor = dynamic(
  () => import("@monaco-editor/react").then((m) => m.default),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
        Loading editor…
      </div>
    ),
  }
);

/** The edit operations the assistant needs from the Monaco editor. */
type MonacoEditEditor = {
  getModel: () => { getFullModelRange: () => unknown } | null;
  getSelection: () => { isEmpty: () => boolean; startLineNumber: number; endLineNumber: number; startColumn: number; endColumn: number } | null;
  pushUndoStop: () => void;
  executeEdits: (source: string, edits: { range: unknown; text: string; forceMoveMarkers: boolean }[]) => boolean;
};

// Type alias for Monaco editor instance + namespace.
type MonacoEditorInstance = {
  getModel: () => unknown;
  setValue: (v: string) => void;
  getValue: () => string;
  updateOptions: (opts: Record<string, unknown>) => void;
  revealLineInCenter?: (lineNumber: number) => void;
  setSelection?: (selection: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }) => void;
  focus?: () => void;
};
type MonacoNamespace = {
  editor: {
    setModelMarkers: (
      model: unknown,
      owner: string,
      markers: unknown[]
    ) => void;
  };
  // Monaco exposes MarkerSeverity at the namespace root, not under `editor`.
  MarkerSeverity: { Error: number; Warning: number; Info: number; Hint: number };
};

export function EditorPane() {
  const activeTab = useWorkbench((s) => s.activeTab);
  const session = useWorkbench((s) =>
    s.activeTab ? s.sessions[s.activeTab] : null
  );
  const updateDraft = useWorkbench((s) => s.updateDraft);
  const closeTab = useWorkbench((s) => s.closeTab);
  const setDiagnostics = useWorkbench((s) => s.setDiagnostics);
  const setArchifyDiagnostics = useWorkbench((s) => s.setArchifyDiagnostics);
  const diagnosticsVisible = useWorkbench((s) => s.diagnosticsVisible);
  const setDiagnosticsVisible = useWorkbench((s) => s.setDiagnosticsVisible);
  const editorRef = useRef<MonacoEditorInstance | null>(null);
  const monacoRef = useRef<MonacoNamespace | null>(null);
  // Track the draft text we last pushed INTO Monaco so we don't bounce.
  const lastPushedRef = useRef<string | null>(null);

  // Debounce the draft text so the preview & diagnostics don't run on every
  // keystroke.
  const draftText = session?.draftText ?? "";
  const { debounced: debouncedText, pending: parsePending } =
    useDebouncedWithPending(draftText, 200);

  // Parse + validate the debounced text and push diagnostics to the store +
  // Monaco markers.
  useEffect(() => {
    if (!session) return;
    const path = session.path;
    // Content-aware, so an Archify document gets its own adapter; its verdict comes from the live preview.
    const adapter = documentRegistry.resolveForContent(path, debouncedText);
    let diagnostics: Diagnostic[] = [];
    try {
      const result = adapter.parse(debouncedText, path);
      diagnostics = result.diagnostics;
      if (adapter.validate) {
        diagnostics = diagnostics.concat(adapter.validate(debouncedText, path));
      }
    } catch (err) {
      diagnostics = [
        {
          filePath: path,
          severity: "error",
          message: `Parser threw: ${(err as Error).message}`,
          source: "editor",
        },
      ];
    }
    // Stale guard.
    const current = useWorkbench.getState().sessions[path];
    if (!current || current.draftText !== debouncedText) {
      return;
    }
    setDiagnostics(path, diagnostics);
    // A document that stopped being an Archify diagram must not keep an old verdict in Problems.
    if (adapter.id !== "archify" && useWorkbench.getState().archifyDiagnostics[path]?.length) {
      setArchifyDiagnostics(path, []);
    }
    if (monacoRef.current && editorRef.current) {
      const model = editorRef.current.getModel();
      const monaco = monacoRef.current;
      if (model) {
        const markers = diagnostics.map((d) => ({
          message: d.message,
          severity:
            d.severity === "error"
              ? monaco.MarkerSeverity.Error
              : d.severity === "warning"
                ? monaco.MarkerSeverity.Warning
                : d.severity === "info"
                  ? monaco.MarkerSeverity.Info
                  : monaco.MarkerSeverity.Hint,
          startLineNumber: d.range?.startLine ?? 1,
          startColumn: d.range?.startColumn ?? 1,
          endLineNumber: d.range?.endLine ?? d.range?.startLine ?? 1,
          endColumn: d.range?.endColumn ?? Number.MAX_SAFE_INTEGER,
          source: d.source,
          code: d.code,
        }));
        monaco.editor.setModelMarkers(model, "workbench", markers);
      }
    }
  }, [debouncedText, session, setDiagnostics, setArchifyDiagnostics]);

  // Lets the assistant edit this document through the editor (undoable) and read its selection.
  useEffect(() => {
    if (!session) return;
    const path = session.path;
    return registerEditor({
      path,
      replaceAll: (text) => {
        const editor = editorRef.current as unknown as MonacoEditEditor | null;
        const range = editor?.getModel()?.getFullModelRange();
        if (!editor || range === undefined) return false;
        editor.pushUndoStop();
        const applied = editor.executeEdits("ai-assistant", [{ range, text, forceMoveMarkers: true }]);
        editor.pushUndoStop();
        return applied;
      },
      selection: () => {
        const editor = editorRef.current as unknown as MonacoEditEditor | null;
        const selection = editor?.getSelection();
        if (!selection || selection.isEmpty()) return null;
        return {
          startLine: selection.startLineNumber,
          endLine: selection.endLineNumber,
          startColumn: selection.startColumn,
          endColumn: selection.endColumn,
        };
      },
      revealRange: (startLine, endLine) => {
        const editor = editorRef.current;
        if (!editor) return false;
        editor.revealLineInCenter?.(startLine);
        editor.setSelection?.({
          startLineNumber: startLine,
          startColumn: 1,
          endLineNumber: endLine ?? startLine,
          endColumn: 1,
        });
        editor.focus?.();
        return true;
      },
    });
  }, [session?.path]);

  const pendingReveal = useWorkbench((s) => s.pendingReveal);
  const setPendingReveal = useWorkbench((s) => s.setPendingReveal);
  useEffect(() => {
    if (!pendingReveal || activeTab !== pendingReveal.path || !editorRef.current) return;
    if (revealInEditor(pendingReveal.path, pendingReveal.startLine, pendingReveal.endLine)) {
      setPendingReveal(null);
    }
  }, [pendingReveal, activeTab, setPendingReveal]);

  // When the active session's draftText changes externally (AI fix, revert,
  // reload-from-disk) and Monaco's value is out of date, sync it.
  useEffect(() => {
    if (!session || !editorRef.current) return;
    if (lastPushedRef.current === session.draftText) return;
    const current = editorRef.current.getValue();
    if (current !== session.draftText) {
      editorRef.current.setValue(session.draftText);
    }
    lastPushedRef.current = session.draftText;
  }, [session?.draftText, session?.path, session]);

  // A phone has no room for a gutter, so line numbers, folding and glyphs go and long lines wrap.
  const phone = useBreakpoint() === "phone";
  const options = useMemo(
    () => ({
      automaticLayout: true,
      fontSize: 13,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      tabSize: 2,
      wordWrap: phone ? ("on" as const) : ("off" as const),
      lineNumbers: phone ? ("off" as const) : ("on" as const),
      folding: !phone,
      glyphMargin: !phone,
      smoothScroll: false,
      cursorBlinking: "smooth" as const,
      cursorSmoothCaretAnimation: "on" as const,
      renderWhitespace: "selection" as const,
      bracketPairColorization: { enabled: true },
      formatOnPaste: false,
      formatOnType: false,
      stickyScroll: { enabled: true },
      inlineSuggest: { enabled: false },
      quickSuggestions: false,
    }),
    [phone]
  );

  const theme = useWorkbench((s) => s.theme);
  const language = session
    ? documentRegistry.resolve(session.path).languageId
    : "plaintext";

  // onMount: keep refs for setting markers later. Do NOT call createModel —
  // @monaco-editor/react does that for us via the `path` prop.
  const onMount = (editor: MonacoEditorInstance, monaco: MonacoNamespace) => {
    editorRef.current = editor;
    monacoRef.current = monaco;
    if (session) {
      lastPushedRef.current = session.draftText;
    }
  };

  if (!activeTab || !session) {
    return <EditorEmptyState />;
  }

  if (!documentRegistry.isSupported(session.path)) {
    return (
      <UnsupportedEditorState
        path={session.path}
        onClose={() => closeTab(session.path)}
      />
    );
  }

  return (
    <div className="relative h-full w-full bg-background">
      <MonacoEditor
        height="100%"
        theme={theme === "dark" ? "vs-dark" : "light"}
        path={session.path}
        language={language}
        value={session.draftText}
        onChange={(value) => {
          if (value === undefined) return;
          if (lastPushedRef.current === value) return;
          lastPushedRef.current = value;
          updateDraft(session.path, value);
        }}
        onMount={onMount}
        options={options}
      />
      {parsePending && (
        <div className="pointer-events-none absolute right-3 top-3 z-10 rounded-full bg-muted/80 px-2 py-0.5 text-[10px] text-muted-foreground backdrop-blur">
          parsing…
        </div>
      )}
      <button
        className="absolute bottom-3 right-3 z-10 rounded-md border bg-background/80 px-2 py-1 text-[10px] text-muted-foreground backdrop-blur hover:bg-background"
        onClick={() => setDiagnosticsVisible(!diagnosticsVisible)}
      >
        Problems
      </button>
    </div>
  );
}
