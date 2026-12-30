/**
 * Reply post-processing pipeline (RFC-0001 v2 Section 5.2 #6):
 * cleanReply -> takeStickerTag -> splitLines -> humanize.
 */

import { createHumanizer, type HumanizerOptions } from './humanize.js';
import { splitLines, type SplitLinesOptions } from './split-lines.js';

const STICKER_MARK = /\[\s*(?:表情|表情包|sticker)\s*[:：]\s*([^\]\n]{0,16}?)\s*\]/i;

export function cleanReply(text: string): string {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/^\s*[-*·]\s+/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/^[（(]?\s*(QQ|qq)\s*[^）)]*[）)]?\s*[:：]\s*/, '')
    .trim();
}

export function takeStickerTag(text: string): { text: string; tag: string } {
  const source = String(text || '');
  const match = source.match(STICKER_MARK);
  if (!match) return { text: source, tag: '' };
  const rest = source.replace(STICKER_MARK, '').replace(/[ \t]+$/gm, '').trim();
  return { text: rest, tag: String(match[1] || '').trim() };
}

export interface ReplyPipelineOptions {
  split?: SplitLinesOptions;
  humanize?: () => HumanizerOptions;
}

export function createReplyPipeline(options: ReplyPipelineOptions = {}) {
  const humanize = createHumanizer(options.humanize);
  return function processReply(rawText: string): { bubbles: string[]; stickerTag: string } {
    const { text: withoutTag, tag } = takeStickerTag(rawText);
    const cleaned = cleanReply(withoutTag);
    if (!cleaned) return { bubbles: [], stickerTag: tag };
    const split = splitLines(cleaned, options.split ?? { hardMaxChars: 60, hardMaxLines: 5 });
    const bubbles = humanize(split);
    return { bubbles, stickerTag: tag };
  };
}
