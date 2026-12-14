// ── J# / HA meter-number scan normalization ─────────────────────────────────
// The crew captures Old/New J# by scanning a barcode; the phone's scanner is a
// keyboard wedge that types straight into the focused field, so a second scan
// APPENDS to the first. A meter number is either `J` + digits (a J number is
// always exactly 7) or `HA` + digits (an HA number varies in length).
//
// One stateless rule, applied on every input, gives the crew everything they
// asked for — no button, no popup:
//   uppercase, anchor on whichever prefix (J or HA) starts LAST, keep that
//   prefix + up to its digit cap after it (J: 7, HA: HA_MAX_DIGITS).
//
//   • wrong barcode (no J and no HA) → ''  → the field wipes itself
//   • re-scan onto a wrong value     → the newest prefix wins → replace,
//     never append ("J1234567J7654321" → "J7654321", "HA7654321J1234567" →
//     "J1234567" — the fresh scan's prefix starts last)
//   • spaces right after the prefix are skipped ("HA 1234567" → "HA1234567")
//   • casing and a trailing CR are absorbed; a partial value is left alone as
//     they type.
//
// The trailing-`H` rule exists because the wedge types one character at a time:
// a value ending in `H` is an HA scan in progress — its `A` has not been typed
// yet. Without the rule the field would wipe on `H` before the `A` arrives, and
// re-scanning an HA meter onto a J value could never take over.
//
// Pure and DOM-free so it drops into the repo's node --test suite.

export const HA_MAX_DIGITS = 10;

export function normalizeJScan(raw){
  const s = String(raw ?? '').toUpperCase();
  if(s === '') return '';
  // In-progress prefix: the wedge types one character at a time, so a value
  // ending in `H` is an HA scan whose `A` has not arrived yet — hold it at `H`.
  // (The rule's "no J or HA starts after it" half is automatic: nothing can
  // start after the last character of the string.)
  if(s.endsWith('H')) return 'H';
  // Newest scan wins: the anchor is whichever prefix starts LAST.
  const ha = s.lastIndexOf('HA');
  const j = s.lastIndexOf('J');
  if(ha === -1 && j === -1) return '';
  const useHA = ha > j;   // ha === -1 → false; j === -1 → true; else the later start wins
  const start = useHA ? ha : j;
  const maxDigits = useHA ? HA_MAX_DIGITS : 7;
  let digits = '';
  for(let i = start + (useHA ? 2 : 1); i < s.length && digits.length < maxDigits; i++){
    const c = s[i];
    if(c >= '0' && c <= '9') digits += c;
    else if(digits === '' && c === ' ') continue;  // spaces right after the prefix
    else break;
  }
  return (useHA ? 'HA' : 'J') + digits;
}

// A complete, well-formed meter number — `J` + exactly 7 digits, or `HA` +
// 1 to HA_MAX_DIGITS digits (`HA` alone is not complete). For any caller that
// wants to distinguish a finished scan from an in-progress prefix.
const HA_COMPLETE_RE = new RegExp(`^HA\\d{1,${HA_MAX_DIGITS}}$`);
export const isCompleteJ = v => /^J\d{7}$/.test(v) || HA_COMPLETE_RE.test(v);
