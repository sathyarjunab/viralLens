import type { DocumentDetailDto, DocumentDto, DocumentVersionDto } from '@docchat/shared';
import type { DocumentRow, DocumentVersionRow } from '../../db/schema.js';

export function toVersionDto(
  v: DocumentVersionRow,
  currentVersionId: string | null,
): DocumentVersionDto {
  return {
    id: v.id,
    versionNo: v.versionNo,
    filename: v.filename,
    mimeType: v.mimeType,
    sizeBytes: v.sizeBytes,
    status: v.status,
    progress: v.progress ?? null,
    error: v.error,
    pageCount: v.pageCount,
    isCurrent: v.id === currentVersionId,
    createdAt: v.createdAt.toISOString(),
    readyAt: v.readyAt?.toISOString() ?? null,
  };
}

/** `versions` must belong to `doc`, newest first. */
export function toDocumentDto(doc: DocumentRow, versions: DocumentVersionRow[]): DocumentDto {
  const latest = versions[0];
  if (!latest) throw new Error(`document ${doc.id} has no versions`);
  const current = versions.find((v) => v.id === doc.currentVersionId) ?? null;
  return {
    id: doc.id,
    title: doc.title,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
    currentVersion: current ? toVersionDto(current, doc.currentVersionId) : null,
    latestVersion: toVersionDto(latest, doc.currentVersionId),
    versionCount: versions.length,
  };
}

export function toDocumentDetailDto(
  doc: DocumentRow,
  versions: DocumentVersionRow[],
): DocumentDetailDto {
  const current = versions.find((v) => v.id === doc.currentVersionId);
  return {
    ...toDocumentDto(doc, versions),
    versions: versions.map((v) => toVersionDto(v, doc.currentVersionId)),
    overview: current?.overview ?? null,
  };
}
