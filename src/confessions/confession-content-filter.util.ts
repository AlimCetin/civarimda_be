/**
 * İtiraf metinleri için içerik güvenliği & kişisel veri (PII) doğrulama motoru:
 * - Telefon numarası, e-posta, 11 haneli T.C. kimlik numarası, URL ve @kullanıcı ifşasını engeller
 * - Ağır hakaret / küfür kalıplarını engeller
 */

const PHONE_REGEX = /(?:\+?90[\s.-]?)?(?:0?5\d{2}|[2-4]\d{2})[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2}/;
const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
const TCKN_REGEX = /\b[1-9]\d{10}\b/;
const URL_REGEX = /(https?:\/\/|www\.)\S+/i;
const HANDLE_REGEX = /(^|\s)@[a-zA-Z0-9_.]{3,}/;

// Ağır hakaret / küfür kökleri (tam kelime veya birleşik kalıp kontrolü)
const BLOCKED_TERMS = [
  'amk',
  'amq',
  'aq',
  'orospu',
  'piç',
  'pic',
  'siktir',
  'sktir',
  'sikim',
  'sikeyim',
  'yarrak',
  'götveren',
  'gotveren',
  'kahpe',
  'ibne',
  'pezevenk',
  'ananı',
  'anani',
];

export interface ContentFilterResult {
  valid: boolean;
  reason?: string;
  violationType?: 'profanity' | 'pii' | 'length';
}

function normalizeTurkish(input: string): string {
  return input
    .toLowerCase()
    .replace(/ı/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/0/g, 'o')
    .replace(/1/g, 'i')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/5/g, 's')
    .replace(/7/g, 't')
    .replace(/@/g, 'a')
    .replace(/\$/g, 's');
}

export function validateConfessionContent(rawText: string): ContentFilterResult {
  const text = (rawText || '').trim();
  if (text.length < 10) {
    return { valid: false, reason: 'İtiraf en az 10 karakter olmalıdır.', violationType: 'length' };
  }
  if (text.length > 1000) {
    return { valid: false, reason: 'İtiraf en fazla 1000 karakter olabilir.', violationType: 'length' };
  }

  if (PHONE_REGEX.test(text)) {
    return {
      valid: false,
      reason: 'Kişisel veri güvenliği gereği itiraflarda telefon numarası paylaşılamaz.',
      violationType: 'pii',
    };
  }
  if (EMAIL_REGEX.test(text)) {
    return {
      valid: false,
      reason: 'Kişisel veri güvenliği gereği itiraflarda e-posta adresi paylaşılamaz.',
      violationType: 'pii',
    };
  }
  if (TCKN_REGEX.test(text)) {
    return {
      valid: false,
      reason: 'Kişisel veri güvenliği gereği itiraflarda kimlik/hesap numarası paylaşılamaz.',
      violationType: 'pii',
    };
  }
  if (URL_REGEX.test(text) || HANDLE_REGEX.test(text)) {
    return {
      valid: false,
      reason: 'İfşa ve spam koruması gereği itiraflarda bağlantı (URL) veya @kullanıcı adı paylaşılamaz.',
      violationType: 'pii',
    };
  }

  const normalized = normalizeTurkish(text).replace(/[^a-z0-9\s]/g, ' ');
  const words = normalized.split(/\s+/).filter(Boolean);
  // Sansürlü yazımları (ör: s*k.t.i.r, a.m.k) yakalamak için noktalama işaretleri temizlenmiş birleşik kontrol
  const collapsed = normalizeTurkish(text).replace(/[^a-z]/g, '');

  for (const term of BLOCKED_TERMS) {
    const normalizedTerm = normalizeTurkish(term).replace(/[^a-z]/g, '');
    const wordHit = words.some(
      (w) => w === normalizedTerm || (normalizedTerm.length >= 4 && w.startsWith(normalizedTerm)),
    );
    const collapsedHit =
      normalizedTerm.length >= 4 && collapsed.includes(normalizedTerm);
    if (wordHit || collapsedHit) {
      return {
        valid: false,
        reason: 'İtirafınız topluluk kurallarına aykırı argo/hakaret ifadesi içerdiği için reddedildi.',
        violationType: 'profanity',
      };
    }
  }

  return { valid: true };
}
