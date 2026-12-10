/** Pure onboarding rules: the steps, what each accepts, KYC format checks, FAQ matching and the agent's words. */

export const LANGUAGES = ["en", "hi"] as const;
export type Lang = (typeof LANGUAGES)[number];
export const STEPS = ["language", "name", "aadhaar", "bank", "shift", "done"] as const;
export type Step = (typeof STEPS)[number];
export const STATUSES = ["onboarding", "needs_human", "review", "approved", "rejected"] as const;
export type Status = (typeof STATUSES)[number];

// Verhoeff tables: Aadhaar's last digit is a Verhoeff check digit, so a typo is caught before anyone calls the worker.
const D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 7, 6, 8, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

export function verhoeffValid(digits: string): boolean {
  let c = 0;
  [...digits].reverse().forEach((ch, i) => (c = D[c]![P[i % 8]![Number(ch)]!]!));
  return c === 0;
}

/** A 12-digit Aadhaar number (spaces and dashes allowed) that passes the check digit; undefined otherwise. */
export function parseAadhaar(text: string): string | undefined {
  const m = /(?:^|\D)([2-9]\d{3})[\s-]?(\d{4})[\s-]?(\d{4})(?:\D|$)/.exec(text);
  const n = m ? `${m[1]}${m[2]}${m[3]}` : undefined;
  return n && verhoeffValid(n) ? n : undefined;
}

export const IFSC = /\b([A-Z]{4}0[A-Z0-9]{6})\b/;
/** "Account 123456789012, IFSC SBIN0001234" in any order; undefined unless both are there. */
export function parseBank(text: string): { account: string; ifsc: string } | undefined {
  const up = text.toUpperCase();
  const ifsc = IFSC.exec(up)?.[1];
  const account = /(?:^|\D)(\d{9,18})(?:\D|$)/.exec(up.replace(IFSC, " "))?.[1];
  return ifsc && account ? { account, ifsc } : undefined;
}

/** A person's name: letters (Latin or Devanagari), spaces, dots; 2 to 80 characters. */
export function parseName(text: string): string | undefined {
  const t = text.replace(/\s+/g, " ").trim();
  return /^[\p{L}\p{M}][\p{L}\p{M} .'-]{1,79}$/u.test(t) && !/\d/.test(t) ? t : undefined;
}

export function parseLanguage(text: string): Lang | undefined {
  const t = text.trim().toLowerCase();
  if (/^(1|english|eng|en)$/.test(t)) return "en";
  // Not "hi": that is a greeting, not a choice of Hindi.
  if (/^(2|hindi|हिंदी|हिन्दी)$/.test(t)) return "hi";
  return undefined;
}

/** A numbered choice, 1..n. */
export function parseChoice(text: string, n: number): number | undefined {
  const m = /^\s*(\d{1,2})\s*$/.exec(text);
  const k = m ? Number(m[1]) : NaN;
  return k >= 1 && k <= n ? k : undefined;
}

export const isHelp = (text: string) => /^\s*(help|agent|human|call me|madad|मदद|सहायता)\s*[.!]*\s*$/i.test(text);
/** A question rather than an answer to the current step: a question mark, or a question word (Hinglish ones anywhere). */
export const looksLikeQuestion = (text: string) =>
  /\?/.test(text) ||
  /^\s*(what|when|where|how|why|which|is|are|can|do|does|will)\b/i.test(text) ||
  /\b(kya|kab|kaise|kitna|kitni|kitne|kaun|kahan|kyun|kyon)\b/i.test(text) ||
  // \b does not work around Devanagari, so Hindi question words match anywhere.
  /(क्या|कब|कैसे|कितना|कितनी|कितने|कौन|कहाँ|क्यों)/.test(text);

export interface Faq {
  id: number;
  question: string;
  answerEn: string;
  answerHi: string;
  keywords: string[];
}

/** Keyword FAQ matcher: the fallback when Claude is off. The FAQ with the most keyword hits wins. */
export function matchFaq(text: string, faqs: Faq[]): Faq | undefined {
  const t = text.toLowerCase();
  let best: { faq: Faq; hits: number } | undefined;
  for (const faq of faqs) {
    const hits = faq.keywords.filter((k) => k && t.includes(k.toLowerCase())).length;
    if (hits && (!best || hits > best.hits)) best = { faq, hits };
  }
  return best?.faq;
}

export const mask = (s: string | null) => (s ? `XXXX${s.slice(-4)}` : null);

/** Fuzzy name check between what the worker typed and what the ID says: every typed word appears on the document. */
export function namesMatch(typed: string, onDocument: string): boolean {
  const words = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\s]/gu, " ")
      .split(/\s+/)
      .filter((w) => w.length > 1);
  const doc = new Set(words(onDocument));
  const t = words(typed);
  return t.length > 0 && t.every((w) => doc.has(w));
}

const IST: Intl.DateTimeFormatOptions = {
  timeZone: "Asia/Kolkata",
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
};
export const shiftLabel = (s: { site: string; startsAt: Date; endsAt: Date }, lang: Lang) =>
  `${s.site}, ${s.startsAt.toLocaleString(lang === "hi" ? "hi-IN" : "en-IN", IST)} – ${s.endsAt.toLocaleTimeString(lang === "hi" ? "hi-IN" : "en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" })}`;

/** Everything the agent says, in English and Hindi. */
export const say = {
  welcome: (agency: string) => `Welcome to ${agency}! / ${agency} में आपका स्वागत है!\nReply 1 for English\nहिंदी के लिए 2 भेजें`,
  pickLanguage: () => "Reply 1 for English / हिंदी के लिए 2 भेजें",
  askName: (l: Lang) =>
    l === "hi" ? "आपका पूरा नाम क्या है? (जैसा आधार कार्ड पर लिखा है)" : "What is your full name, as written on your Aadhaar card?",
  badName: (l: Lang) => (l === "hi" ? "कृपया केवल अपना नाम लिखें, जैसे: Ramesh Kumar" : "Please type just your name, for example: Ramesh Kumar"),
  askAadhaar: (l: Lang) =>
    l === "hi"
      ? "अपने आधार कार्ड की फोटो भेजें, या 12 अंकों का आधार नंबर लिखें।"
      : "Send a photo of your Aadhaar card, or type your 12-digit Aadhaar number.",
  badAadhaar: (l: Lang) =>
    l === "hi"
      ? "यह आधार नंबर सही नहीं लग रहा। कृपया 12 अंक दोबारा जाँच कर लिखें।"
      : "That Aadhaar number does not look right. Please check the 12 digits and type it again.",
  photoUnread: (l: Lang) =>
    l === "hi"
      ? "फोटो मिल गई, धन्यवाद। हम उसे पढ़ नहीं पाए: कृपया 12 अंकों का आधार नंबर भी लिखें।"
      : "Got the photo, thank you. We could not read the number from it: please also type your 12-digit Aadhaar number.",
  aadhaarOk: (l: Lang, last4: string) => (l === "hi" ? `आधार XXXX${last4} दर्ज हो गया।` : `Aadhaar ending ${last4} saved.`),
  askBank: (l: Lang) =>
    l === "hi"
      ? "सैलरी के लिए अपना बैंक खाता नंबर और IFSC कोड एक मैसेज में भेजें। जैसे: 123456789012 SBIN0001234"
      : "For your salary, send your bank account number and IFSC code in one message. For example: 123456789012 SBIN0001234",
  badBank: (l: Lang) =>
    l === "hi"
      ? "खाता नंबर (9 से 18 अंक) और IFSC (जैसे SBIN0001234) दोनों भेजें।"
      : "Please send both the account number (9 to 18 digits) and the IFSC code (like SBIN0001234).",
  askShift: (l: Lang, options: string[]) =>
    (l === "hi" ? "अपनी पहली शिफ्ट चुनें, नंबर भेजें:\n" : "Pick your first shift by sending its number:\n") +
    options.map((o, i) => `${i + 1}. ${o}`).join("\n"),
  noShifts: (l: Lang) =>
    l === "hi"
      ? "अभी कोई शिफ्ट खाली नहीं है। हमारी टीम आपको शिफ्ट के लिए संपर्क करेगी।"
      : "No shifts are open right now. Our team will contact you about your first shift.",
  shiftFull: (l: Lang) => (l === "hi" ? "यह शिफ्ट भर गई। कृपया दूसरी चुनें।" : "That shift just filled up. Please pick another."),
  done: (l: Lang, shift: string | null) =>
    (l === "hi" ? "धन्यवाद! आपके दस्तावेज़ जाँच के लिए भेज दिए गए हैं।" : "Thank you! Your details have gone for verification.") +
    (shift ? (l === "hi" ? ` आपकी शिफ्ट: ${shift}` : ` Your shift: ${shift}`) : ""),
  escalated: (l: Lang) =>
    l === "hi" ? "हमारी टीम का कोई सदस्य जल्द ही आपसे बात करेगा।" : "Someone from our team will reply to you here shortly.",
  approved: (l: Lang) => (l === "hi" ? "बधाई हो! आपका ऑनबोर्डिंग पूरा हो गया है।" : "Congratulations! Your onboarding is complete."),
  rejected: (l: Lang, note: string) =>
    l === "hi" ? `आपका ऑनबोर्डिंग अभी पूरा नहीं हो सका: ${note}` : `We could not complete your onboarding yet: ${note}`,
  inReview: (l: Lang) => (l === "hi" ? "आपके दस्तावेज़ जाँच में हैं। हम जल्द बताएंगे।" : "Your details are being checked. We will message you soon."),
  textOnly: (l: Lang) => (l === "hi" ? "कृपया जवाब लिखकर भेजें।" : "Please reply with a text message."),
};
