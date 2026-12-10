/** DTOs exchanged between the API and the web app. Dates are ISO strings. */

export interface UserDto {
  id: string;
  email: string;
  createdAt: string;
}

export type VersionStatus = 'queued' | 'processing' | 'ready' | 'failed';

export type IngestStage =
  | 'queued'
  | 'parsing'
  | 'reading_scanned_pages'
  | 'chunking'
  | 'embedding'
  | 'summarizing'
  | 'done';

export interface IngestProgress {
  stage: IngestStage;
  current?: number;
  total?: number;
  /** Non-fatal problems found while processing, e.g. scanned pages that were skipped. */
  warnings?: string[];
}

export interface DocumentVersionDto {
  id: string;
  versionNo: number;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  status: VersionStatus;
  progress: IngestProgress | null;
  error: string | null;
  pageCount: number | null;
  /** True for the single version that answers questions. */
  isCurrent: boolean;
  createdAt: string;
  readyAt: string | null;
}

export interface DocumentOverviewDto {
  summary: string;
  documentType: string;
  keyTopics: string[];
  suggestedQuestions: string[];
}

export interface DocumentDto {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  /** The version used for answers (null until the first version finishes processing). */
  currentVersion: DocumentVersionDto | null;
  /** The newest upload — may still be processing or may have failed. */
  latestVersion: DocumentVersionDto;
  versionCount: number;
}

export interface DocumentDetailDto extends DocumentDto {
  versions: DocumentVersionDto[];
  overview: DocumentOverviewDto | null;
}

export interface UploadResultDto {
  document: DocumentDto;
  /** 'created' = new document, 'new_version' = added to an existing one, 'duplicate' = identical file already current. */
  outcome: 'created' | 'new_version' | 'duplicate';
}

export interface CitationDto {
  marker: number;
  /** Null when the cited document/version has since been deleted — its text is gone too. */
  chunkId: string | null;
  documentId: string | null;
  documentTitle: string | null;
  versionId: string | null;
  versionNo: number | null;
  /** False when a newer version has replaced the cited one. */
  isCurrentVersion: boolean;
  pageStart: number | null;
  pageEnd: number | null;
  headingPath: string | null;
  /** The cited passage, read live from the stored chunk (never copied into chat history). */
  excerpt: string | null;
  deleted: boolean;
}

export type MessageOutcome = 'answered' | 'not_found' | 'error';

export interface MessageMetaDto {
  /** Search queries the assistant ran to answer this question. */
  searches?: string[];
  /** For not-found answers: the documents that came closest, to help the user rephrase. */
  closestDocuments?: { id: string; title: string }[];
  /** True if any cited document was deleted after the answer was written. */
  sourcesDeleted?: boolean;
  /** True if the answer was removed because a document it cited was deleted. */
  redacted?: boolean;
}

export interface MessageDto {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  outcome: MessageOutcome | null;
  citations: CitationDto[];
  meta: MessageMetaDto;
  createdAt: string;
}

export interface ConversationDto {
  id: string;
  title: string;
  /** Null = search all documents. */
  documentIds: string[] | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationDetailDto extends ConversationDto {
  messages: MessageDto[];
}

/** Server-sent events emitted while answering a question. */
export type ChatStreamEvent =
  | { type: 'user_message'; message: MessageDto }
  | { type: 'status'; stage: 'rewriting' | 'searching' | 'answering'; query?: string }
  | { type: 'delta'; text: string }
  | { type: 'done'; message: MessageDto }
  | { type: 'error'; error: string };

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}
