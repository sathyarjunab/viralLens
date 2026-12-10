/** Structured content extracted from a file, before chunking. */
export type Block =
  | { type: 'heading'; level: number; text: string; page: number | null }
  | { type: 'paragraph'; text: string; page: number | null }
  | {
      type: 'table';
      /** First row is the header. */
      rows: string[][];
      page: number | null;
      /** True when the table was transcribed by the vision model (scanned page). */
      fromVision?: boolean;
    };

export interface ParsedDocument {
  blocks: Block[];
  pageCount: number | null;
  /** Non-fatal notes, e.g. pages we could not read. Shown to the user. */
  warnings: string[];
}

export class UnreadableDocumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnreadableDocumentError';
  }
}
