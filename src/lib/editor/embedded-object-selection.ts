import { StateEffect } from "@codemirror/state";

export interface EmbeddedObjectSelection {
    from: number;
    to: number;
    edge: "before" | "after";
    /** A first Backspace selected this reference; only another press removes it. */
    deleteArmed?: boolean;
}

export const setEmbeddedObjectSelection = StateEffect.define<EmbeddedObjectSelection | null>();
