import { getEncoding, type Tiktoken } from 'js-tiktoken';

let encoder: Tiktoken | null = null;

/** Token count with the tokenizer used by OpenAI's embedding models. */
export function countTokens(text: string): number {
  encoder ??= getEncoding('cl100k_base');
  return encoder.encode(text).length;
}

/** Cuts text to at most `max` tokens. */
export function truncateToTokens(text: string, max: number): string {
  encoder ??= getEncoding('cl100k_base');
  const ids = encoder.encode(text);
  return ids.length <= max ? text : encoder.decode(ids.slice(0, max));
}
