import { z } from 'zod';
import { LIMITS } from './limits.js';

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email({ message: 'Enter a valid email address' }));

export const passwordSchema = z
  .string()
  .min(LIMITS.passwordMinLength, `Use at least ${LIMITS.passwordMinLength} characters`)
  .max(LIMITS.passwordMaxLength, 'Password is too long');

export const signupSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
});
export type SignupInput = z.infer<typeof signupSchema>;

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Enter your password').max(LIMITS.passwordMaxLength),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const createConversationSchema = z.object({
  title: z.string().trim().max(120).optional(),
  documentIds: z.array(z.uuid()).max(LIMITS.maxDocumentsPerUser).optional(),
});
export type CreateConversationInput = z.infer<typeof createConversationSchema>;

export const updateConversationSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  documentIds: z.array(z.uuid()).max(LIMITS.maxDocumentsPerUser).nullable().optional(),
});
export type UpdateConversationInput = z.infer<typeof updateConversationSchema>;

export const askSchema = z.object({
  question: z
    .string()
    .trim()
    .min(1, 'Ask a question')
    .max(LIMITS.maxQuestionLength, 'Question is too long'),
});
export type AskInput = z.infer<typeof askSchema>;

export const renameDocumentSchema = z.object({
  title: z.string().trim().min(1).max(200),
});

export const deleteAccountSchema = z.object({
  password: z.string().min(1).max(LIMITS.passwordMaxLength),
});
