/*
MIT License

Copyright (c) Kondius

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
// Adapted from Agent Chat (MIT), see THIRD_PARTY_NOTICES.md. Offsets index the original string.
import { wholeRange } from './text-boundary.js';

export function evidenceWindows(text, query, matched, maxChars, maxWindows = Infinity) {
  if (!Number.isSafeInteger(maxChars) || maxChars < 0) throw new RangeError('maxChars must be a non-negative integer')
  const lower = text.toLowerCase(), ranges = [];
  const needles = [...new Set([String(query || '').toLowerCase().trim(), ...matched].filter(Boolean))];
  for (const needle of needles) {
    let from = 0, at;
    while ((at = lower.indexOf(needle, from)) !== -1) {
      ranges.push({ start: Math.max(0, at - 90), end: Math.min(text.length, at + needle.length + 110), anchor: at, priority: needle.length });
      from = at + Math.max(1, needle.length);
    }
  }
  ranges.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
      if (range.priority > last.priority) { last.anchor = range.anchor; last.priority = range.priority; }
    } else merged.push({ ...range });
  }
  const exactAt = String(query || '').trim().length >= 2 ? lower.indexOf(String(query).toLowerCase().trim()) : -1;
  // Prefer an exact late hit over generic ngrams near the beginning.
  merged.sort((a, b) => Number(b.start <= exactAt && exactAt < b.end) - Number(a.start <= exactAt && exactAt < a.end) || b.priority - a.priority || a.start - b.start);
  const windows = [];
  let used = 0;
  for (const range of merged) {
    if (used >= maxChars || windows.length >= maxWindows) break;
    let start = range.start;
    const remaining = maxChars - used;
    const anchor = exactAt >= range.start && exactAt < range.end ? exactAt : range.anchor;
    if (range.end - start > remaining) start = Math.max(start, anchor - Math.min(90, Math.floor(remaining / 3)));
    const window = wholeRange(text, start, Math.min(range.end, start + remaining));
    if (!window.text) continue;
    windows.push(window);
    used += window.text.length;
  }
  windows.sort((a, b) => a.offset - b.offset);
  return { windows, matchedWindowChars: merged.reduce((n, range) => n + range.end - range.start, 0), excerptChars: used };
}
