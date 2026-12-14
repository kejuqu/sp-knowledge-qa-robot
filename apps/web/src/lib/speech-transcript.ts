/** Minimal shape of a Web Speech API result, kept structural so it is easy to test. */
export interface SpeechResultLike {
  isFinal: boolean;
  0: { transcript: string };
}

const OPENING_PUNCTUATION = /[([{（【《「“‘]$/;
const CLOSING_PUNCTUATION = /^[)\]},.!?;:、，。！？；：）】》」”’]/;
const CJK_CHAR = /[⺀-鿿豈-﫿]/;

/**
 * Combine separately finalized/interim SpeechRecognition results without duplicating
 * previously finalized segments when the browser re-fires `onresult`.
 */
export function collectTranscript(results: ArrayLike<SpeechResultLike>): {
  finalText: string;
  interimText: string;
} {
  let finalText = "";
  let interimText = "";
  for (let index = 0; index < results.length; index++) {
    const segment = results[index]?.[0]?.transcript.trim() ?? "";
    if (!segment) continue;
    if (results[index].isFinal) {
      finalText = joinTranscript(finalText, segment);
    } else {
      interimText = joinTranscript(interimText, segment);
    }
  }
  return { finalText, interimText };
}

/** Append spoken text after existing input with sensible spacing around CJK/Latin text and punctuation. */
export function joinTranscript(base: string, speech: string): string {
  const next = speech.trim();
  if (!next) return base;
  const prefix = base.replace(/\s+$/, "");
  if (!prefix) return next;
  if (OPENING_PUNCTUATION.test(prefix) || CLOSING_PUNCTUATION.test(next)) {
    return prefix + next;
  }
  // Adjacent Chinese segments don't need a space; Latin words do.
  if (CJK_CHAR.test(prefix.slice(-1)) && CJK_CHAR.test(next[0])) {
    return prefix + next;
  }
  return `${prefix} ${next}`;
}

/**
 * Replace the voice segment once AI correction finishes. If the user already deleted or
 * edited the segment (or cleared the composer), leave their current text untouched.
 */
export function replaceLastVoiceSegment(
  current: string,
  rawVoice: string,
  correctedVoice: string,
): string {
  const target = rawVoice.trim();
  if (!target) return current;
  const index = current.lastIndexOf(target);
  if (index === -1) return current;
  return current.slice(0, index) + correctedVoice + current.slice(index + target.length);
}
