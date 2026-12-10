/** Product limits shared by the API (enforced) and the web app (checked early for UX). */
export const LIMITS = {
  maxFileBytes: 25 * 1024 * 1024,
  maxPdfPages: 600,
  maxDocumentsPerUser: 50,
  maxQuestionLength: 2000,
  passwordMinLength: 10,
  passwordMaxLength: 200,
} as const;

/** File kinds we can parse well. Anything else is rejected with a clear message. */
export const ACCEPTED_FILE_TYPES = {
  'application/pdf': ['.pdf'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
  'text/plain': ['.txt'],
  'text/markdown': ['.md', '.markdown'],
} as const;

export const ACCEPTED_EXTENSIONS = Object.values(ACCEPTED_FILE_TYPES).flat();
