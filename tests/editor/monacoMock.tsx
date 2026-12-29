import { useEffect, useRef } from "react";
import type { MonacoCodeEditorProps } from "../../src/features/editor/MonacoCodeEditor";
import { acquireEditorTabModel, noteEditorTabEdit } from "../../src/features/editor/editorModelStore";
// App integration tests exercise persistence and shortcuts through this editor boundary.
// Content lives in a model-shaped object in the real editor model store, so saves and dirty state follow the production path.
// The real adapter lifecycle and browser rendering are verified separately.
type MockEdit = { range: { startColumn: number; endColumn: number }; text: string };
type MockModel = {
  text: string; version: number; onReplaced: (() => void) | null;
  dispose: () => void; getValue: () => string; getLineCount: () => number; getAlternativeVersionId: () => number;
  getEOL: () => string; getPositionAt: (offset: number) => { lineNumber: number; column: number };
  pushStackElement: () => void; pushEditOperations: (before: unknown, edits: MockEdit[]) => null;
};
// Positions are plain offsets on one line, enough for edits built with getPositionAt.
function createMockModel(text: string): MockModel {
  const model: MockModel = {
    text, version: 1, onReplaced: null,
    dispose: () => undefined, getValue: () => model.text, getLineCount: () => model.text.split("\n").length, getAlternativeVersionId: () => model.version,
    getEOL: () => "\n", getPositionAt: (offset) => ({ lineNumber: 1, column: offset + 1 }), pushStackElement: () => undefined,
    pushEditOperations: (_before, edits) => {
      for (const { range, text: inserted } of edits) model.text = model.text.slice(0, range.startColumn - 1) + inserted + model.text.slice(range.endColumn - 1);
      model.version += 1;
      model.onReplaced?.();
      return null;
    },
  };
  return model;
}
export function MonacoCodeEditor(props: MonacoCodeEditorProps) {
  const model = acquireEditorTabModel(props.id, () => createMockModel(props.value) as never) as never as MockModel;
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    model.onReplaced = () => { if (field.current) field.current.value = model.text; };
    return () => { model.onReplaced = null; };
  }, [model]);
  return <div className="monaco-code-editor"><textarea ref={field} aria-label={(props.readOnly ? "Contents of " : "Edit ") + props.name} readOnly={props.readOnly} defaultValue={model.getValue()} onChange={(event) => {
    if (props.readOnly) return;
    model.text = event.currentTarget.value;
    model.version += 1;
    noteEditorTabEdit(props.id);
  }} onKeyDown={(event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") { event.preventDefault(); event.stopPropagation(); if (!props.readOnly) props.onSave(); }
  }} /></div>;
}
